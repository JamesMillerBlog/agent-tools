// @ts-check
import { appendFile, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { failure, success } from '../lib/json.js'
import { loadAnchor, verifyAttestation } from '../lib/attest.js'
import { changedPaths, matchProtected, readAtCommit } from '../lib/protected.js'
import { extractRestrictedGrantLines, findChangedRestrictedFiles, verifyRestrictedGrant, MAX_GRANT_LINES_PER_COMMENT } from '../lib/restricted-grant.js'
import { classifyEnrollment, CONTRACT_GATE_ENROLLED_CHECK, resolveTrustedTicket } from '../lib/contract-binding.js'
import { approvedContractForTicket } from '../lib/contract-grant.js'
import { evaluateContractAsGrant, hasRestrictedContractApproval, parseContractGateAnnotations, verifyContractGateCheckRunProvenance } from '../lib/contract-as-grant.js'
import { matchesContractGlob } from '../lib/contract-format.js'
import { checkBody } from '../lib/pr-body.js'
import { createScope, describeFinding, PrivacyError, scanText } from '../lib/privacy.js'

const exec = promisify(execFile)

const marker = '<!-- sdlc:pr v1 -->'

/**
 * Local immutability check (exit 25) for planner tests and per-ticket forbidden-files.
 * @param {{baseSha:string, headSha?:string, plannerTests?:Array<string|{path:string}>, forbiddenFiles?:string[], changedPathsFn?:typeof changedPaths, cwd:string, env:NodeJS.ProcessEnv}} args
 * @returns {Promise<{ok:boolean, exitCode:number, reason:string, touched:string[]}>}
 */
export async function checkLocalImmutability({
  baseSha,
  headSha = 'HEAD',
  plannerTests = [],
  forbiddenFiles = [],
  changedPathsFn = changedPaths,
  cwd,
  env,
}) {
  let changed
  try {
    changed = await changedPathsFn(cwd, env, baseSha, headSha)
  } catch {
    return { ok: false, exitCode: 25, reason: 'cannot inspect changed paths for immutability check', touched: [] }
  }
  if (!Array.isArray(changed)) {
    return { ok: false, exitCode: 25, reason: 'changed paths response invalid', touched: [] }
  }
  const plannerSet = new Set(
    plannerTests.map(item => (typeof item === 'string' ? item : item?.path)).filter(p => typeof p === 'string'),
  )
  const plannerHits = changed.filter(file => plannerSet.has(file) || /^test\/plan-/.test(file))
  if (plannerHits.length) {
    return { ok: false, exitCode: 25, reason: `planner test(s) touched: ${plannerHits.join(', ')}`, touched: plannerHits }
  }
  const forbiddenHits = changed.filter(file => forbiddenFiles.some(glob => matchesContractGlob(glob, file)))
  if (forbiddenHits.length) {
    return { ok: false, exitCode: 25, reason: `forbidden file(s) touched: ${forbiddenHits.join(', ')}`, touched: forbiddenHits }
  }
  return { ok: true, exitCode: 0, reason: '', touched: [] }
}

/**
 * S0 portable glob-list format: one repo-relative path/glob per line. Blank
 * lines and whole-line # comments are ignored. This only validates the list;
 * enforcement against the PR diff is protectedPathChecks (REQ-CI-01).
 * @param {string} text
 * @returns {string[]}
 */
export function parseProtectedPaths(text) {
  const paths = []
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    if (!/^[A-Za-z0-9_.*?/@+-]+$/.test(line) || line.startsWith('/') ||
        line.split('/').some(part => part === '..' || part === '.' || part === '')) {
      throw new Error(`invalid protected-paths entry at line ${index + 1}`)
    }
    paths.push(line)
  }
  if (!paths.length) throw new Error('protected-paths must contain at least one path')
  return paths
}

/** @param {string} value */
function escapeCell(value) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('|', '&#124;').replaceAll('\n', ' ')
}

/** @param {{name: string, status: string, message: string}[]} checks */
export function renderSummary(checks) {
  return `## SDLC S0 gate\n\n| Check | Result | Detail |\n| --- | --- | --- |\n${checks.map(check =>
    `| ${escapeCell(check.name)} | ${escapeCell(check.status)} | ${escapeCell(check.message)} |`).join('\n')}\n`
}

/**
 * Shell syntax is intentional: SDLC_TEST_COMMAND is trusted, reviewed workflow
 * configuration, never PR body/branch data. Child output goes to stderr, leaving
 * stdout exclusively to the router's JSON contract.
 * @param {string} command
 * @param {import('../cli.js').CommandContext} context
 * @returns {Promise<{ok: boolean, message: string}>}
 */
