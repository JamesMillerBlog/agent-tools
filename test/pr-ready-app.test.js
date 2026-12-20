import { describe, test, expect } from 'vitest'
import { mkdtempSync, writeFileSync, chmodSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { readiness, main } from '../bin/lib/pr-ready-app.mjs'
const head = 'a'.repeat(40)
function fixture(options = {}) {
  const pr = { state: 'OPEN', mergeable: 'MERGEABLE', headRefOid: head, baseRefName: 'main',
    commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: options.checks ?? [
      { __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' },
      { __typename: 'CheckRun', name: 'CodeRabbit', status: 'IN_PROGRESS', conclusion: null },
    ], pageInfo: { hasNextPage: false } } } } }] }, reviews: { nodes: [] }, comments: { nodes: [] }, ...options.pr }
  const calls = []
  const api = { reviewThreads: async () => options.threads ?? [], request: async (method, path, body) => {
    calls.push({ method, path, body })
    if (path === '/graphql') return { data: { repository: { pullRequest: pr } } }
    if (path.includes('/rules/')) return options.rules ?? []
    return { state: 'open', head: { sha: options.currentHead ?? head } }
  } }
  return { api, calls }
}
describe('fixed app readiness backend', () => {
  test('green succeeds without waiting for CodeRabbit; only fixed read API calls', async () => {
    const { api, calls } = fixture()
    expect(await readiness(api, 'o/r', 32)).toEqual({ ready: true, reasons: [], notes: ['CodeRabbit not requested on head; not waiting'] })
    expect(calls.map(call => [call.method, call.path])).toEqual([['POST', '/graphql'], ['GET', '/repos/o/r/rules/branches/main'], ['GET', '/repos/o/r/pulls/32']])
    expect(calls[0].body.query).toMatch(/^query\(/)
    expect(calls[0].body.variables).toEqual({ owner: 'o', name: 'r', number: 32 })
  })
  test.each([['FAILURE', 'check failed: test'], [null, 'check pending: test']])('blocks bad check %s', async (conclusion, reason) => {
    const { api } = fixture({ checks: [{ __typename: 'CheckRun', name: 'test', status: conclusion ? 'COMPLETED' : 'IN_PROGRESS', conclusion }] })
    expect((await readiness(api, 'o/r', 32)).reasons).toContain(reason)
  })
  test('missing required check blocks rather than disappearing through filter', async () => {
    const { api } = fixture({ rules: [{ type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'gate' }] } }] })
    expect((await readiness(api, 'o/r', 32)).reasons).toContain('required check missing: gate')
  })
  test('all unresolved threads block, including beyond first page', async () => {
    const { api } = fixture({ threads: [...Array.from({ length: 100 }, () => ({ isResolved: true })), { isResolved: false }] })
    expect((await readiness(api, 'o/r', 32)).reasons).toContain('1 unresolved review thread(s)')
  })
  test('head change and merge conflict block', async () => {
    const { api } = fixture({ pr: { mergeable: 'CONFLICTING' }, currentHead: 'b'.repeat(40) })
    expect((await readiness(api, 'o/r', 32)).reasons).toEqual(['merge conflict', 'PR changed during readiness read'])
  })
  test('malformed or truncated responses fail closed', async () => {
    const { api } = fixture({ pr: { commits: { nodes: [] } } })
    await expect(readiness(api, 'o/r', 32)).rejects.toThrow('Incomplete readiness response')
  })
  test('CLI exit codes 0/1/2 and upstream error output is sanitized', async () => {
    expect(await main(['o/r', '32'], { api: fixture().api, stdout: () => {} })).toBe(0)
    expect(await main(['o/r', '32'], { api: fixture({ pr: { state: 'CLOSED' } }).api, stdout: () => {} })).toBe(1)
    const messages = []
    expect(await main(['o/r', '32'], { api: { request: async () => { throw Error('sensitive upstream') } }, stderr: message => messages.push(message) })).toBe(2)
    expect(messages).toEqual(['pr-ready: cannot read app readiness state'])
    expect(await main(['o/r', '32', 'mutation'], {})).toBe(2)
    expect(await main(['https://example.test', '32'], {})).toBe(2)
  })
  test('shell app mode uses Node backend without gh or jq and without reading real secrets', () => {
    const dir = mkdtempSync(join(tmpdir(), 'app-ready-'))
    try {
      for (const name of ['gh', 'jq']) { writeFileSync(join(dir, name), `#!/bin/sh\ntouch '${dir}/forbidden'\nexit 99\n`); chmodSync(join(dir, name), 0o700) }
      writeFileSync(join(dir, 'node'), '#!/bin/sh\nprintf \'{"ready":true,"reasons":[],"notes":[]}\\n\'\n')
      chmodSync(join(dir, 'node'), 0o700)
      const result = spawnSync('/bin/bash', [resolve(import.meta.dirname, '../bin/pr-ready.sh'), 'o/r', '32'], { encoding: 'utf8', env: { PATH: `${dir}:/usr/bin:/bin`, SDLC_PR_READY_BACKEND: 'app' } })
      expect(result.status).toBe(0)
      expect(JSON.parse(result.stdout).ready).toBe(true)
      expect(existsSync(join(dir, 'forbidden'))).toBe(false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
