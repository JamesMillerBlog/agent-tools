import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { runCli } from '../src/cli.ts'
import { copyFixture } from './helpers/check-repo.ts'
import { required } from './helpers/required.ts'

type Check = { name: string; status: 'pass' | 'fail' | 'skip'; message: string }

const directories: string[] = []
afterEach(async () => {
  await Promise.all(directories.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

async function repo(name: string, options?: { presets?: boolean }): Promise<string> {
  const directory = await copyFixture(name, options)
  directories.push(directory)
  return directory
}

async function check(cwd: string, args: string[] = []) {
  let stdout = ''
  let stderr = ''
  const exitCode = await runCli(['check', ...args, '--json'], {
    cwd,
    env: { PATH: process.env['PATH'], HOME: cwd },
    stdout: text => {
      stdout += text
    },
    stderr: text => {
      stderr += text
    },
  })
  const json = JSON.parse(stdout) as {
    ok: boolean
    command: string
    data: { optedIn: boolean; checks: Check[] }
    errors: string[]
  }
  const find = (name: string): Check => required(json.data.checks.find(item => item.name === name))
  return { exitCode, stdout, stderr, json, find }
}

async function writeCheckConfig(cwd: string, config: unknown): Promise<void> {
  await mkdir(join(cwd, '.sdlc'), { recursive: true })
  await writeFile(join(cwd, '.sdlc/check.json'), `${JSON.stringify(config)}\n`)
}

const summaryConfig = { summary: 'reports/coverage-summary.json' }
const slow = { timeout: 120_000 }

describe('REQ-TOOLS-09 sdlc check', () => {
  it('skips with one opt-in row when .sdlc/check.json is absent', async () => {
    const result = await check(await repo('not-opted-in', { presets: false }))
    expect(result.exitCode).toBe(0)
    expect(result.json.data.optedIn).toBe(false)
    expect(result.json.data.checks).toEqual([{ name: 'opt-in', status: 'skip', message: 'not opted in' }])
  })

  it('passes a clean fixture on every implemented check', slow, async () => {
    const result = await check(await repo('clean'))
    expect(result.exitCode, result.stderr).toBe(0)
    expect(result.json.data.optedIn).toBe(true)
    const statuses = Object.fromEntries(result.json.data.checks.map(item => [item.name, item.status]))
    expect(statuses).toEqual({
      'presets-drift': 'pass',
      'tsconfig-loosened': 'pass',
      'check-config': 'pass',
      tsc: 'pass',
      eslint: 'pass',
      prettier: 'pass',
      'dependency-cruiser': 'skip',
      'ls-lint': 'skip',
      knip: 'skip',
      coverage: 'pass',
    })
    expect(result.find('knip').message).toContain('not yet')
  })

  it('fails tsc on a type error', slow, async () => {
    const result = await check(await repo('type-error'), ['--only', 'tsc'])
    expect(result.exitCode).toBe(1)
    expect(result.find('tsc').status).toBe('fail')
  })

  it('fails eslint on an explicit any and names the rule', slow, async () => {
    const result = await check(await repo('lint-any'), ['--only', 'eslint'])
    expect(result.exitCode).toBe(1)
    expect(result.find('eslint').status).toBe('fail')
    expect(result.find('eslint').message).toContain('@typescript-eslint/no-explicit-any')
  })

  it('fails prettier on unformatted code', slow, async () => {
    const result = await check(await repo('unformatted'), ['--only', 'prettier'])
    expect(result.exitCode).toBe(1)
    expect(result.find('prettier').status).toBe('fail')
  })

  it('fails coverage below the floor', async () => {
    const result = await check(await repo('low-coverage'), ['--only', 'coverage'])
    expect(result.exitCode).toBe(1)
    expect(result.find('coverage')).toEqual({ name: 'coverage', status: 'fail', message: 'lines 50 < 80' })
  })

  it('fails coverage when the summary has not been produced', async () => {
    const cwd = await repo('clean')
    await rm(join(cwd, 'reports'), { recursive: true })
    expect((await check(cwd, ['--only', 'coverage'])).find('coverage').message).toBe('run tests with coverage first')
  })

  it('fails presets-drift when an installed preset differs, and skips it in agent-tools itself', async () => {
    const cwd = await repo('clean')
    await writeFile(join(cwd, '.sdlc/presets/eslint.json'), '{"rules":{}}\n')
    const drift = (await check(cwd, ['--only', 'presets-drift'])).find('presets-drift')
    expect(drift.status).toBe('fail')
    expect(drift.message).toContain('eslint.json')
    await writeFile(join(cwd, 'package.json'), '{"name":"@jamesmillerblog/agent-tools","private":true}\n')
    expect((await check(cwd, ['--only', 'presets-drift'])).find('presets-drift').status).toBe('skip')
  })

  it('fails presets-drift when a preset is missing', async () => {
    const cwd = await repo('clean')
    await rm(join(cwd, '.sdlc/presets/coverage.json'))
    expect((await check(cwd, ['--only', 'presets-drift'])).find('presets-drift').message).toContain('coverage.json')
  })

  it('refuses --stage with exit 2', async () => {
    const result = await check(await repo('clean'), ['--stage', 'plan'])
    expect(result.exitCode).toBe(2)
    expect(result.json.errors).toEqual(['--stage not yet (S2)'])
  })

  it('refuses unknown --only names with exit 2', async () => {
    const result = await check(await repo('clean'), ['--only', 'nope'])
    expect(result.exitCode).toBe(2)
  })

  it('reports only the requested checks, in canonical order', slow, async () => {
    const result = await check(await repo('clean'), ['--only', 'eslint,tsc'])
    expect(result.exitCode).toBe(0)
    expect(result.json.data.checks.map(item => item.name)).toEqual(['tsc', 'eslint'])
  })

  it('keeps stdout to one envelope and sends tool output to stderr', slow, async () => {
    const result = await check(await repo('lint-any'), ['--only', 'eslint'])
    expect(result.stdout.trim().split('\n')).toHaveLength(1)
    expect(Object.keys(result.json)).toEqual(['ok', 'command', 'data', 'errors'])
    expect(result.stderr).toContain('no-explicit-any')
  })

  it('accepts a repo-owned tsconfig environment on top of the strict preset', async () => {
    const cwd = await repo('clean')
    await writeFile(
      join(cwd, 'tsconfig.json'),
      JSON.stringify({
        extends: './.sdlc/presets/tsconfig.json',
        compilerOptions: { lib: ['dom', 'es2023'], module: 'esnext', moduleResolution: 'bundler', jsx: 'preserve' },
        include: ['src/**/*.ts'],
      }),
    )
    expect((await check(cwd, ['--only', 'tsconfig-loosened'])).find('tsconfig-loosened').status).toBe('pass')
  })
})

describe('REQ-TOOLS-10 tighten-only presets', () => {
  const loosening: [string, unknown][] = [
    ['coverage below the preset', { version: 1, coverage: { ...summaryConfig, lines: 70 } }],
    [
      'a preset eslint rule turned off',
      { version: 1, eslint: { rules: { '@typescript-eslint/no-explicit-any': 'off' } } },
    ],
    [
      'a preset eslint rule at warn',
      { version: 1, eslint: { rules: { '@typescript-eslint/no-explicit-any': 'warn' } } },
    ],
    [
      'an eslint-comments preset rule',
      { version: 1, eslint: { rules: { '@eslint-community/eslint-comments/require-description': 'off' } } },
    ],
    ['an unknown key (prettier)', { version: 1, prettier: { semi: true } }],
    ['knip.ignore', { version: 1, knip: { ignore: ['src/**'] } }],
    ['a wrong version', { version: 2 }],
  ]

  it.each(loosening)('rejects %s with a check-config failure', async (_name, config) => {
    const cwd = await repo('clean')
    await writeCheckConfig(cwd, config)
    const result = await check(cwd, ['--only', 'check-config'])
    expect(result.exitCode).toBe(1)
    expect(result.find('check-config').status).toBe('fail')
  })

  it('skips the tools when check-config fails', async () => {
    const cwd = await repo('clean')
    await writeCheckConfig(cwd, { version: 1, prettier: {} })
    const result = await check(cwd)
    expect(result.find('check-config').status).toBe('fail')
    expect(result.find('tsc')).toMatchObject({ status: 'skip', message: 'check-config failed' })
  })

  it.each([
    ['strict false', { strict: false }],
    ['noUncheckedIndexedAccess false', { noUncheckedIndexedAccess: false }],
    ['erasableSyntaxOnly false', { erasableSyntaxOnly: false }],
  ])('fails tsconfig-loosened when the repo sets %s', async (_name, options) => {
    const cwd = await repo('clean')
    await writeFile(
      join(cwd, 'tsconfig.json'),
      JSON.stringify({ extends: './.sdlc/presets/tsconfig.json', compilerOptions: options, include: ['src/**/*.ts'] }),
    )
    const result = await check(cwd, ['--only', 'tsconfig-loosened'])
    expect(result.exitCode).toBe(1)
    expect(result.find('tsconfig-loosened').status).toBe('fail')
    expect(result.find('tsconfig-loosened').message).toContain(Object.keys(options)[0] ?? '')
  })

  it('fails tsconfig-loosened when the tsconfig does not extend the preset at all', async () => {
    const cwd = await repo('clean')
    await writeFile(
      join(cwd, 'tsconfig.json'),
      JSON.stringify({ compilerOptions: { strict: true }, include: ['src/**/*.ts'] }),
    )
    expect((await check(cwd, ['--only', 'tsconfig-loosened'])).find('tsconfig-loosened').status).toBe('fail')
  })

  it('accepts tightening: a higher coverage floor and an extra rule', slow, async () => {
    const cwd = await repo('clean')
    await writeCheckConfig(cwd, {
      version: 1,
      coverage: { ...summaryConfig, lines: 95 },
      eslint: { rules: { eqeqeq: 'error' } },
    })
    await writeFile(
      join(cwd, 'reports/coverage-summary.json'),
      JSON.stringify({
        total: { lines: { pct: 96 }, statements: { pct: 96 }, functions: { pct: 96 }, branches: { pct: 96 } },
      }),
    )
    const result = await check(cwd, ['--only', 'check-config,eslint,coverage'])
    expect(result.exitCode, result.stderr).toBe(0)
  })

  it('enforces an added eslint rule', slow, async () => {
    const cwd = await repo('clean')
    await writeCheckConfig(cwd, { version: 1, ...{ coverage: summaryConfig }, eslint: { rules: { eqeqeq: 'error' } } })
    await writeFile(
      join(cwd, 'src/index.ts'),
      'export function same(a: number, b: number): boolean {\n  return a == b\n}\n',
    )
    const result = await check(cwd, ['--only', 'eslint'])
    expect(result.exitCode).toBe(1)
    expect(result.find('eslint').message).toContain('eqeqeq')
  })

  it('keeps the preset and the schema files in the shipped set', async () => {
    const schema = JSON.parse(await readFile(join(import.meta.dirname, '../presets/check.schema.json'), 'utf8')) as {
      required: string[]
    }
    expect(schema.required).toEqual(['version'])
  })
})
