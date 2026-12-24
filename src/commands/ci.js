// @ts-check
import { appendFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { failure, success } from '../lib/json.js'
import { loadAnchor, verifyAttestation } from '../lib/attest.js'
import { changedPaths, matchProtected, readAtCommit } from '../lib/protected.js'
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
    const child = spawn('/bin/sh', ['-c', command], {
      cwd: context.cwd, env: context.env, stdio: ['ignore', 'pipe', 'pipe'],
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
 * merge-base(base, head) and head that matches the list fails the gate; those
 * changes land only through an admin (human) path. Fails closed on any error.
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
    results.push(hits.length
      ? { name: changes, status: 'fail', message: `PR changes ${hits.length} protected path(s); admin-only: ${hits.slice(0, 10).map(hit => `${hit.file} (${hit.entry})`).join(', ')}` }
      : { name: changes, status: 'pass', message: 'no protected paths changed' })
  } catch {
    results.push({ name: changes, status: 'fail', message: 'cannot list changed paths; checkout needs fetch-depth: 0' })
  }
  return results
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
