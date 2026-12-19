import { dig } from '../json.ts'
import { presetRuleNames } from './eslint-config.ts'
import { readPresetJson } from './presets.ts'
import type { CheckConfig } from './types.ts'

const COVERAGE_KEYS = ['statements', 'branches', 'functions', 'lines'] as const

function isErrorSeverity(value: unknown): boolean {
  return value === 'error' || value === 2 || (Array.isArray(value) && (value[0] === 'error' || value[0] === 2))
}

/**
 * A repo may only tighten the presets: coverage floors at or above the preset, and extra ESLint rules
 * at error severity whose names the preset does not already configure.
 */
export async function tightenErrors(config: CheckConfig): Promise<string[]> {
  const errors: string[] = []
  const floor = await readPresetJson('coverage.json')
  for (const key of COVERAGE_KEYS) {
    const value = config.coverage[key]
    const minimum = dig(floor, key)
    if (value !== undefined && typeof minimum === 'number' && value < minimum) {
      errors.push(`coverage.${key} ${String(value)} is below the preset ${String(minimum)}`)
    }
  }
  const preset = await presetRuleNames()
  for (const [name, setting] of Object.entries(config.eslintRules)) {
    if (preset.has(name)) errors.push(`eslint.rules.${name} is set by the preset and cannot be changed`)
    else if (!isErrorSeverity(setting)) errors.push(`eslint.rules.${name} must be error severity`)
  }
  return errors
}
