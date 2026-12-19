import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { dig } from '../json.ts'
import { readPresetJson } from './presets.ts'
import type { CheckConfig, CheckResult } from './types.ts'

const KEYS = ['statements', 'branches', 'functions', 'lines'] as const

/** Compare an istanbul json-summary against max(preset floor, repo floor) for each metric. */
export async function runCoverage(cwd: string, config: CheckConfig): Promise<CheckResult> {
  const name = 'coverage'
  let summary: unknown
  try {
    summary = JSON.parse(await readFile(join(cwd, config.coverage.summary), 'utf8'))
  } catch {
    return { name, status: 'fail', message: 'run tests with coverage first' }
  }
  const floors = await readPresetJson('coverage.json')
  const failures: string[] = []
  for (const key of KEYS) {
    const pct = dig(summary, 'total', key, 'pct')
    const presetFloor = dig(floors, key)
    const floor = Math.max(typeof presetFloor === 'number' ? presetFloor : 0, config.coverage[key] ?? 0)
    if (typeof pct !== 'number') failures.push(`${key} missing from the coverage summary`)
    else if (pct < floor) failures.push(`${key} ${String(pct)} < ${String(floor)}`)
  }
  if (failures.length > 0) return { name, status: 'fail', message: failures.join('; ') }
  return { name, status: 'pass', message: 'coverage meets the floors' }
}
