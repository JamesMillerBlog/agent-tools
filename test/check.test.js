// @ts-check
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  TOOL_NAMES,
  compareBaseline,
  isDocsOnlyDiff,
  parseDepcruiseOutput,
  parseEslintOutput,
  parseKnipOutput,
  parsePrettierOutput,
  parseTscOutput,
  run,
  runCheck,
  updateBaselineData,
} from '../src/commands/check.js'

const repoRoot = fileURLToPath(new URL('../', import.meta.url))

/** @param {Record<string, Record<string, number>>} [overrides] */
function makeBaseline(overrides = {}) {
  return {
    version: 1,
    checks: {
      tsc: {},
      eslint: {},
      prettier: {},
      'dependency-cruiser': {},
      knip: {},
      ...overrides,
    },
  }
}

describe('sdlc check output parsers', () => {
  it('parses tsc diagnostics per normalized relative file', () => {
    const stdout = [
      'src/a.js(10,5): error TS2322: Type string is not assignable to type number.',
      'src/a.js(12,3): error TS2345: Argument of type null is not assignable.',
      './src/b.js(1,1): error TS7006: Parameter x implicitly has an any type.',
      'Found 3 errors in 2 files.',
    ].join('\n')
    expect(parseTscOutput(stdout, '/repo')).toEqual({
      'src/a.js': 2,
      'src/b.js': 1,
    })
  })

  it('parses eslint JSON output per normalized relative file', () => {
    const stdout = JSON.stringify([
      {
        filePath: '/repo/src/a.js',
        errorCount: 2,
        warningCount: 1,
        messages: [{}, {}, {}],
      },
      {
        filePath: '/repo/src/clean.js',
        errorCount: 0,
        warningCount: 0,
        messages: [],
      },
      {
        filePath: '/repo/src/b.js',
        errorCount: 0,
        warningCount: 1,
        messages: [{}],
      },
    ])
    expect(parseEslintOutput(stdout, '/repo')).toEqual({
      'src/a.js': 3,
      'src/b.js': 1,
    })
  })

  it('parses prettier --list-different output', () => {
    const stdout = 'src/a.js\n./src/b.js\n\n'
    expect(parsePrettierOutput(stdout, '/repo')).toEqual({
      'src/a.js': 1,
      'src/b.js': 1,
    })
  })

  it('parses dependency-cruiser JSON output', () => {
    const stdout = JSON.stringify({
      summary: {
        violations: [
          { from: 'src/lib/a.js', to: 'src/commands/b.js', rule: { name: 'no-lib-to-commands' } },
          { from: 'src/lib/a.js', to: 'src/commands/c.js', rule: { name: 'no-lib-to-commands' } },
          { from: './src/x.js', to: 'src/y.js', rule: { name: 'no-circular' } },
        ],
      },
    })
    expect(parseDepcruiseOutput(stdout, '/repo')).toEqual({
      'src/lib/a.js': 2,
      'src/x.js': 1,
    })
  })

  it('parses knip JSON output for unused files and issues', () => {
    const stdout = JSON.stringify({
      files: ['src/unused.js'],
      issues: [
        {
          file: 'src/a.js',
          dependencies: [{ name: 'foo' }],
          devDependencies: [],
          exports: [{ name: 'bar' }, { name: 'baz' }],
          types: [],
          duplicates: [],
        },
        {
          file: 'src/clean.js',
          dependencies: [],
          exports: [],
        },
      ],
    })
    expect(parseKnipOutput(stdout, '/repo')).toEqual({
      'src/a.js': 3,
      'src/unused.js': 1,
    })
  })
})

