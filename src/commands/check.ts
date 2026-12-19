import type { CommandContext } from '../cli.ts'
import { failure, success } from '../lib/json.ts'
import type { CommandResult } from '../lib/json.ts'
import { runChecks } from '../lib/check/index.ts'
import { CHECK_NAMES } from '../lib/check/types.ts'
import type { CheckName } from '../lib/check/types.ts'

const USAGE = `usage: sdlc check [--only ${CHECK_NAMES.join(',')}] [--json]`

function isCheckName(value: string): value is CheckName {
  return CHECK_NAMES.some(name => name === value)
}

/** Parse the arguments; returns names to run or an error result. */
function parse(args: string[]): CheckName[] | CommandResult {
  const only: CheckName[] = []
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]
    if (arg === '--stage') return failure('--stage not yet (S2)', 2)
    if (arg !== '--only') return failure(USAGE, 2)
    const value = args[++index]
    if (!value) return failure(USAGE, 2)
    for (const name of value.split(',')) {
      if (!isCheckName(name)) return failure(`unknown check "${name}"; ${USAGE}`, 2)
      only.push(name)
    }
  }
  return only
}

/** Code standards: tsc, ESLint, Prettier and coverage (structure checks follow). Opt-in per repository. */
export async function run(args: string[], context: CommandContext): Promise<CommandResult> {
  const parsed = parse(args)
  if (!Array.isArray(parsed)) return parsed
  const data = await runChecks(context.cwd, parsed, { stderr: context.stderr })
  const failed = data.checks.filter(check => check.status === 'fail')
  if (!context.json) {
    context.stdout(
      data.checks.map(check => `${check.name.padEnd(20)} ${check.status.padEnd(5)} ${check.message}`).join('\n') + '\n',
    )
  }
  return failed.length > 0
    ? failure(
        failed.map(check => `${check.name}: ${check.message}`),
        1,
        data,
      )
    : success(data)
}
