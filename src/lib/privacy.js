// @ts-check
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Privacy gate library. Two detectors:
 *  - secrets: gitleaks (fail closed when missing or failing)
 *  - private terms: local denylist, one case-insensitive substring per line.
 * Findings NEVER carry matched text, the term, or the secret. Only locations:
 * kind, where, file, commit, line, denylistLine, rule.
 * @typedef {{kind: 'term' | 'secret', where: string, file?: string, commit?: string,
 *   line?: number, denylistLine?: number, rule?: string}} Finding
 * @typedef {{line: number, needle: string}} Term
 * @typedef {{cwd: string, env: NodeJS.ProcessEnv, terms: Term[] | null}} Scope
 */

/** Safe-to-print failure. Messages must never include denylist content. */
export class PrivacyError extends Error {}

const LEAK_EXIT = 42

/** @param {NodeJS.ProcessEnv} env */
export function denylistPath(env) {
  if (env.SDLC_PRIVATE_TERMS) return env.SDLC_PRIVATE_TERMS
  if (!env.HOME) throw new PrivacyError('cannot locate private-terms: HOME and SDLC_PRIVATE_TERMS unset')
  return join(env.HOME, '.config/sdlc/private-terms')
}

/**
 * Fail closed: missing, unreadable, not a regular file, group/world accessible
 * or empty denylist all throw. Never echo the file content.
 * @param {NodeJS.ProcessEnv} env
 * @returns {Promise<Term[]>}
 */
export async function loadDenylist(env) {
  const path = denylistPath(env)
  let info
  try { info = await stat(path) } catch { throw new PrivacyError('private-terms denylist missing or unreadable; refusing') }
  if (!info.isFile()) throw new PrivacyError('private-terms denylist is not a regular file; refusing')
  if ((info.mode & 0o077) !== 0) throw new PrivacyError('private-terms denylist is group/world accessible; chmod 600 it; refusing')
  let text
  try { text = await readFile(path, 'utf8') } catch { throw new PrivacyError('private-terms denylist unreadable; refusing') }
  return parseDenylist(text)
}

/** @param {string} text @returns {Term[]} */
export function parseDenylist(text) {
  /** @type {Term[]} */
  const terms = []
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    terms.push({ line: index + 1, needle: line.toLowerCase() })
  }
  if (!terms.length) throw new PrivacyError('private-terms denylist has no terms; refusing')
  return terms
}

/** Denylist line numbers whose term occurs in text.
 * @param {string} text @param {Term[]} terms */
export function matchTerms(text, terms) {
  const lower = text.toLowerCase()
  return terms.filter(term => lower.includes(term.needle)).map(term => term.line)
}

/** Path shown in findings; a path containing a term is redacted entirely.
 * @param {string | undefined} path @param {Term[] | null} terms */
function safePath(path, terms) {
  if (!path) return undefined
  return terms && matchTerms(path, terms).length ? '(redacted path)' : path
}

/**
 * Term findings for plain text (title, body, message, stdin file).
 * @param {string} text @param {string} where @param {Term[]} terms
 * @param {{file?: string, commit?: string}} [origin]
 * @returns {Finding[]}
 */
export function scanTermsInText(text, where, terms, origin = {}) {
  /** @type {Finding[]} */
  const findings = []
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    for (const denylistLine of matchTerms(line, terms)) {
      findings.push({ kind: 'term', where, ...(origin.file ? { file: safePath(origin.file, terms) } : {}),
        ...(origin.commit ? { commit: origin.commit } : {}), line: index + 1, denylistLine })
    }
  }
  return findings
}

/**
 * Run a process, optionally feeding stdin. Resolves with code (null if signal).
 * @param {string} command @param {string[]} args
 * @param {{cwd: string, env: NodeJS.ProcessEnv, input?: string | Buffer}} options
 * @returns {Promise<{code: number | null, stdout: string, error?: NodeJS.ErrnoException}>}
 */
function spawnCollect(command, args, options) {
  return new Promise(resolve => {
    const child = spawn(command, args, { cwd: options.cwd, env: options.env, stdio: ['pipe', 'pipe', 'ignore'] })
    let stdout = ''
    child.stdout.on('data', chunk => { stdout += chunk })
    child.on('error', error => resolve({ code: null, stdout, error: /** @type {NodeJS.ErrnoException} */ (error) }))
    child.on('close', code => resolve({ code, stdout }))
    child.stdin.on('error', () => {})
    child.stdin.end(options.input)
  })
}

/**
 * Run gitleaks and map its JSON report to location-only findings.
 * Exit 0 clean, LEAK_EXIT leaks, anything else (incl. missing binary) fails closed.
 * @param {string[]} args gitleaks subcommand and flags
 * @param {Scope} scope @param {string} where @param {string | Buffer} [input]
 * @returns {Promise<Finding[]>}
 */