function runTests(command, context) {
  return new Promise(resolve => {
    // The PR's test command must never see a workflow token: strip it from the
    // child environment (the restricted-grant comment scan above still uses it).
    const childEnv = { ...context.env }
    delete childEnv.GITHUB_TOKEN
    delete childEnv.GH_TOKEN
    const child = spawn('/bin/sh', ['-c', command], {
      cwd: context.cwd, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'],
    })
    child.stdout.on('data', chunk => context.stderr(chunk.toString()))
    child.stderr.on('data', chunk => context.stderr(chunk.toString()))
    child.on('error', () => resolve({ ok: false, message: 'test command could not start' }))
    child.on('close', (code, signal) => resolve({
      ok: code === 0 && signal === null,
      message: signal ? `test command terminated by ${signal}` : `test command exited ${code}`,
    }))
  })
}

/**
 * Secrets-only privacy scan (gitleaks, no denylist) of PR title, body and commit
 * messages. Fails closed: missing gitleaks, unreadable event or git failure fail.
 * Needs a checkout with the base..head history (fetch-depth: 0). The container
 * user may not own the runner-provided checkout, so git is told to trust cwd
 * (otherwise git refuses with "dubious ownership" and the gate fails closed).
 * @param {import('../cli.js').CommandContext} context
 * @returns {Promise<{name: string, status: string, message: string}>}
 */
async function secretsCheck(context) {
  const name = 'privacy-secrets'
  try {
    const pr = JSON.parse(await readFile(context.env.GITHUB_EVENT_PATH || '', 'utf8'))?.pull_request
    const hex = /^[0-9a-f]{40,64}$/
    if (typeof pr?.title !== 'string' || typeof pr?.body !== 'string' || !hex.test(pr?.base?.sha ?? '') || !hex.test(pr?.head?.sha ?? '')) {
      return { name, status: 'fail', message: 'PR event lacks title, body or base/head SHAs; cannot scan' }
    }
    let messages
    try {
      messages = (await exec('git', ['-c', `safe.directory=${context.cwd}`, 'log', '--format=%B%n', `${pr.base.sha}..${pr.head.sha}`, '--'], { cwd: context.cwd, env: context.env, maxBuffer: 64 * 1024 * 1024 })).stdout
    } catch { return { name, status: 'fail', message: 'cannot read commit messages; checkout needs fetch-depth: 0' } }
    const scope = await createScope(context, true)
    const findings = [
      ...await scanText(pr.title, 'title', scope), ...await scanText(pr.body, 'body', scope),
      ...await scanText(messages, 'commit-messages', scope),
    ]
    if (findings.length) return { name, status: 'fail', message: `${findings.length} secret finding(s): ${findings.slice(0, 10).map(describeFinding).join('; ')}` }
    return { name, status: 'pass', message: 'no secrets in PR title, body or commit messages' }
  } catch (error) {
    return { name, status: 'fail', message: error instanceof PrivacyError ? error.message : 'secret scan could not run; failing closed' }
  }
}

/**
 * Trusted-base enforcement: the protected list is read from the PR base commit, never
 * the PR checkout, so a PR cannot edit its own list. Any path changed between
 * merge-base(base, head) and head that matches the list is a restricted change: it
 * passes ONLY with a verified sdlc-restricted-grant-v1 (JAM-428) bound to the exact
 * changed locked files and their head blob SHAs. Fails closed on any error.
 * @param {import('../cli.js').CommandContext} context
 * @returns {Promise<{name: string, status: string, message: string}[]>}
 */
