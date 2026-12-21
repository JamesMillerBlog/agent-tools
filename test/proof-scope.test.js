// @ts-check
// REQ-PROOF-7 scope engine. Pure, injected loaders; no network, process or secret I/O.
import { describe, expect, it, vi } from 'vitest'
import { evaluateScope, scopeCheck, scopeSummaryLine, validateScope, validChange } from '../src/lib/proof-scope.js'

const ALLOW = { v: 1, ticket: 'JAM-359', allow: ['src/lib/', 'test/proof-gate.test.js', 'docs/proofs-design.md'] }
const change = (path, extra = {}) => ({ status: 'M', path, oldMode: '100644', newMode: '100644', ...extra })
const run = (changes, scope = ALLOW) => evaluateScope({ ticket: 'JAM-359', scope, changes })

describe('scope entries', () => {
  it.each(['**', 'src/**', 'src/*.js', 'a?', 'a[b]', 'a{b}', '', '/', './', '../src/lib/', '/src/lib/', 'src/./lib/', 'src//lib/', 'a\\b', 'a\0b', 5, null])('rejects %j', entry => {
    expect(() => validateScope({ v: 1, ticket: 'JAM-359', allow: [entry] })).toThrow(/invalid scope entry/)
  })
  it('rejects empty allow list, wrong version, non-array', () => {
    for (const bad of [{ v: 1, ticket: 'JAM-359', allow: [] }, { v: 2, ticket: 'JAM-359', allow: ['a'] }, { v: 1, ticket: 'JAM-359', allow: 'a' }, null, []])
      expect(() => validateScope(bad)).toThrow()
  })
})

describe('evaluateScope', () => {
  it('passes inside exact files and directory prefixes, listing the matching entry', () => {
    const result = run([change('src/lib/a.js'), change('src/lib/deep/b.js', { status: 'A', oldMode: '000000' }), change('test/proof-gate.test.js')])
    expect(result).toMatchObject({ status: 'pass', message: expect.stringContaining('files changed: all within allowed scope (3 files, 3 in scope)') })
    expect(result.message).toContain('src/lib/deep/b.js (src/lib/)')
    expect(result.message).toContain('test/proof-gate.test.js (test/proof-gate.test.js)')
  })
  it('fails outside paths in diff order, count and name', () => {
    const result = run([change('src/lib/a.js'), change('src/commands/ci.js'), change('bin/other.mjs')])
    expect(result.status).toBe('fail')
    expect(result.message).toMatch(/files outside allowed scope \(2\): src\/commands\/ci\.js, bin\/other\.mjs/)
  })
  it('prefix needs a path boundary and matching is case-sensitive', () => {
    const result = run([change('SRC/lib/a.js'), change('src/library/b.js')])
    expect(result.message).toMatch(/SRC\/lib\/a\.js.*src\/library\/b\.js/)
    expect(run([change('src/lib')]).status).toBe('fail')
  })
  it('renames and copies need both sides in scope', () => {
    const move = (oldPath, path, status = 'R') => change(path, { status, oldPath })
    expect(run([move('src/lib/old.js', 'src/lib/new.js')]).status).toBe('pass')
    expect(run([move('src/lib/old.js', 'bin/new.js')]).message).toContain('bin/new.js')
    expect(run([move('rules/secret.txt', 'src/lib/new.js')]).message).toContain('rules/secret.txt')
    expect(run([move('rules/secret.txt', 'src/lib/new.js', 'C')]).status).toBe('fail')
  })
  it('accepts parseDiff-shaped entries with a paths array', () => {
    expect(run([{ status: 'R', paths: ['src/lib/a.js', 'bin/b.js'], oldMode: '100644', newMode: '100644' }]).message).toContain('bin/b.js')
  })
  it('counts deletes and mode changes', () => {
    expect(run([change('src/commands/ci.js', { status: 'D', newMode: '000000' })]).message).toContain('src/commands/ci.js')
    expect(run([change('bin/tool.sh', { newMode: '100755' })]).message).toContain('bin/tool.sh')
    expect(run([change('src/lib/run.sh', { newMode: '100755' })]).status).toBe('pass')
  })
  it.each([
    { newMode: '120000' }, { newMode: '160000' }, { oldMode: '120000' }, { oldMode: '160000', newMode: '100644' }, { newMode: '100664' }, { status: 'T', oldMode: '100644', newMode: '120000' },
  ])('refuses non-regular %j even in scope', extra => {
    const result = run([change('src/lib/link', extra)])
    expect(result.status).toBe('fail')
    expect(result.message).toMatch(/non-regular/)
  })
  it('add must come from nothing and delete must go to nothing', () => {
    expect(run([change('src/lib/a.js', { status: 'A', oldMode: '100644' })]).message).toMatch(/non-regular/)
    expect(run([change('src/lib/a.js', { status: 'D', newMode: '100644' })]).message).toMatch(/non-regular/)
  })
  it.each(['src/lib/../../rules/x.txt', '../outside.txt', '/etc/passwd', 'src\\lib\\a.js', 'src/lib/./a.js', 'src//lib/a.js', 'src/lib/', '', 'src/lib/a.js\0', 'src/lib/..'])('refuses malformed path %j', path => {
    const result = run([change(path)])
    expect(result.status).toBe('fail')
    expect(result.message).toMatch(/invalid path/)
  })
  it('invalid path on the old side of a rename is refused too', () => {
    expect(run([change('src/lib/b.js', { status: 'R', oldPath: '../x' })]).message).toMatch(/invalid path/)
  })
  it('rejects an empty diff (fail closed)', () => {
    expect(run([]).status).toBe('fail')
  })
  it('caps listed paths at 5 and reports the total', () => {
    const result = run(Array.from({ length: 12 }, (_, index) => change(`bin/f${index}.js`)))
    expect(result.message).toMatch(/files outside allowed scope \(12\)/)
    expect(result.message).toContain('bin/f4.js')
    expect(result.message).not.toContain('bin/f5.js')
    expect(result.message).toMatch(/and 7 more/)
  })
  it('ticket mismatch and invalid entries fail', () => {
    expect(run([change('src/lib/a.js')], { ...ALLOW, ticket: 'JAM-999' }).message).toMatch(/ticket/)
    expect(run([change('src/lib/a.js')], { ...ALLOW, allow: ['**'] }).message).toMatch(/invalid scope entry/)
  })
  it('no scope: docs-only skips, code fails, head scope file never counts', () => {
    expect(run([change('README.md'), change('docs/guide.md')], null)).toMatchObject({ status: 'skip', message: expect.stringMatching(/docs-only/) })
    expect(run([change('src/lib/a.js')], null).message).toMatch(/no allowed scope declared/)
    expect(run([change('.sdlc/scope/JAM-359.json', { status: 'A', oldMode: '000000' })], null).message).toMatch(/no allowed scope declared/)
  })
  it('declared scope binds docs-only PRs', () => {
    expect(run([change('docs/other.md'), change('docs/proofs-design.md')]).message).toContain('docs/other.md')
  })
  it('validChange helper is exported for reuse', () => {
    expect(validChange(change('src/lib/a.js'))).toBe(true)
  })
})

