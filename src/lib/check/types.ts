import type { Linter } from 'eslint'

export const CHECK_NAMES = [
  'presets-drift',
  'tsconfig-loosened',
  'check-config',
  'tsc',
  'eslint',
  'prettier',
  'dependency-cruiser',
  'ls-lint',
  'knip',
  'coverage',
] as const

export type CheckName = (typeof CHECK_NAMES)[number]
export type CheckResult = { name: string; status: 'pass' | 'fail' | 'skip'; message: string }

/** Where tool output goes. It is always stderr: stdout belongs to the router's JSON contract. */
export type Output = { stderr: (text: string) => void }

export type CheckConfig = {
  version: 1
  include: string[]
  coverage: { statements?: number; branches?: number; functions?: number; lines?: number; summary: string }
  eslintRules: Linter.RulesRecord
  dependencyCruiserForbidden: unknown[]
  lsLint: unknown
  knip: { entry: string[]; project: string[] }
}