async function protectedPathChecks(context) {
  const syntax = 'protected-paths'
  const changes = 'protected-changes'
  let base
  let head
  try {
    const pr = JSON.parse(await readFile(context.env.GITHUB_EVENT_PATH || '', 'utf8'))?.pull_request
    const hex = /^[0-9a-f]{40,64}$/
    if (!hex.test(pr?.base?.sha ?? '') || !hex.test(pr?.head?.sha ?? '')) throw new Error()
    base = pr.base.sha
    head = pr.head.sha
  } catch {
    return [{ name: syntax, status: 'fail', message: 'PR event lacks base/head SHAs; cannot read trusted protected-paths' }]
  }
  /** @type {string[]} */
  let paths
  try {
    paths = parseProtectedPaths(await readAtCommit(context.cwd, context.env, base, '.sdlc/protected-paths'))
  } catch (error) {
    const known = error instanceof Error && (error.message.startsWith('invalid protected-paths entry') || error.message === 'protected-paths must contain at least one path')
    return [{ name: syntax, status: 'fail', message: known && error instanceof Error ? error.message : 'cannot read .sdlc/protected-paths at the PR base commit' }]
  }
  const results = [{ name: syntax, status: 'pass', message: `${paths.length} valid paths (read from base ${base.slice(0, 12)})` }]
  try {
    const hits = matchProtected(await changedPaths(context.cwd, context.env, base, head), paths)
    results.push(...(hits.length
      ? await restrictedGrantChecks(context, { base, head, hits, paths })
      : [{ name: changes, status: 'pass', message: 'no protected paths changed' }]))
  } catch {
    results.push({ name: changes, status: 'fail', message: 'cannot list changed paths; checkout needs fetch-depth: 0' })
  }
  return results
}

// Comment scan bounds aligned with grant-valid.mjs and merge-pr.mjs. Relay identity
// constants mirror bin/grant-valid.mjs (src modules never import from bin/).
const RESTRICTED_GRANT_COMMENT_PAGES = 20
const RESTRICTED_GRANT_ATTEMPTS = 500
const RESTRICTED_GRANT_ATTEMPTS_PER_AUTHOR = 10
const CONTRACT_CHECK_RUN_PAGES = 10
const CONTRACT_ANNOTATION_PAGES = 5
const ACTIONS_APP_ID = 15368
const RELAY_APP_ID = 6317207
const RELAY_BOT_LOGIN = 'sdlc-grant-relay[bot]'
const isRelayComment = c => c?.performed_via_github_app?.id === RELAY_APP_ID
  || (c?.user?.login === RELAY_BOT_LOGIN && c?.user?.type === 'Bot')

/**
 * Changed locked files with their exact head blob SHAs, from trusted git history:
 * `git diff --name-status --no-renames` for the status of every changed path and
 * `git ls-tree` at head for the blob SHA (a removal has no blob at head and
 * becomes "deleted" in the restricted file list).
 * @param {string} cwd @param {NodeJS.ProcessEnv} env @param {string} base @param {string} head @param {string[]} files
 * @returns {Promise<Array<{filename: string, status: string, sha: string|null}>>}
 */
async function headFileEntries(cwd, env, base, head, files) {
  const status = new Map()
  const diff = await exec('git', ['-c', `safe.directory=${cwd}`, '-c', 'core.quotepath=off', 'diff', '--no-renames', '--name-status', '-z', `${base}...${head}`, '--'], { cwd, env, maxBuffer: 64 * 1024 * 1024 })
  const tokens = diff.stdout.split('\0')
  for (let i = 0; i + 1 < tokens.length; i += 2) {
    const code = tokens[i]
    const file = tokens[i + 1]
    if (!code || !file) continue
    status.set(file, code.startsWith('A') ? 'added' : code.startsWith('D') ? 'removed' : 'modified')
  }
  const tree = await exec('git', ['-c', `safe.directory=${cwd}`, '-c', 'core.quotepath=off', 'ls-tree', '-z', head, '--', ...files], { cwd, env, maxBuffer: 16 * 1024 * 1024 })
  const blobs = new Map()
  for (const entry of tree.stdout.split('\0')) {
    const meta = /^\d+ blob ([0-9a-f]{40})\t(.*)$/.exec(entry)
    if (meta) blobs.set(meta[2], meta[1])
  }
  return files.map(file => ({ filename: file, status: status.get(file) ?? 'modified', sha: blobs.get(file) ?? null }))
}

/**
 * Load gate GitHub API headers from the short-lived SDLC_GH_TOKEN_FILE (or env
 * fallback), run fn, and always delete the token file in finally before the
 * PR's test command can run. Failed removal fails closed.
 * @template T
 * @param {NodeJS.ProcessEnv} env
 * @param {(headers: Record<string, string>) => Promise<T>} fn
 * @returns {Promise<T>}
 */
