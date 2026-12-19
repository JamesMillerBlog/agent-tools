import { loadConfig } from './config.ts'
import { runCoverage } from './coverage.ts'
import { runPresetsDrift } from './drift.ts'
import { runEslint } from './run-eslint.ts'
import { runPrettier } from './run-prettier.ts'
import { runTsc, runTsconfigLoosened } from './tsconfig.ts'
import { CHECK_NAMES } from './types.ts'
import type { CheckName, CheckResult, Output } from './types.ts'

export type CheckRun = { optedIn: boolean; checks: CheckResult[] }

const NOT_YET = 'not yet'
const STRUCTURE: CheckName[] = ['dependency-cruiser', 'ls-lint', 'knip']

/** Run the requested code-standards checks in canonical order. Tool output goes to `output.stderr`. */
export async function runChecks(cwd: string, only: readonly CheckName[], output: Output): Promise<CheckRun> {
  const loaded = await loadConfig(cwd)
  if (!loaded.optedIn) return { optedIn: false, checks: [{ name: 'opt-in', status: 'skip', message: 'not opted in' }] }
  const wanted = (name: CheckName) => only.length === 0 || only.includes(name)
  const configFailed = loaded.errors.length > 0
  const checks: CheckResult[] = []
  for (const name of CHECK_NAMES) {
    if (!wanted(name)) continue
    if (name === 'presets-drift') checks.push(await runPresetsDrift(cwd))
    else if (name === 'tsconfig-loosened') checks.push(await runTsconfigLoosened(cwd))
    else if (name === 'check-config') {
      checks.push(
        configFailed
          ? { name, status: 'fail', message: loaded.errors.join('; ') }
          : { name, status: 'pass', message: '.sdlc/check.json is valid and only tightens the presets' },
      )
    } else if (configFailed) checks.push({ name, status: 'skip', message: 'check-config failed' })
    else if (name === 'tsc') checks.push(runTsc(cwd, output))
    else if (name === 'eslint') checks.push(await runEslint(cwd, loaded.config, output))
    else if (name === 'prettier') checks.push(await runPrettier(cwd, loaded.config, output))
    else if (name === 'coverage') checks.push(await runCoverage(cwd, loaded.config))
    else if (STRUCTURE.includes(name))
      checks.push({ name, status: 'skip', message: `${NOT_YET} (structure checks arrive in the next step)` })
  }
  return { optedIn: true, checks }
}
