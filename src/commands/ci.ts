import { appendFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import type { CommandContext } from '../cli.ts'
import { runChecks } from '../lib/check/index.ts'
import { dig, failure, success } from '../lib/json.ts'
import { createScope, describeFinding, PrivacyError, scanText } from '../lib/privacy.ts'

const exec = promisify(execFile)

const marker = '<!-- sdlc:pr v1 -->'

type Check = { name: string; status: string; message: string }

/**
 * S0 portable glob-list format: one repo-relative path/glob per line. Blank
 * lines and whole-line # comments are ignored. This only validates the list;
 * protected-file change enforcement belongs to S2 (REQ-CI-01).
 */
export function parseProtectedPaths(text: string): string[] {
  const paths: string[] = []
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    if (
      !/^[A-Za-z0-9_.*?/@+-]+$/.test(line) ||
      line.startsWith('/') ||
      line.split('/').some(part => part === '..' || part === '.' || part === '')
    ) {
      throw new Error(`invalid protected-paths entry at line ${String(index + 1)}`)
    }
    paths.push(line)
  }
  if (!paths.length) throw new Error('protected-paths must contain at least one path')
  return paths
}

function escapeCell(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('|', '&#124;')
    .replaceAll('\n', ' ')
}

export function renderSummary(checks: Check[]): string {
  return `## SDLC S0 gate\n\n| Check | Result | Detail |\n| --- | --- | --- |\n${checks
    .map(check => `| ${escapeCell(check.name)} | ${escapeCell(check.status)} | ${escapeCell(check.message)} |`)
    .join('\n')}\n`
}

/**
 * Shell syntax is intentional: SDLC_TEST_COMMAND is trusted, reviewed workflow
 * configuration, never PR body/branch data. Child output goes to stderr, leaving
 * stdout exclusively to the router's JSON contract.
 */