async function withGateHeaders(env, fn) {
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'sdlc-gate' }
  // The workflow hands the token over through a short-lived file written by a
  // process that already exited; this process's environment never holds it, so the
  // PR's test command cannot recover it from an ancestor's /proc environ. The
  // file is removed in a finally block and a failed removal fails closed: the
  // token file must never survive into the PR's test command.
  let token = ''
  let tokenFile = ''
  if (typeof env.SDLC_GH_TOKEN_FILE === 'string' && env.SDLC_GH_TOKEN_FILE) {
    tokenFile = env.SDLC_GH_TOKEN_FILE
    try { token = (await readFile(tokenFile, 'utf8')).trim() } catch { tokenFile = '' }
  }
  if (!token) token = env.GITHUB_TOKEN || env.GH_TOKEN || ''
  if (token) headers.Authorization = `Bearer ${token}`
  let removed = !tokenFile
  let result
  try {
    result = await fn(headers)
  } finally {
    if (tokenFile) {
      try { await rm(tokenFile, { force: true }); removed = true } catch { removed = false }
    }
  }
  if (!removed) throw new Error('cannot remove the gate token file before the PR test command runs')
  return result
}

/**
 * PR issue comments, read-only.
 * @param {string} repo @param {number} number @param {Record<string, string>} headers
 * @returns {Promise<{comments: Array<{id: unknown, body?: string, user?: {id?: unknown, login?: string, type?: string}, performed_via_github_app?: {id?: unknown}}>, truncated: boolean}>}
 */
async function fetchPrComments(repo, number, headers) {
  const comments = []
  for (let page = 1; page <= RESTRICTED_GRANT_COMMENT_PAGES; page++) {
    const res = await fetch(`https://api.github.com/repos/${repo}/issues/${number}/comments?per_page=100&page=${page}`, { headers })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const items = await res.json()
    if (!Array.isArray(items)) throw new Error('comments response is not a list')
    comments.push(...items)
    if (items.length < 100) break
  }
  return { comments, truncated: comments.length >= RESTRICTED_GRANT_COMMENT_PAGES * 100 }
}

/**
 * Changed files between base...head from trusted git history.
 * @param {string} cwd @param {NodeJS.ProcessEnv} env @param {string} base @param {string} head
 * @returns {Promise<Array<{filename: string, status: string}>>}
 */
async function allChangedFileEntries(cwd, env, base, head) {
  const entries = []
  const diff = await exec('git', ['-c', `safe.directory=${cwd}`, '-c', 'core.quotepath=off', 'diff', '--no-renames', '--name-status', '-z', `${base}...${head}`, '--'], { cwd, env, maxBuffer: 64 * 1024 * 1024 })
  const tokens = diff.stdout.split('\0')
  for (let i = 0; i + 1 < tokens.length; i += 2) {
    const code = tokens[i]
    const filename = tokens[i + 1]
    if (!code || !filename) continue
    entries.push({ filename, status: code.startsWith('A') ? 'added' : code.startsWith('D') ? 'removed' : 'modified' })
  }
  return entries
}

/**
 * Contract-as-grant fallback for restricted files in `sdlc / gate`.
 * Mirrors bin/grant-valid.mjs and bin/merge-pr.mjs safety rules using shared helpers.
 * @param {{cwd: string, env: NodeJS.ProcessEnv, pr: any, repo: string, base: string, head: string, restricted: Array<{path: string, sha: string, status: string}>, paths: string[], credential: object, headers: Record<string, string>, nowMs: number}} args
 * @returns {Promise<{ok: true, hash: string} | {ok: false, reason: string}>}
 */
