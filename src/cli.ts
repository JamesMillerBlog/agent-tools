import { dig, envelope, failure, isCommandResult, success } from './lib/json.ts'
import type { CommandResult } from './lib/json.ts'

/**
 * Core consumes --json, --help/-h and --version/-v before dispatch (unless after
 * --). Each handler validates its own remaining options and positional args.
 * Context env/cwd are explicit so tests need not mutate global process state.
 * stdout/stderr accept strings; JSON handlers must leave stdout to the router.
 * Human-mode stdout is buffered and replaces default data rendering on success
 * (e.g. token --raw). Failed handlers never flush buffered stdout.
 */
export type CommandContext = {
  json: boolean
  cwd: string
  env: NodeJS.ProcessEnv
  stdout: (text: string) => void
  stderr: (text: string) => void
}
export type CommandHandler = (args: string[], context: CommandContext) => CommandResult | Promise<CommandResult>

export const commands = [
  { name: 'pr', slice: 'S0', description: 'Open a pull request and shepherd it to ready' },
  { name: 'setup-repo', slice: 'S0', description: 'Prepare or check repository setup' },
  { name: 'recipe', slice: 'S0', description: 'Manage Mac Docker environments' },
  { name: 'token', slice: 'S0', description: 'Configure and mint worker tokens' },
  { name: 'ci', slice: 'S0', description: 'Run the CI gate' },
  { name: 'privacy', slice: 'S0', description: 'Scan for secrets and private terms' },
  { name: 'status', slice: 'S0', description: 'Show version, config and image digest' },
  { name: 'new', slice: 'S2', description: 'Start an SDLC project' },
  { name: 'check', slice: 'TS', description: 'Run code standards checks' },
  { name: 'approve', slice: 'S3', description: 'Approve a plan' },
  { name: 'tickets', slice: 'S2', description: 'Write ticket SDLC blocks' },
  { name: 'lock', slice: 'S2', description: 'Lock protected paths' },
  { name: 'grant', slice: 'S3', description: 'Create a merge grant' },
  { name: 'verify', slice: 'S3', description: 'Verify signed approvals' },
]

export const help = `Usage: sdlc <command> [options]

Shipped in S0:
${commands
  .filter(command => command.slice === 'S0')
  .map(command => `  ${command.name.padEnd(12)} ${command.description}`)
  .join('\n')}

Shipped in TS:
${commands
  .filter(command => command.slice === 'TS')
  .map(command => `  ${command.name.padEnd(12)} ${command.description}`)
  .join('\n')}

Later slices:
${commands
  .filter(command => command.slice !== 'S0' && command.slice !== 'TS')
  .map(command => `  ${command.name.padEnd(12)} not yet (${command.slice})`)
  .join('\n')}

Options:
  --help, -h   Show help without loading command modules
  --version, -v Show installed version
  --json       Emit one JSON envelope: {ok, command, data, errors}
  --           End global options; pass remaining arguments to command

Exit codes: 0 ok, 1 check failed, 2 usage error, 3 pending timeout (pr shepherd).
Command options are validated by each handler. S0 handlers arrive in stacked PRs.
`

async function loadCommand(name: string): Promise<{ run?: CommandHandler }> {
  // reason: dynamic import is untyped; each command module exports run as a CommandHandler by contract.
  return import(`./commands/${name}.ts`) as Promise<{ run?: CommandHandler }>
}

/**
 * Main entry, also the contract-test seam for future command implementations.
 * Inject loadCommand to exercise handler outcomes without network or secrets.
 */
export async function runCli(
  argv: string[],
  options: {
    cwd?: string
    env?: NodeJS.ProcessEnv
    stdout?: (text: string) => void
    stderr?: (text: string) => void
    loadCommand?: (name: string) => Promise<{ run?: CommandHandler }>
  } = {},
): Promise<number> {
  const stdout =
    options.stdout ??
    (text => {
      process.stdout.write(text)
    })
  const stderr =
    options.stderr ??
    (text => {
      process.stderr.write(text)
    })
  const separator = argv.indexOf('--')
  const globalArgs = separator === -1 ? argv : argv.slice(0, separator)
  const json = globalArgs.includes('--json')
  const args = globalArgs.filter(arg => arg !== '--json')
  if (separator !== -1) args.push(...argv.slice(separator + 1))
  const command = args[0] && !args[0].startsWith('-') ? args[0] : 'sdlc'

  function finish(input: CommandResult, text?: string): number {
    let result = input
    // Validate serializability even for human output. Never leak exception text.
    let output: string
    try {
      output = JSON.stringify(envelope(command, result))
      const parsed: unknown = JSON.parse(output)
      if (!parsed || typeof parsed !== 'object' || !('data' in parsed)) throw new Error('invalid data')
    } catch {
      result = failure('invalid command result')
      output = JSON.stringify(envelope(command, result))
    }
    if (json) {
      stdout(`${output}\n`)
    } else if (result.exitCode !== 0) {
      if (result.data !== null) stdout(`${JSON.stringify(result.data, null, 2)}\n`)
      stderr(`sdlc: ${result.errors.join('; ')}\n`)
    } else {
      stdout(text ?? `${JSON.stringify(result.data, null, 2)}\n`)
    }
    return result.exitCode
  }

  const requestedHelp = globalArgs.includes('--help') || globalArgs.includes('-h')
  if (requestedHelp) {
    const allowed = command === 'sdlc' ? ['--help', '-h'] : [command, '--help', '-h']
    if (args.some(arg => !allowed.includes(arg))) return finish(failure('invalid help arguments', 2))
    if (command !== 'sdlc' && !commands.some(entry => entry.name === command)) {
      return finish(failure('unknown command', 2))
    }
    return finish(success({ help }), help)
  }
  if (globalArgs.includes('--version') || globalArgs.includes('-v')) {
    if (args.length !== 1) return finish(failure('invalid version arguments', 2))
    try {
      const { readFile } = await import('node:fs/promises')
      const pkg: unknown = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
      const version = dig(pkg, 'version')
      return finish(success({ version }), `${String(version)}\n`)
    } catch {
      return finish(failure('cannot read installed version'))
    }
  }
  if (args.length === 0) return finish(failure('command required; use --help', 2))
  const definition = commands.find(entry => entry.name === command)
  if (!definition) return finish(failure('unknown command; use --help', 2))
  if (definition.slice !== 'S0' && definition.slice !== 'TS') return finish(failure(`not yet (${definition.slice})`, 2))

  try {
    const module = await (options.loadCommand ?? loadCommand)(command)
    if (typeof module.run !== 'function') {
      return finish(failure('command unavailable in this checkout (pending S0 handler)', 2))
    }
    let handlerOutput = ''
    const result = await module.run(args.slice(1), {
      json,
      cwd: options.cwd ?? process.cwd(),
      env: options.env ?? process.env,
      stdout: (text: string) => {
        if (json) throw new Error('JSON stdout belongs to router')
        handlerOutput += text
      },
      stderr,
    })
    return finish(isCommandResult(result) ? result : failure('invalid command result'), handlerOutput || undefined)
  } catch {
    return finish(failure('command failed'))
  }
}