describe('scopeCheck loader boundary', () => {
  const deps = (scope, changes) => ({ load: vi.fn(async () => scope), changes: vi.fn(async () => changes) })
  it('loads with exactly ticket and trusted base, once; never receives head', async () => {
    const d = deps(ALLOW, [change('src/lib/a.js')])
    const result = await scopeCheck({ ticket: 'JAM-359', base: 'b'.repeat(40), head: 'a'.repeat(40) }, d)
    expect(result.status).toBe('pass')
    expect(d.load).toHaveBeenCalledTimes(1)
    expect(d.load).toHaveBeenCalledWith({ ticket: 'JAM-359', base: 'b'.repeat(40) })
    expect(d.changes).toHaveBeenCalledWith({ base: 'b'.repeat(40), head: 'a'.repeat(40) })
  })
  it('fails closed on loader or diff errors without echoing raw errors', async () => {
    const noDiff = deps(ALLOW, []); noDiff.changes.mockRejectedValue(new Error('token=SECRET'))
    const a = await scopeCheck({ ticket: 'JAM-359', base: 'b'.repeat(40), head: 'a'.repeat(40) }, noDiff)
    expect(a).toMatchObject({ name: 'scope', status: 'fail', message: expect.stringMatching(/diff/) })
    expect(a.message).not.toContain('SECRET')
    const noScope = deps(ALLOW, [change('src/lib/a.js')]); noScope.load.mockRejectedValue(new Error('boom'))
    expect((await scopeCheck({ ticket: 'JAM-359', base: 'b'.repeat(40), head: 'a'.repeat(40) }, noScope)).message).toMatch(/scope source/)
  })
  it('malformed ticket or shas fail closed before any load', async () => {
    const d = deps(ALLOW, [])
    for (const input of [{ ticket: '../x', base: 'b'.repeat(40), head: 'a'.repeat(40) }, { ticket: 'JAM-1', base: 'main', head: 'a'.repeat(40) }])
      expect((await scopeCheck(input, d)).status).toBe('fail')
    expect(d.load).not.toHaveBeenCalled()
  })
})

describe('summary line', () => {
  it('renders the pass line, fail line and unevaluated fallback', () => {
    expect(scopeSummaryLine({ name: 'scope', status: 'pass', message: 'files changed: all within allowed scope (1 files, 1 in scope): a (a)' })).toBe('files changed: all within allowed scope (1 files, 1 in scope)')
    expect(scopeSummaryLine({ name: 'scope', status: 'fail', message: 'files outside allowed scope (1): a' })).toBe('files outside allowed scope (1): a')
    expect(scopeSummaryLine({ name: 'scope', status: 'skip', message: 'docs-only: x' })).toBe('files changed: scope skipped (docs-only: x)')
    expect(scopeSummaryLine(null)).toBe('files changed: not evaluated at PR open (gate checks scope from trusted base)')
  })
})
