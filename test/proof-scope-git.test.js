// @ts-check
// REQ-PROOF-7 against real git objects in a throwaway repo (no network, no credentials).
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, chmodSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { baseScopeLoader, gitScopeDiff, scopeCheck } from '../src/lib/proof-scope.js'

const dir = mkdtempSync(join(tmpdir(), 'scope-git-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const env = { PATH: process.env.PATH ?? '', HOME: dir, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.test', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.test' }
const git = (/** @type {string[]} */ ...args) => execFileSync('git', args, { cwd: dir, env, encoding: 'utf8' }).trim()
const put = (/** @type {string} */ path, /** @type {string} */ text) => { mkdirSync(join(dir, path, '..'), { recursive: true }); writeFileSync(join(dir, path), text) }

git('init', '-q', '-b', 'main')
put('.sdlc/scope/JAM-1.json', JSON.stringify({ v: 1, ticket: 'JAM-1', allow: ['src/lib/', 'docs/a.md'] }))
put('src/lib/a.js', 'a\n'); put('src/lib/old.js', 'old\n'); put('bin/tool.sh', '#!/bin/sh\n'); put('rules/x.txt', 'x\n'); put('docs/a.md', 'a\n')
git('add', '-A'); git('commit', '-qm', 'base')
const base = git('rev-parse', 'HEAD')
git('checkout', '-qb', 'work')
put('.sdlc/scope/JAM-1.json', JSON.stringify({ v: 1, ticket: 'JAM-1', allow: ['**'] }))
put('.sdlc/scope/JAM-2.json', JSON.stringify({ v: 1, ticket: 'JAM-2', allow: ['bin/'] }))
put('src/lib/a.js', 'changed\n')
const context = { cwd: dir, env }
const check = async (/** @type {string} */ ticket = 'JAM-1') => scopeCheck({ ticket, base, head: git('rev-parse', 'HEAD') }, { load: baseScopeLoader(context), changes: gitScopeDiff(context) })
const commit = (/** @type {string} */ message) => { git('add', '-A'); git('commit', '-qm', message) }

describe('scope against real git objects', () => {
  it('reads scope from base, ignoring a widened scope file in the PR head', async () => {
    commit('widen')
    const result = await check()
    expect(result.status).toBe('fail')
    expect(result.message).toContain('.sdlc/scope/JAM-1.json')
    expect(result.message).toContain('.sdlc/scope/JAM-2.json')
  })
  it('a ticket with no file at base has no declared scope (head file does not count)', async () => {
    const result = await check('JAM-2')
    expect(result.status).toBe('fail')
    expect(result.message).toMatch(/no allowed scope declared/)
  })
  it('both rename sides, deletes, mode changes and symlinks are all caught', async () => {
    git('mv', 'src/lib/old.js', 'bin/moved.js')
    git('rm', '-q', 'rules/x.txt')
    chmodSync(join(dir, 'bin/tool.sh'), 0o755)
    symlinkSync('/etc/passwd', join(dir, 'src/lib/link'))
    commit('misc')
    const result = await check()
    for (const path of ['bin/moved.js', 'rules/x.txt', 'bin/tool.sh']) expect(result.message).toContain(path)
    expect(result.message).toMatch(/non-regular/)
  })
  it('a missing/invalid base declaration is unavailable, not silently empty', async () => {
    const bad = { cwd: dir, env: { ...env, GIT_DIR: join(dir, 'nope') } }
    await expect(baseScopeLoader(bad)({ ticket: 'JAM-1', base })).rejects.toThrow()
  })
})