async function verifyContractAsGrantForGate({ cwd, env, pr, repo, base, head, restricted, paths, credential, headers, nowMs }) {
  const entryWallMs = Date.now()
  const enrollment = classifyEnrollment(pr)
  if (!enrollment.enrolled || enrollment.isFork) {
    return { ok: false, reason: 'PR is not enrolled for contract-as-grant' }
  }
  let headCommitMessage = ''
  try {
    headCommitMessage = (await exec('git', ['-c', `safe.directory=${cwd}`, 'log', '-1', '--format=%B', head], { cwd, env, maxBuffer: 4 * 1024 * 1024 })).stdout
  } catch {
    return { ok: false, reason: 'cannot read head commit message from git' }
  }
  const ticketResult = resolveTrustedTicket(pr, { headCommitMessage })
  if (!ticketResult?.ok || !ticketResult.ticket) {
    return { ok: false, reason: ticketResult?.reason || 'no trusted ticket found for contract-as-grant' }
  }
  const ticket = ticketResult.ticket
  let ledgerIssue
  try {
    const cfg = JSON.parse(await readAtCommit(cwd, env, base, 'rules/contract-grants.json'))
    ledgerIssue = cfg?.ledgerIssue
  } catch {
    return { ok: false, reason: 'cannot read rules/contract-grants.json at base commit' }
  }
  if (!Number.isSafeInteger(ledgerIssue) || ledgerIssue <= 0) {
    return { ok: false, reason: 'invalid ledgerIssue in rules/contract-grants.json' }
  }
  const ledgerComments = []
  for (let page = 1; page <= RESTRICTED_GRANT_COMMENT_PAGES; page++) {
    const res = await fetch(`https://api.github.com/repos/${repo}/issues/${ledgerIssue}/comments?per_page=100&page=${page}`, { headers })
    if (!res.ok) return { ok: false, reason: `cannot read contract ledger comments (HTTP ${res.status})` }
    const items = await res.json()
    if (!Array.isArray(items)) return { ok: false, reason: 'contract ledger comments response is not a list' }
    ledgerComments.push(...items)
    if (items.length < 100) break
  }
  if (ledgerComments.length >= RESTRICTED_GRANT_COMMENT_PAGES * 100) {
    const extraRes = await fetch(`https://api.github.com/repos/${repo}/issues/${ledgerIssue}/comments?per_page=100&page=${RESTRICTED_GRANT_COMMENT_PAGES + 1}`, { headers })
    if (!extraRes.ok) return { ok: false, reason: 'contract ledger comments reached read limit; failing closed' }
    const extra = await extraRes.json()
    if (!Array.isArray(extra) || extra.length > 0) {
      return { ok: false, reason: 'contract ledger comments exceed read limit; failing closed' }
    }
  }
  const rawRuns = []
  let runsTruncated = false
  for (let page = 1; page <= CONTRACT_CHECK_RUN_PAGES; page++) {
    const qs = `check_name=${encodeURIComponent(CONTRACT_GATE_ENROLLED_CHECK)}&filter=all&per_page=100&page=${page}`
    const res = await fetch(`https://api.github.com/repos/${repo}/commits/${head}/check-runs?${qs}`, { headers })
    if (!res.ok) return { ok: false, reason: `cannot read ${CONTRACT_GATE_ENROLLED_CHECK} check runs (HTTP ${res.status})` }
    const data = await res.json()
    if (!Array.isArray(data?.check_runs)) return { ok: false, reason: `${CONTRACT_GATE_ENROLLED_CHECK} check-runs response invalid` }
    rawRuns.push(...data.check_runs)
    if (data.check_runs.length < 100) break
    if (page === CONTRACT_CHECK_RUN_PAGES) runsTruncated = true
  }
  if (runsTruncated) {
    return { ok: false, reason: `${CONTRACT_GATE_ENROLLED_CHECK} check-runs pagination exceeded limit; failing closed` }
  }
  const matchingRuns = rawRuns.filter(r => r?.name === CONTRACT_GATE_ENROLLED_CHECK && r?.app?.id === ACTIONS_APP_ID)
  const newestRun = matchingRuns.sort((a, b) => (b?.id ?? 0) - (a?.id ?? 0))[0] ?? null
  if (!newestRun || newestRun.status !== 'completed' || newestRun.conclusion !== 'success') {
    return { ok: false, reason: `missing successful ${CONTRACT_GATE_ENROLLED_CHECK} check run` }
  }
  const provenance = await verifyContractGateCheckRunProvenance({
    repo,
    head,
    checkRun: newestRun,
    prNumber: pr?.number,
    fetchJson: async (apiPath) => {
      const res = await fetch(`https://api.github.com${apiPath}`, { headers })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return res.json()
    },
  })
  if (!provenance.ok) {
    return { ok: false, reason: provenance.reason }
  }
  const annotations = []
  for (let page = 1; page <= CONTRACT_ANNOTATION_PAGES; page++) {
    const res = await fetch(`https://api.github.com/repos/${repo}/check-runs/${newestRun.id}/annotations?per_page=100&page=${page}`, { headers })
    if (!res.ok) return { ok: false, reason: `cannot read ${CONTRACT_GATE_ENROLLED_CHECK} annotations (HTTP ${res.status})` }
    const items = await res.json()
    if (!Array.isArray(items)) return { ok: false, reason: `${CONTRACT_GATE_ENROLLED_CHECK} annotations response is not a list` }
    annotations.push(...items)
    if (items.length < 100) break
  }
  const parsedOut = parseContractGateAnnotations(annotations, { repo, ticket, head })
  if (!parsedOut.ok) {
    return { ok: false, reason: parsedOut.reason || 'invalid contract-gate-enrolled annotations' }
  }
  const hasRestricted = Array.isArray(parsedOut.contract?.['restricted-files'])
    && parsedOut.contract['restricted-files'].length > 0
  if (!hasRestricted) {
    return { ok: false, reason: 'contract declares no restricted-files' }
  }
  const approval = approvedContractForTicket(
    ledgerComments,
    credential,
    { repo, ticket, hash: parsedOut.hash, requireMergeGrant: true, requireApprovePlans: true },
    nowMs,
  )
  if (!approval || !hasRestrictedContractApproval(approval)) {
    return { ok: false, reason: 'no valid contract approval with approvePlans and mergeWhenReady' }
  }
  const allChangedFiles = await allChangedFileEntries(cwd, env, base, head)
  /** @param {string} filePath */
  const readFileAtHead = async filePath => {
    try {
      const { stdout } = await exec('git', ['-c', `safe.directory=${cwd}`, 'show', `${head}:${filePath}`], { cwd, env, encoding: 'buffer', maxBuffer: 16 * 1024 * 1024 })
      return stdout
    } catch {
      return null
    }
  }
  const evalRes = await evaluateContractAsGrant({
    pr,
    headCommitMessage,
    repo,
    head,
    files: allChangedFiles,
    filesTruncated: false,
    contract: parsedOut.contract,
    approval,
    lockedPatterns: paths,
    contractGateResult: { ok: true, runId: newestRun.id },
    readFileAtHead,
    restrictedGrantVerified: hasRestricted && hasRestrictedContractApproval(approval),
    now: nowMs,
  })
  const postEvalNowMs = nowMs + Math.max(0, Date.now() - entryWallMs)
  if (evalRes.valid && evalRes.grantExp && Date.parse(evalRes.grantExp) <= postEvalNowMs) {
    return { ok: false, reason: `contract merge grant expired at ${evalRes.grantExp}` }
  }
  if (
    evalRes.valid &&
    evalRes.restrictedAuthorized === true &&
    Array.isArray(evalRes.restrictedFiles) &&
    restricted.every(r => evalRes.restrictedFiles.includes(r.path))
  ) {
    return { ok: true, hash: evalRes.hash }
  }
  return { ok: false, reason: evalRes.reason || 'contract-as-grant rejected restricted files' }
}

