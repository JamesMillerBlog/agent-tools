import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { root } from './helpers/files.ts'

const prettier = `${root}/node_modules/prettier/bin/prettier.cjs`

describe('REQ-TOOLS-09 prettier preset', () => {
  it('has exactly the agreed keys and values', () => {
    const preset: unknown = JSON.parse(readFileSync(`${root}/presets/prettier.json`, 'utf8'))
    expect(preset).toEqual({
      semi: false,
      singleQuote: true,
      printWidth: 120,
      trailingComma: 'all',
      arrowParens: 'avoid',
    })
  })

  it('is a runtime dependency pinned exactly', () => {
    const pkg = JSON.parse(readFileSync(`${root}/package.json`, 'utf8')) as { dependencies: Record<string, string> }
    expect(pkg.dependencies['prettier']).toMatch(/^\d+\.\d+\.\d+$/)
  })

  it('formats every repo TypeScript and JSON file the preset covers', () => {
    const result = spawnSync(
      process.execPath,
      [
        prettier,
        '--config',
        'presets/prettier.json',
        '--check',
        'src/**/*.ts',
        'test/**/*.ts',
        '!test/fixtures/**',
        'presets/*.json',
        'tsconfig.json',
        'package.json',
        'vitest.config.ts',
      ],
      { cwd: root, encoding: 'utf8' },
    )
    expect(result.stdout + result.stderr).toContain('All matched files use Prettier code style!')
    expect(result.status).toBe(0)
  })
})