function runTests(command: string, context: CommandContext): Promise<{ ok: boolean; message: string }> {
  return new Promise(resolve => {
    const child = spawn('/bin/sh', ['-c', command], {
      cwd: context.cwd,
      env: context.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    child.stdout.on('data', (chunk: Buffer) => {
      context.stderr(chunk.toString())
    })
    child.stderr.on('data', (chunk: Buffer) => {
      context.stderr(chunk.toString())
    })
    child.on('error', () => {
      resolve({ ok: false, message: 'test command could not start' })
    })
    child.on('close', (code, signal) => {
      resolve({
        ok: code === 0 && signal === null,
        message: signal ? `test command terminated by ${signal}` : `test command exited ${String(code)}`,
      })
    })
  })
}

/**
 * Secrets-only privacy scan (gitleaks, no denylist) of PR title, body and commit
 * messages. Fails closed: missing gitleaks, unreadable event or git failure fail.
 * Needs a checkout with the base..head history (fetch-depth: 0). The container
 * user may not own the runner-provided checkout, so git is told to trust cwd
 * (otherwise git refuses with "dubious ownership" and the gate fails closed).
 */
async function secretsCheck(context: CommandContext): Promise<Check> {
  const name = 'privacy-secrets'
  try {
    const event: unknown = JSON.parse(await readFile(context.env.GITHUB_EVENT_PATH || '', 'utf8'))
    const title = dig(event, 'pull_request', 'title')
    const body = dig(event, 'pull_request', 'body')
    const baseSha = dig(event, 'pull_request', 'base', 'sha')
    const headSha = dig(event, 'pull_request', 'head', 'sha')
    const hex = /^[0-9a-f]{40,64}$/
    if (
      typeof title !== 'string' ||
      typeof body !== 'string' ||
      typeof baseSha !== 'string' ||
      typeof headSha !== 'string' ||
      !hex.test(baseSha) ||
      !hex.test(headSha)
    ) {
      return { name, status: 'fail', message: 'PR event lacks title, body or base/head SHAs; cannot scan' }
    }
    let messages: string
    try {
      messages = (
        await exec(
          'git',
          ['-c', `safe.directory=${context.cwd}`, 'log', '--format=%B%n', `${baseSha}..${headSha}`, '--'],
          { cwd: context.cwd, env: context.env, maxBuffer: 64 * 1024 * 1024 },
        )
      ).stdout
    } catch {
      return { name, status: 'fail', message: 'cannot read commit messages; checkout needs fetch-depth: 0' }
    }
    const scope = await createScope(context, true)
    const findings = [
      ...(await scanText(title, 'title', scope)),
      ...(await scanText(body, 'body', scope)),
      ...(await scanText(messages, 'commit-messages', scope)),
    ]
    if (findings.length)
      return {
        name,
        status: 'fail',
        message: `${String(findings.length)} secret finding(s): ${findings.slice(0, 10).map(describeFinding).join('; ')}`,
      }
    return { name, status: 'pass', message: 'no secrets in PR title, body or commit messages' }
  } catch (error) {
    return {
      name,
      status: 'fail',
      message: error instanceof PrivacyError ? error.message : 'secret scan could not run; failing closed',
    }
  }
}

/**
 * The code-standards row runs the same checks as `sdlc check`. Repos without .sdlc/check.json have not
 * opted in, so the row skips and the gate keeps passing for them.
 */
async function codeStandardsCheck(context: CommandContext, earlierFailed: boolean): Promise<Check> {
  const name = 'code-standards'
  if (earlierFailed) return { name, status: 'skip', message: 'prerequisite checks failed' }
  const result = await runChecks(context.cwd, [], { stderr: context.stderr })
  if (!result.optedIn) return { name, status: 'skip', message: 'not opted in' }
  const failed = result.checks.filter(check => check.status === 'fail')
  if (failed.length > 0) {
    return { name, status: 'fail', message: failed.map(check => `${check.name}: ${check.message}`).join('; ') }
  }
  const ran = result.checks.filter(check => check.status === 'pass').length
  return { name, status: 'pass', message: `${String(ran)} code standards checks passed` }
}

/**
 * Automatically registered by src/cli.ts's ci -> commands/ci.ts loader.
 * PR body comes only from the Actions event file, never shell interpolation.
 * S0 marker semantics: exact v1 literal anywhere in body; duplicates harmless.
 */
export async function run(args: string[], context: CommandContext) {
  if (args.length !== 1 || args[0] !== 'gate') return failure('usage: sdlc ci gate [--json]', 2)
  const checks: Check[] = []
  try {
    const event: unknown = JSON.parse(await readFile(context.env.GITHUB_EVENT_PATH || '', 'utf8'))
    const body = dig(event, 'pull_request', 'body')
    if (!event || typeof body !== 'string' || !body.includes(marker)) {
      checks.push({ name: 'pr-marker', status: 'fail', message: `PR body must contain ${marker}; use sdlc pr` })
    } else {
      checks.push({ name: 'pr-marker', status: 'pass', message: 'sdlc PR marker present' })
    }
  } catch {
    checks.push({ name: 'pr-marker', status: 'fail', message: 'cannot read a valid PR event from GITHUB_EVENT_PATH' })
  }

  try {
    const paths = parseProtectedPaths(await readFile(join(context.cwd, '.sdlc/protected-paths'), 'utf8'))
    checks.push({
      name: 'protected-paths',
      status: 'pass',
      message: `${String(paths.length)} valid paths (S0 syntax only)`,
    })
  } catch (error) {
    const message =
      error instanceof Error && error.message.startsWith('invalid protected-paths entry')
        ? error.message
        : error instanceof Error && error.message === 'protected-paths must contain at least one path'
          ? error.message
          : 'cannot read .sdlc/protected-paths'
    checks.push({ name: 'protected-paths', status: 'fail', message })
  }

  checks.push(await secretsCheck(context))

  const command = context.env.SDLC_TEST_COMMAND || ''
  if (!command.trim()) {
    checks.push({ name: 'tests', status: 'skip', message: 'no test-command configured' })
  } else if (checks.some(check => check.status === 'fail')) {
    checks.push({ name: 'tests', status: 'skip', message: 'prerequisite checks failed' })
  } else {
    const result = await runTests(command, context)
    checks.push({ name: 'tests', status: result.ok ? 'pass' : 'fail', message: result.message })
  }

  checks.push(
    await codeStandardsCheck(
      context,
      checks.some(check => check.status === 'fail'),
    ),
  )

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