/**
 * Restricted-files grant enforcement (JAM-428). The changed locked files and their
 * head blob SHAs are built from trusted git history, the credential is read from the
 * PR base commit, and the signed grant line must verify against them. Fails closed
 * on missing, expired, mismatched or unverifiable grants.
 * @param {import('../cli.js').CommandContext} context
 * @param {{base: string, head: string, repo?: string, number?: number, hits: {file: string, entry: string}[], paths: string[]}} args
 * @returns {Promise<{name: string, status: string, message: string}[]>}
 */
async function restrictedGrantChecks(context, { base, head, hits, paths }) {
  const name = 'protected-changes'
  const failClosed = message => [{ name, status: 'fail', message }]
  let entries
  try {
    entries = await headFileEntries(context.cwd, context.env, base, head, hits.map(hit => hit.file))
  } catch {
    return failClosed('cannot read changed locked files at head; failing closed')
  }
  const restricted = findChangedRestrictedFiles(entries, paths)
  if (!restricted.length) return failClosed('protected paths changed but no restricted file entries could be built; failing closed')
  const summary = `${restricted.length} locked file(s): ${restricted.slice(0, 10).map(f => `${f.path}@${f.sha.slice(0, 7)}`).join(', ')}`
  // Repo, PR number and the head repository are needed only for the restricted
  // comment scan, never for ordinary PRs; a missing or forked identity fails
  // closed on the same message that names the changed locked files.
  let pr
  let repo = ''
  let headRepo
  let number
  try {
    pr = JSON.parse(await readFile(context.env.GITHUB_EVENT_PATH || '', 'utf8'))?.pull_request
    repo = pr?.base?.repo?.full_name
    headRepo = pr?.head?.repo?.full_name
    number = pr?.number
  } catch { /* identity is validated below */ }
  if (typeof repo !== 'string' || !repo.includes('/') || !Number.isSafeInteger(number)) {
    return failClosed(`PR changes ${restricted.length} protected path(s) and needs a verified sdlc-restricted-grant-v1 (PR event lacks repo or PR number): ${summary}`)
  }
  // Fork PRs (including deleted forks, whose head repository is null) are never
  // eligible for a restricted-files grant.
  if (headRepo !== repo) {
    return failClosed(`PR changes ${restricted.length} protected path(s) and needs a verified sdlc-restricted-grant-v1 (PR head repository is not the base repository): ${summary}`)
  }
  let credential
  try {
    credential = JSON.parse(await readAtCommit(context.cwd, context.env, base, 'rules/grant-credential.json'))
  } catch {
    return failClosed(`cannot read the grant credential at the PR base commit (${summary}); failing closed`)
  }
  if (!credential || typeof credential !== 'object' || Array.isArray(credential)) {
    return failClosed('grant credential at the PR base commit is not an object; failing closed')
  }
  try {
    return await withGateHeaders(context.env, async headers => {
      let commentData
      try {
        commentData = await fetchPrComments(repo, number, headers)
      } catch {
        return failClosed('cannot read PR comments to verify a restricted-files grant; failing closed')
      }
      if (commentData.truncated) return failClosed('PR comment scan limit reached; failing closed')
      let attempts = 0
      let skippedByAuthorCap = 0
      let lastReason = 'no sdlc-restricted-grant-v1 line found'
      // Candidate order follows RELAY IDENTITY, never comment body text (any commenter
      // can write the prefix): relayed comments first, newest first within each bucket,
      // and untrusted authors are capped so a flood of malformed lines cannot exhaust
      // the scan before an older, valid relayed grant is reached.
      const byIdDesc = (a, b) => (Number(b?.id) || 0) - (Number(a?.id) || 0)
      const comments = [...commentData.comments].sort(byIdDesc)
      const prioritized = [
        ...comments.filter(isRelayComment),
        ...comments.filter(c => !isRelayComment(c)),
      ]
      const authorAttempts = new Map()
      for (const comment of prioritized) {
        const relay = isRelayComment(comment)
        const authorKey = relay ? 'relay' : String(comment?.user?.id ?? comment?.user?.login ?? 'unknown')
        for (const line of extractRestrictedGrantLines(String(comment?.body ?? ''), MAX_GRANT_LINES_PER_COMMENT)) {
          if (!relay) {
            const used = authorAttempts.get(authorKey) ?? 0
            if (used >= RESTRICTED_GRANT_ATTEMPTS_PER_AUTHOR) { skippedByAuthorCap++; continue }
            authorAttempts.set(authorKey, used + 1)
          }
          if (attempts++ >= RESTRICTED_GRANT_ATTEMPTS) return failClosed(`restricted-grant verification limit reached (skipped ${skippedByAuthorCap} capped lines); failing closed`)
          let result
          try {
            result = verifyRestrictedGrant({ input: line, credential, expected: { repo, pr: number, head, files: restricted }, now: Date.now() })
          } catch {
            result = { valid: false, reason: 'malformed' }
          }
          if (result.valid) {
            return [{ name, status: 'pass', message: `verified sdlc-restricted-grant-v1 covers ${summary}` }]
          }
          lastReason = String(result.reason ?? 'malformed')
        }
      }
      let contractReason = 'contract-as-grant verification failed'
      try {
        const cg = await verifyContractAsGrantForGate({
          cwd: context.cwd,
          env: context.env,
          pr,
          repo,
          base,
          head,
          restricted,
          paths,
          credential,
          headers,
          nowMs: Date.now(),
        })
        if (cg.ok) {
          return [{ name, status: 'pass', message: `verified contract-as-grant (${cg.hash.slice(0, 8)}) covers ${summary}` }]
        }
        contractReason = cg.reason || contractReason
      } catch (err) {
        contractReason = err instanceof Error && err.message ? err.message : contractReason
      }
      return failClosed(
        `PR changes ${restricted.length} protected path(s) and needs either verified contract-as-grant authorization (${contractReason}) or a per-PR sdlc-restricted-grant-v1 (${lastReason}): ${summary}`,
      )
    })
  } catch (error) {
    const msg = error instanceof Error && error.message ? error.message : 'cannot verify restricted-files grant; failing closed'
    return failClosed(msg)
  }
}

