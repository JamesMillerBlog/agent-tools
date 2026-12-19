import { readFile } from 'node:fs/promises'
import type { Linter } from 'eslint'
import { join } from 'node:path'
import { asArray, dig, entriesOf } from '../json.ts'
import { readPresetJson } from './presets.ts'
import { validateSchema } from './schema.ts'
import { tightenErrors } from './tighten.ts'
import type { CheckConfig } from './types.ts'

export type LoadedConfig = { optedIn: false } | { optedIn: true; config: CheckConfig; errors: string[] }

function strings(value: unknown): string[] {
  return asArray(value).filter((item): item is string => typeof item === 'string')
}

function isSeverity(value: unknown): value is Linter.RuleSeverity {
  return value === 'off' || value === 'warn' || value === 'error' || value === 0 || value === 1 || value === 2
}

/** Keep only well-formed rule settings; tightening rejects anything above error severity separately. */
function ruleEntries(value: unknown): Linter.RulesRecord {
  const rules: Linter.RulesRecord = {}
  for (const [name, setting] of entriesOf(value)) {
    if (isSeverity(setting)) rules[name] = setting
    else rules[name] = ruleWithOptions(setting)
  }
  return rules
}

function ruleWithOptions(setting: unknown): Linter.RuleEntry {
  const [severity, ...options] = asArray(setting)
  return isSeverity(severity) ? [severity, ...options] : 'off'
}

function percentage(value: unknown): number | undefined {
  return typeof value === 'number' ? value : undefined
}

/** Build the typed config from a document the schema has already accepted. Missing keys take defaults. */
function normalize(raw: unknown): CheckConfig {
  const coverage = dig(raw, 'coverage')
  const rules = dig(raw, 'eslint', 'rules')
  const summary = dig(coverage, 'summary')
  const config: CheckConfig = {
    version: 1,
    include: strings(dig(raw, 'include')),
    coverage: { summary: typeof summary === 'string' ? summary : 'coverage/coverage-summary.json' },
    eslintRules: ruleEntries(rules),
    dependencyCruiserForbidden: asArray(dig(raw, 'dependencyCruiser', 'forbidden')),
    lsLint: dig(raw, 'lsLint'),
    knip: { entry: strings(dig(raw, 'knip', 'entry')), project: strings(dig(raw, 'knip', 'project')) },
  }
  if (config.include.length === 0) config.include = ['.']
  for (const key of ['statements', 'branches', 'functions', 'lines'] as const) {
    const value = percentage(dig(coverage, key))
    if (value !== undefined) config.coverage[key] = value
  }
  return config
}

/** Read `.sdlc/check.json`. Absent means the repo has not opted in; invalid or loosening configs carry errors. */
export async function loadConfig(cwd: string): Promise<LoadedConfig> {
  let text: string
  try {
    text = await readFile(join(cwd, '.sdlc/check.json'), 'utf8')
  } catch (error) {
    if (dig(error, 'code') === 'ENOENT') return { optedIn: false }
    return { optedIn: true, config: normalize({ version: 1 }), errors: ['.sdlc/check.json is unreadable'] }
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return { optedIn: true, config: normalize({ version: 1 }), errors: ['.sdlc/check.json is not valid JSON'] }
  }
  const schemaErrors = validateSchema(await readPresetJson('check.schema.json'), raw)
  if (schemaErrors.length > 0) return { optedIn: true, config: normalize({ version: 1 }), errors: schemaErrors }
  const config = normalize(raw)
  return { optedIn: true, config, errors: await tightenErrors(config) }
}