describe('sdlc check ratchet comparison', () => {
  it('passes when counts match the baseline exactly', () => {
    const baseline = makeBaseline({
      tsc: { 'src/a.js': 2 },
      prettier: { 'src/b.js': 1 },
    })
    const actual = {
      tsc: { 'src/a.js': 2 },
      eslint: {},
      prettier: { 'src/b.js': 1 },
      'dependency-cruiser': {},
      knip: {},
    }
    const result = compareBaseline(baseline, actual)
    expect(result.ok).toBe(true)
    expect(result.regressions).toEqual([])
    expect(result.improvements).toEqual([])
  })

  it('fails when any file has more violations than baseline', () => {
    const baseline = makeBaseline({ tsc: { 'src/a.js': 1 } })
    const actual = {
      tsc: { 'src/a.js': 2 },
      eslint: {},
      prettier: {},
      'dependency-cruiser': {},
      knip: {},
    }
    const result = compareBaseline(baseline, actual)
    expect(result.ok).toBe(false)
    expect(result.regressions).toEqual([
      { check: 'tsc', file: 'src/a.js', kind: 'increased', baseline: 1, actual: 2 },
    ])
  })

  it('fails when a new file has any violation', () => {
    const baseline = makeBaseline()
    const actual = {
      tsc: {},
      eslint: { 'src/new.js': 1 },
      prettier: {},
      'dependency-cruiser': {},
      knip: {},
    }
    const result = compareBaseline(baseline, actual)
    expect(result.ok).toBe(false)
    expect(result.regressions).toEqual([
      { check: 'eslint', file: 'src/new.js', kind: 'new-file', baseline: 0, actual: 1 },
    ])
  })

  it('passes with improvements when counts shrink or clear', () => {
    const baseline = makeBaseline({
      tsc: { 'src/a.js': 3, 'src/b.js': 1 },
    })
    const actual = {
      tsc: { 'src/a.js': 1 },
      eslint: {},
      prettier: {},
      'dependency-cruiser': {},
      knip: {},
    }
    const result = compareBaseline(baseline, actual)
    expect(result.ok).toBe(true)
    expect(result.regressions).toEqual([])
    expect(result.improvements).toEqual([
      { check: 'tsc', file: 'src/a.js', kind: 'decreased', baseline: 3, actual: 1 },
      { check: 'tsc', file: 'src/b.js', kind: 'cleared', baseline: 1, actual: 0 },
    ])
  })

  it('updateBaselineData lowers counts and removes cleared files', () => {
    const baseline = makeBaseline({
      tsc: { 'src/b.js': 3, 'src/a.js': 1 },
    })
    const actual = {
      tsc: { 'src/b.js': 1 },
      eslint: {},
      prettier: {},
      'dependency-cruiser': {},
      knip: {},
    }
    const updated = updateBaselineData(baseline, actual)
    expect(updated.ok).toBe(true)
    expect(updated.baseline.checks.tsc).toEqual({ 'src/b.js': 1 })
  })

  it('updateBaselineData refuses to raise any count or add a new file', () => {
    const baseline = makeBaseline({ tsc: { 'src/a.js': 1 } })
    const raised = {
      tsc: { 'src/a.js': 2 },
      eslint: {},
      prettier: {},
      'dependency-cruiser': {},
      knip: {},
    }
    expect(updateBaselineData(baseline, raised).ok).toBe(false)

    const added = {
      tsc: { 'src/a.js': 1 },
      eslint: { 'src/new.js': 1 },
      prettier: {},
      'dependency-cruiser': {},
      knip: {},
    }
    expect(updateBaselineData(baseline, added).ok).toBe(false)
  })
})

describe('sdlc check docs-only detection', () => {
  it('treats markdown and docs-only diffs as docs-only', () => {
    expect(isDocsOnlyDiff(['docs/code-standards.md', 'README.md'])).toBe(true)
    expect(isDocsOnlyDiff(['docs/notes.txt'])).toBe(true)
  })

  it('does not skip when JS, TS, config, or baseline files change', () => {
    expect(isDocsOnlyDiff(['docs/code-standards.md', 'src/cli.js'])).toBe(false)
    expect(isDocsOnlyDiff(['tsconfig.json'])).toBe(false)
    expect(isDocsOnlyDiff(['checks/baseline.json'])).toBe(false)
    expect(isDocsOnlyDiff(['package.json'])).toBe(false)
    expect(isDocsOnlyDiff(['.prettierrc'])).toBe(false)
    expect(isDocsOnlyDiff([])).toBe(false)
  })
})

describe('sdlc check handler with injected runners', () => {
  let tmp
  beforeAll(async () => {
    tmp = await mkdtemp(join(tmpdir(), 'sdlc-check-unit-'))
    await mkdir(join(tmp, 'checks'), { recursive: true })
  })
  afterAll(async () => {
    await rm(tmp, { recursive: true, force: true })
  })

  it('exits 0 with improvement note when counts shrink', async () => {
    const baselinePath = join(tmp, 'checks/baseline.json')
    await writeFile(baselinePath, JSON.stringify(makeBaseline({ tsc: { 'src/a.js': 3 } }), null, 2))
    let out = ''
    const result = await run([], {
      json: false,
      cwd: tmp,
      env: {},
      stdout: (t) => { out += t },
      stderr: () => {},
    }, {
      runTool: async (tool) => {
        if (tool === 'tsc') return { stdout: 'src/a.js(1,1): error TS1234: oops', stderr: '', exitCode: 1 }
        return { stdout: tool === 'eslint' ? '[]' : tool === 'dependency-cruiser' ? '{"summary":{"violations":[]}}' : tool === 'knip' ? '{"files":[],"issues":[]}' : '', stderr: '', exitCode: 0 }
      },
    })
    expect(result.exitCode).toBe(0)
    expect(out).toContain('--update-baseline')
  })

  it('exits 1 and refuses --update-baseline when counts increase', async () => {
    const baselinePath = join(tmp, 'checks/baseline.json')
    const initial = JSON.stringify(makeBaseline({ tsc: { 'src/a.js': 1 } }), null, 2)
    await writeFile(baselinePath, initial)
    const result = await run(['--update-baseline'], {
      json: true,
      cwd: tmp,
      env: {},
      stdout: () => {},
      stderr: () => {},
    }, {
      runTool: async (tool) => {
        if (tool === 'tsc') return { stdout: 'src/a.js(1,1): error TS1: a\nsrc/a.js(2,1): error TS2: b', stderr: '', exitCode: 1 }
        return { stdout: tool === 'eslint' ? '[]' : tool === 'dependency-cruiser' ? '{"summary":{"violations":[]}}' : tool === 'knip' ? '{"files":[],"issues":[]}' : '', stderr: '', exitCode: 0 }
      },
    })
    expect(result.exitCode).toBe(1)
    expect(await readFile(baselinePath, 'utf8')).toBe(initial)
  })

  it('skips docs-only diff when --base is provided', async () => {
    const result = await run(['--base', 'origin/main'], {
      json: true,
      cwd: tmp,
      env: {},
      stdout: () => {},
      stderr: () => {},
    }, {
      getChangedFiles: async () => ['docs/code-standards.md'],
      runTool: async () => { throw new Error('must not run tools on docs-only diff') },
    })
    expect(result.exitCode).toBe(0)
    expect(/** @type {{ skipped: boolean }} */ (result.data).skipped).toBe(true)
  })

  it('rejects unknown flags with exit code 2', async () => {
    const result = await run(['--bogus'], {
      json: true,
      cwd: tmp,
      env: {},
      stdout: () => {},
      stderr: () => {},
    })
    expect(result.exitCode).toBe(2)
  })
})

