import { chmod, lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { promisify } from 'node:util'
import type { CommandContext } from '../cli.ts'
import { failure, success } from '../lib/json.ts'
import { createScope, describeFinding, PrivacyError, scanHistory, scanStaged, scanText } from '../lib/privacy.ts'
import type { Finding } from '../lib/privacy.ts'

const exec = promisify(execFile)
const HOOK_MARK = '# sdlc-privacy-hook v1'
const USAGE = `usage: sdlc privacy <subcommand> [--secrets-only] [--json]
  scan-staged [--message-file FILE]   staged diff plus commit message file
  scan-text [--file FILE] [--label NAME]   text from FILE or stdin (PR title/body)
  scan-history [PATH]                 all history of the repo at PATH (default .)
  install-hook [--force]              write pre-commit and commit-msg hooks
Secrets use gitleaks (fail closed if missing). Private terms come from
SDLC_PRIVATE_TERMS or ~/.config/sdlc/private-terms (mode 0600). --secrets-only
skips the denylist (CI). Exit: 0 clean, 1 finding or gate error, 2 usage.`

const HOOKS = {
  'pre-commit': 'exec sdlc privacy scan-staged',
  'commit-msg': 'exec sdlc privacy scan-staged --message-file "$1"',
}

class UsageError extends Error {}

function parseOptions(args: string[], valued: string[], flags: string[]) {
  const options: Record<string, string | boolean> = {}
  const positional: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? ''
    if (valued.includes(arg)) {
      if (arg in options || i + 1 >= args.length) throw new UsageError(`bad or repeated ${arg}`)
      options[arg] = args[++i] ?? ''
    } else if (flags.includes(arg)) {
      if (arg in options) throw new UsageError(`repeated ${arg}`)
      options[arg] = true
    } else if (arg.startsWith('--')) throw new UsageError(`unknown option ${arg}`)
    else positional.push(arg)
  }
  return { options, positional }
}

function report(findings: Finding[], sources: number) {
  if (!findings.length) return success({ clean: true, findings: [], sources })
  return failure(
    `privacy scan refused: ${String(findings.length)} finding(s); ${findings.slice(0, 20).map(describeFinding).join('; ')}`,
    1,
    { clean: false, findings, sources },
  )
}

async function readAll(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of stream) chunks.push(Buffer.from(chunk))
  return Buffer.concat(chunks)
}

async function gitPath(cwd: string, env: NodeJS.ProcessEnv, path: string): Promise<string> {
  try {
    return resolve(cwd, (await exec('git', ['rev-parse', '--git-path', path], { cwd, env })).stdout.trim())
  } catch {
    throw new PrivacyError('not a git repository')
  }
}

async function installHooks(context: CommandContext, force: boolean) {
  const dir = await gitPath(context.cwd, context.env, 'hooks')
  await mkdir(dir, { recursive: true })
  const written: string[] = []
  // Check every target first so a foreign hook never leaves a partial install.
  for (const name of Object.keys(HOOKS)) {
    const target = resolve(dir, name)
    let existing: Awaited<ReturnType<typeof lstat>> | null = null
    try {
      existing = await lstat(target)
    } catch {
      /* absent */
    }
    if (existing && !force && !(existing.isFile() && (await readFile(target, 'utf8')).includes(HOOK_MARK))) {
      throw new PrivacyError(`${name} hook exists and is not an sdlc hook; use --force to replace it`)
    }
  }
  for (const [name, command] of Object.entries(HOOKS)) {
    const target = resolve(dir, name)
    const script = `#!/bin/sh\n${HOOK_MARK}\ncommand -v sdlc >/dev/null 2>&1 || { echo 'sdlc not found on PATH: privacy hook refuses (fail closed)' >&2; exit 1; }\n${command}\n`
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, script, { mode: 0o755 })
    await chmod(target, 0o755)
    written.push(name)
  }
  return { hooksDir: dir, installed: written }
}

export async function run(
  args: string[],
  context: CommandContext,
  dependencies: { stdin?: NodeJS.ReadableStream } = {},
) {
  try {
    const [sub, ...rest] = args
    if (sub !== 'scan-staged' && sub !== 'scan-text' && sub !== 'scan-history' && sub !== 'install-hook')
      throw new UsageError(USAGE)
    const { options, positional } = parseOptions(
      rest,
      ['--message-file', '--file', '--label'],
      ['--secrets-only', '--force'],
    )
    const allowed = {
      'scan-staged': ['--message-file', '--secrets-only'],
      'scan-text': ['--file', '--label', '--secrets-only'],
      'scan-history': ['--secrets-only'],
      'install-hook': ['--force'],
    }[sub]
    if (Object.keys(options).some(key => !allowed.includes(key))) throw new UsageError(`option not valid for ${sub}`)
    if (sub !== 'scan-history' && positional.length) throw new UsageError(`${sub} takes no positional arguments`)
    if (positional.length > 1) throw new UsageError('scan-history takes at most one PATH')
    if (sub === 'install-hook') {
      const data = await installHooks(context, options['--force'] === true)
      if (!context.json) context.stdout(`installed ${data.installed.join(', ')} in ${data.hooksDir}\n`)
      return success(data)
    }
    const secretsOnly = options['--secrets-only'] === true
    const scope = await createScope(context, secretsOnly)
    let findings: Finding[]
    const sources = 1
    if (sub === 'scan-staged') {
      scope.cwd = resolve(context.cwd)
      findings = await scanStaged(
        scope,
        options['--message-file'] ? { messageFile: resolve(context.cwd, String(options['--message-file'])) } : {},
      )
    } else if (sub === 'scan-history') {
      scope.cwd = resolve(context.cwd, positional[0] ?? '.')
      findings = await scanHistory(scope)
    } else {
      const label = String(options['--label'] ?? 'text')
      if (!/^[\w.-]{1,32}$/.test(label)) throw new UsageError('--label must be 1-32 word characters')
      let text: Buffer
      try {
        text = options['--file']
          ? await readFile(resolve(context.cwd, String(options['--file'])))
          : await readAll(dependencies.stdin ?? process.stdin)
      } catch {
        throw new PrivacyError('cannot read input to scan; refusing')
      }
      findings = await scanText(text, label, scope)
    }
    const result = report(findings, sources)
    if (result.exitCode === 0 && !context.json)
      context.stdout(`privacy: clean${secretsOnly ? ' (secrets only)' : ''}\n`)
    return result
  } catch (error) {
    if (error instanceof UsageError) return failure(error.message, 2)
    if (error instanceof PrivacyError) return failure(error.message, 1)
    return failure('privacy command failed', 1)
  }
}