/**
 * Attestation: PR authored by the App and carrying a container attestation for the current head.
 * Host-made PRs have neither. Reads only the event and the anchor baked into this image.
 * @param {import('../cli.js').CommandContext} context
 * @returns {Promise<{name: string, status: string, message: string}>}
 */
async function attestationCheck(context) {
  const name = 'attestation'
  try {
    const pr = JSON.parse(await readFile(context.env.GITHUB_EVENT_PATH || '', 'utf8'))?.pull_request
    const repo = pr?.base?.repo?.full_name
    const at = Date.parse(pr?.updated_at)
    if (typeof pr?.body !== 'string' || typeof repo !== 'string' || typeof pr?.head?.sha !== 'string' || !Number.isFinite(at)) {
      return { name, status: 'fail', message: 'PR event lacks body, repository, head or updated_at; cannot verify attestation' }
    }
    const result = verifyAttestation({ body: pr.body, repo, head: pr.head.sha, author: String(pr.user?.login ?? ''), at, anchor: await loadAnchor() })
    return { name, status: result.ok ? 'pass' : 'fail', message: result.message }
  } catch {
    return { name, status: 'fail', message: 'attestation could not be verified; failing closed' }
  }
}

/**
 * Summary, Verification and Risks must hold real text (see src/lib/pr-body.js).
 * An unreadable event or non-string body is the pr-marker check's failure, so skip here.
 * @param {import('../cli.js').CommandContext} context
 * @returns {Promise<{name: string, status: string, message: string}>}
 */
