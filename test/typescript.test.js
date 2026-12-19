// @ts-check
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = fileURLToPath(new URL('../', import.meta.url))
const tsc = `${root}/node_modules/typescript/bin/tsc`

/** @param {string[]} args @param {string} [cwd] */
function runTsc(args, cwd = root) {
  return spawnSync(process.execPath, [tsc, ...args], { cwd, encoding: 'utf8' })
}

describe('REQ-TOOLS-07 strict TypeScript, no build', () => {
  it('resolves strict, erasable-only, no-emit config', () => {
    const result = runTsc(['--showConfig', '-p', 'tsconfig.json'])
    expect(result.status, result.stderr || result.stdout).toBe(0)
    const options = JSON.parse(result.stdout).compilerOptions
    expect(options.strict).toBe(true)
    expect(options.erasableSyntaxOnly).toBe(true)
    expect(options.noEmit).toBe(true)
    expect(options.allowJs).toBeUndefined()
  })

  it('keeps the preset to the ten strictness flags only', () => {
    const preset = JSON.parse(readFileSync(`${root}/presets/tsconfig.json`, 'utf8'))
    expect(Object.keys(preset)).toEqual(['compilerOptions'])
    expect(Object.keys(preset.compilerOptions).sort()).toEqual(
      [
        'erasableSyntaxOnly',
        'exactOptionalPropertyTypes',
        'forceConsistentCasingInFileNames',
        'noFallthroughCasesInSwitch',
        'noImplicitOverride',
        'noImplicitReturns',
        'noUncheckedIndexedAccess',
        'strict',
        'useUnknownInCatchVariables',
        'verbatimModuleSyntax',
      ].sort(),
    )
    for (const value of Object.values(preset.compilerOptions)) expect(value).toBe(true)
  })

  it('rejects non-erasable syntax with TS1294', () => {
    const dir = mkdtempSync(`${tmpdir()}/ts-enum-`)
    try {
      writeFileSync(`${dir}/enum.ts`, 'enum E { A }\nexport { E }\n')
      const result = runTsc(['--noEmit', '--erasableSyntaxOnly', 'enum.ts'], dir)
      expect(result.status).not.toBe(0)
      expect(result.stdout).toContain('TS1294')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('runs a .ts module directly under Node with a clean stderr', () => {
    const result = spawnSync(
      process.execPath,
      ['-e', "import('./src/lib/json.ts').then(m => console.log(typeof m.success))"],
      { cwd: root, encoding: 'utf8' },
    )
    expect(result.stderr).toBe('')
    expect(result.stdout.trim()).toBe('function')
  })

  it('has no build step and no dist entry points', () => {
    const pkg = JSON.parse(readFileSync(`${root}/package.json`, 'utf8'))
    expect(pkg.scripts.build).toBeUndefined()
    expect(pkg.main).toBeUndefined()
    expect(JSON.stringify(pkg.exports ?? null)).not.toContain('dist')
    expect(pkg.scripts.typecheck).toBe('tsc --noEmit')
  })
})
