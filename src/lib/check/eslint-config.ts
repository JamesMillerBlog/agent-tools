import eslintComments from '@eslint-community/eslint-plugin-eslint-comments'
import type { Linter } from 'eslint'
import tseslint from 'typescript-eslint'
import { dig, entriesOf } from '../json.ts'
import { readPresetJson } from './presets.ts'

const IGNORES = ['**/node_modules/**', '**/coverage/**', '**/dist/**', '**/build/**', '**/.next/**', 'test/fixtures/**']

async function presetRules(): Promise<Linter.RulesRecord> {
  const rules = dig(await readPresetJson('eslint.json'), 'rules')
  const record: Linter.RulesRecord = {}
  for (const [name, setting] of entriesOf(rules)) {
    if (setting === 'error' || setting === 'warn' || setting === 'off') record[name] = setting
  }
  return record
}

/** Every rule name the presets configure. A repo may not name any of these. */
export async function presetRuleNames(): Promise<Set<string>> {
  const names = new Set(Object.keys(await presetRules()))
  for (const entry of tseslint.configs.strictTypeChecked) {
    for (const name of Object.keys(entry.rules ?? {})) names.add(name)
  }
  return names
}

/** strictTypeChecked, then the preset rules, then the repo's extra rules, all bound to the repo's tsconfig. */
export async function buildEslintConfig(cwd: string, repoRules: Linter.RulesRecord): Promise<Linter.Config[]> {
  return [
    { ignores: IGNORES },
    ...tseslint.configs.strictTypeChecked,
    {
      files: ['**/*.ts', '**/*.mts', '**/*.cts'],
      languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: cwd } },
      plugins: { '@eslint-community/eslint-comments': eslintComments },
      rules: { ...(await presetRules()), ...repoRules },
    },
  ]
}