describe('sdlc check smoke test with real five tools', () => {
  let fixture
  beforeAll(async () => {
    fixture = await mkdtemp(join(tmpdir(), 'sdlc-check-smoke-'))
    await symlink(join(repoRoot, 'node_modules'), join(fixture, 'node_modules'))
    await mkdir(join(fixture, 'src/lib'), { recursive: true })
    await mkdir(join(fixture, 'src/commands'), { recursive: true })
    await mkdir(join(fixture, 'bin'), { recursive: true })
    await mkdir(join(fixture, 'relay'), { recursive: true })
    await mkdir(join(fixture, 'scripts'), { recursive: true })
    await mkdir(join(fixture, 'test'), { recursive: true })
    await mkdir(join(fixture, 'checks'), { recursive: true })

    await writeFile(join(fixture, 'package.json'), JSON.stringify({
      name: 'fixture',
      type: 'module',
      private: true,
    }))
    await writeFile(join(fixture, 'tsconfig.json'), JSON.stringify({
      compilerOptions: {
        strict: true,
        allowJs: true,
        checkJs: true,
        noEmit: true,
        module: 'nodenext',
        target: 'ES2023',
      },
      include: ['src', 'bin', 'relay', 'scripts', 'test'],
    }))
    await writeFile(join(fixture, 'eslint.config.js'), `import tseslint from 'typescript-eslint';
export default [
  ...tseslint.configs.recommended,
  { rules: { '@typescript-eslint/no-unused-vars': 'error' } },
];
`)
    await writeFile(join(fixture, '.prettierrc'), JSON.stringify({
      singleQuote: true,
      semi: false,
      trailingComma: 'all',
    }))
    await writeFile(join(fixture, '.dependency-cruiser.cjs'), `module.exports = {
  forbidden: [
    {
      name: 'no-lib-to-commands',
      severity: 'error',
      from: { path: '^src/lib/' },
      to: { path: '^src/commands/' },
    },
  ],
};
`)
    await writeFile(join(fixture, 'knip.json'), JSON.stringify({
      entry: ['src/cli.js'],
      project: ['src/**/*.js'],
    }))
    await writeFile(join(fixture, 'src/commands/cmd.js'), `export const value = 1\n`)
    await writeFile(join(fixture, 'src/lib/bad.js'), `import { value } from "../commands/cmd.js"\nexport function add(a, b) {\n  const unused = 123\n  return a + b + value\n}\n`)
    await writeFile(join(fixture, 'src/cli.js'), `import { add } from './lib/bad.js'\nadd(1, 2)\n`)
    await writeFile(join(fixture, 'checks/baseline.json'), JSON.stringify(makeBaseline()))
  })

  afterAll(async () => {
    await rm(fixture, { recursive: true, force: true })
  })

  it('runs all five real tools and reports violations against an empty baseline', async () => {
    const result = await runCheck({ cwd: fixture })
    expect(Object.keys(result.counts)).toEqual(TOOL_NAMES)
    expect(result.counts.tsc['src/lib/bad.js']).toBeGreaterThan(0)
    expect(result.counts.eslint['src/lib/bad.js']).toBeGreaterThan(0)
    expect(result.counts.prettier['src/lib/bad.js']).toBe(1)
    expect(result.counts['dependency-cruiser']['src/lib/bad.js']).toBe(1)
    expect(result.comparison.ok).toBe(false)
  }, 30000)
})