async function gitleaks(args, scope, where, input) {
  const dir = await mkdtemp(join(tmpdir(), 'sdlc-gitleaks-'))
  const report = join(dir, 'report.json')
  try {
    const result = await spawnCollect('gitleaks', [...args, '--no-banner', '--redact', '--exit-code', String(LEAK_EXIT),
      '--report-format', 'json', '--report-path', report, '--log-level', 'error'], { cwd: scope.cwd, env: scope.env, input })
    if (result.error?.code === 'ENOENT') throw new PrivacyError('gitleaks not found on PATH; refusing (fail closed)')
    if (result.error) throw new PrivacyError('gitleaks could not start; refusing (fail closed)')
    if (result.code === 0) return []
    if (result.code !== LEAK_EXIT) throw new PrivacyError('gitleaks failed to scan; refusing (fail closed)')
    let parsed
    try { parsed = JSON.parse(await readFile(report, 'utf8')) } catch { throw new PrivacyError('gitleaks report unreadable; refusing (fail closed)') }
    if (!Array.isArray(parsed) || !parsed.length) throw new PrivacyError('gitleaks report invalid; refusing (fail closed)')
    return parsed.map((/** @type {any} */ item) => ({
      kind: /** @type {const} */ ('secret'), where,
      ...(typeof item?.File === 'string' && item.File ? { file: safePath(item.File, scope.terms) } : {}),
      ...(typeof item?.Commit === 'string' && item.Commit ? { commit: item.Commit } : {}),
      ...(Number.isSafeInteger(item?.StartLine) ? { line: item.StartLine } : {}),
      rule: typeof item?.RuleID === 'string' ? item.RuleID.replace(/[^\w.-]/g, '') : 'unknown',
    }))
  } finally { await rm(dir, { recursive: true, force: true }) }
}

/** @param {string[]} args @param {Scope} scope */
async function git(args, scope) {
  const result = await spawnCollect('git', args, { cwd: scope.cwd, env: scope.env })
  if (result.code !== 0) throw new PrivacyError('git command failed during privacy scan; refusing')
  return result.stdout
}

/**
 * Build a scope. secretsOnly skips the denylist entirely (CI mode).
 * @param {{cwd: string, env: NodeJS.ProcessEnv}} context @param {boolean} secretsOnly
 * @returns {Promise<Scope>}
 */
export async function createScope(context, secretsOnly) {
  return { cwd: context.cwd, env: context.env, terms: secretsOnly ? null : await loadDenylist(context.env) }
}

/**
 * Scan free text (PR title/body, commit message, stdin).
 * @param {string | Buffer} text @param {string} where @param {Scope} scope
 * @returns {Promise<Finding[]>}
 */
export async function scanText(text, where, scope) {
  const string = typeof text === 'string' ? text : text.toString('utf8')
  const findings = scope.terms ? scanTermsInText(string, where, scope.terms) : []
  findings.push(...await gitleaks(['stdin'], scope, where, text))
  return findings
}

/**
 * Staged diff (added lines + paths) and optional commit message file.
 * @param {Scope} scope @param {{messageFile?: string}} options
 * @returns {Promise<Finding[]>}
 */
export async function scanStaged(scope, options = {}) {
  /** @type {Finding[]} */
  const findings = []
  if (scope.terms) {
    const names = (await git(['-c', 'core.quotepath=false', 'diff', '--cached', '--name-only', '-z', '--no-renames'], scope)).split('\0').filter(Boolean)
    for (const name of names) {
      for (const denylistLine of matchTerms(name, scope.terms)) findings.push({ kind: 'term', where: 'path', denylistLine })
    }
    const diff = await git(['-c', 'core.quotepath=false', 'diff', '--cached', '-U0', '--no-color', '--no-ext-diff', '--no-renames'], scope)
    findings.push(...scanDiffText(diff, scope.terms, {}))
  }
  findings.push(...await gitleaks(['git', '--staged', scope.cwd], scope, 'diff'))
  if (options.messageFile) {
    let message
    try { message = await readFile(options.messageFile) } catch { throw new PrivacyError('commit message file unreadable; refusing') }
    findings.push(...await scanText(message, 'message', scope))
  }
  return findings
}

/**
 * Walk a unified diff and flag added lines containing terms.
 * @param {string} diff @param {Term[]} terms @param {{commit?: string}} origin
 * @returns {Finding[]}
 */