async function bodyCheck(context) {
  const name = 'pr-body'
  let body
  try { body = JSON.parse(await readFile(context.env.GITHUB_EVENT_PATH || '', 'utf8'))?.pull_request?.body } catch { /* pr-marker reports it */ }
  if (typeof body !== 'string') return { name, status: 'skip', message: 'no PR body to check' }
  const result = checkBody(body)
  return result.ok
    ? { name, status: 'pass', message: 'Summary, Verification and Risks have real text' }
    : { name, status: 'fail', message: `${result.problems.join('; ')}. Fill them in with sdlc pr open --summary/--verification/--risks or edit the PR body` }
}

/**
 * Automatically registered by src/cli.js's ci -> commands/ci.js loader.
 * PR body comes only from the Actions event file, never shell interpolation.
 * S0 marker semantics: exact v1 literal anywhere in body; duplicates harmless.
 * @param {string[]} args
 * @param {import('../cli.js').CommandContext} context
 */
export async function run(args, context) {
  if (args.length !== 1 || args[0] !== 'gate') return failure('usage: sdlc ci gate [--json]', 2)
  /** @type {{name: string, status: string, message: string}[]} */
  const checks = []
  try {
    const event = JSON.parse(await readFile(context.env.GITHUB_EVENT_PATH || '', 'utf8'))
    if (!event || typeof event.pull_request?.body !== 'string' || !event.pull_request.body.includes(marker)) {
      checks.push({ name: 'pr-marker', status: 'fail', message: `PR body must contain ${marker}; use sdlc pr` })
    } else {
      checks.push({ name: 'pr-marker', status: 'pass', message: 'sdlc PR marker present' })
    }
  } catch {
    checks.push({ name: 'pr-marker', status: 'fail', message: 'cannot read a valid PR event from GITHUB_EVENT_PATH' })
  }

  checks.push(...await protectedPathChecks(context))

  // The short-lived token file is removed as soon as the authenticated scan is done
  // and always before the PR's test command starts; a failed removal fails closed.
  if (typeof context.env.SDLC_GH_TOKEN_FILE === 'string' && context.env.SDLC_GH_TOKEN_FILE) {
    try {
      await rm(context.env.SDLC_GH_TOKEN_FILE, { force: true })
    } catch {
      checks.push({ name: 'protected-changes', status: 'fail', message: 'cannot remove the gate token file before the PR test command runs' })
    }
  }

  checks.push(await attestationCheck(context))
  checks.push(await secretsCheck(context))
  checks.push(await bodyCheck(context))

  const command = context.env.SDLC_TEST_COMMAND || ''
  if (!command.trim()) {
    checks.push({ name: 'tests', status: 'skip', message: 'no test-command configured' })
  } else if (checks.some(check => check.status === 'fail')) {
    checks.push({ name: 'tests', status: 'skip', message: 'prerequisite checks failed' })
  } else {
    const result = await runTests(command, context)
    checks.push({ name: 'tests', status: result.ok ? 'pass' : 'fail', message: result.message })
  }

  if (context.env.GITHUB_STEP_SUMMARY) {
    try {
      await appendFile(context.env.GITHUB_STEP_SUMMARY, renderSummary(checks))
    } catch {
      checks.push({ name: 'summary', status: 'fail', message: 'cannot write GITHUB_STEP_SUMMARY' })
    }
  }
  const errors = checks.filter(check => check.status === 'fail').map(check => `${check.name}: ${check.message}`)
  return errors.length ? failure(errors, 1, { checks }) : success({ checks })
}