export function scanDiffText(diff, terms, origin) {
  /** @type {Finding[]} */
  const findings = []
  let file = ''
  let line = 0
  for (const text of diff.split('\n')) {
    if (text.startsWith('+++ ')) { file = text.startsWith('+++ b/') ? text.slice(6) : ''; continue }
    if (text.startsWith('--- ')) continue
    const hunk = /^@@ -\S+ \+(\d+)(?:,\d+)? @@/.exec(text)
    if (hunk) { line = Number(hunk[1]); continue }
    if (text.startsWith('+')) {
      for (const denylistLine of matchTerms(text.slice(1), terms)) {
        findings.push({ kind: 'term', where: 'diff', ...(file ? { file: safePath(file, terms) } : {}),
          ...(origin.commit ? { commit: origin.commit } : {}), line, denylistLine })
      }
      line++
    }
  }
  return findings
}

/**
 * Scan git history for terms (messages, author/committer identities, paths, added
 * lines), streamed so large repos do not buffer. revs defaults to --all.
 * @param {Scope} scope @param {string[]} revs
 * @returns {Promise<Finding[]>}
 */
async function scanLogTerms(scope, revs) {
  const terms = /** @type {Term[]} */ (scope.terms)
  /** @type {Finding[]} */
  const findings = []
  const child = spawn('git', ['-c', 'core.quotepath=false', 'log', '-p', '-U0', '--no-color', '--no-ext-diff', '--no-renames',
    '--format=%x01%H%x02%an <%ae>%x02%cn <%ce>%x02%B%x03', ...revs, '--'], { cwd: scope.cwd, env: scope.env, stdio: ['ignore', 'pipe', 'ignore'] })
  const exited = new Promise(resolve => { child.on('close', resolve); child.on('error', () => resolve(-1)) })
  let commit = ''
  let state = 'idle'
  let messageLine = 0
  let file = ''
  let line = 0
  /** @param {string} where @param {string} text @param {number} [at] @param {string} [path] */
  const flag = (where, text, at, path) => {
    for (const denylistLine of matchTerms(text, terms)) {
      findings.push({ kind: 'term', where, ...(path ? { file: safePath(path, terms) } : {}), commit, ...(at ? { line: at } : {}), denylistLine })
    }
  }
  for await (const text of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
    if (state === 'idle' || state === 'diff') {
      if (text.startsWith('\x01')) {
        const parts = text.slice(1).split('\x02')
        commit = parts[0]
        flag('author', parts.slice(1, 3).join(' '))
        messageLine = 1
        const first = parts.slice(3).join('\x02')
        state = 'message'
        if (first.includes('\x03')) { flag('message', first.replace('\x03', ''), 1); state = 'diff'; file = '' } else flag('message', first, 1)
        continue
      }
      if (state === 'diff') {
        if (text.startsWith('diff --git ')) { flag('path', text.slice(11)); continue }
        if (text.startsWith('+++ ')) { file = text.startsWith('+++ b/') ? text.slice(6) : ''; continue }
        if (text.startsWith('--- ')) continue
        const hunk = /^@@ -\S+ \+(\d+)(?:,\d+)? @@/.exec(text)
        if (hunk) { line = Number(hunk[1]); continue }
        if (text.startsWith('+')) { flag('diff', text.slice(1), line, file); line++ }
      }
    } else {
      messageLine++
      if (text.includes('\x03')) { flag('message', text.replace('\x03', ''), messageLine); state = 'diff'; file = '' } else flag('message', text, messageLine)
    }
  }
  if ((await exited) !== 0) throw new PrivacyError('git log failed during privacy scan; refusing')
  return findings
}

/**
 * Whole history (default) or an explicit rev list/range for secrets and terms.
 * @param {Scope} scope @param {{revs?: string[]}} [options]
 * @returns {Promise<Finding[]>}
 */
export async function scanHistory(scope, options = {}) {
  const revs = options.revs?.length ? options.revs : ['--all']
  const findings = scope.terms ? await scanLogTerms(scope, revs) : []
  const opts = options.revs?.length ? options.revs.join(' ') : '--all'
  findings.push(...await gitleaks(['git', `--log-opts=${opts}`, scope.cwd], scope, 'history'))
  return findings
}

/** One-line, location-only rendering. No matched text, ever.
 * @param {Finding} finding */
export function describeFinding(finding) {
  const parts = [finding.kind === 'secret' ? `secret (${finding.rule ?? 'unknown'})` : `private term (denylist line ${finding.denylistLine})`,
    `in ${finding.where}`]
  if (finding.file) parts.push(finding.file + (finding.line ? `:${finding.line}` : ''))
  else if (finding.line) parts.push(`line ${finding.line}`)
  if (finding.commit) parts.push(`commit ${finding.commit.slice(0, 12)}`)
  return parts.join(' ')
}
