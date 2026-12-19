// @ts-check
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as childProcess from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { run, paths, unifiedDiff } from '../src/commands/setup-repo.ts'
import { runCli } from '../src/cli.ts'

vi.mock('node:child_process', async importOriginal => {
  const actual = /** @type {typeof import('node:child_process')} */ (await importOriginal())
  return { ...actual, execFileSync: vi.fn(actual.execFileSync) }
})

const sha = 'a'.repeat(40)
const directories = []
afterEach(async () => {
  const actual = /** @type {typeof import('node:child_process')} */ (await vi.importActual('node:child_process'))
  vi.mocked(childProcess.execFileSync).mockReset().mockImplementation(actual.execFileSync)
  await Promise.all(directories.splice(0).map(path => rm(path, { recursive: true, force: true })))
})
async function harness(options = {}) {
  const cwd = await mkdtemp(join(tmpdir(), 'setup-repo-'))
  directories.push(cwd)
  const state = { files: {}, setupFiles: {}, own: null, branch: false, pulls: [], ...options }
  const calls = []
  const rules = JSON.parse(await readFile(new URL('./fixtures/github/rules-good.json', import.meta.url), 'utf8'))
  const goodFiles = Object.fromEntries(await Promise.all(paths.map(async path => [path, await readFile(new URL(`./fixtures/setup/good/${path}`, import.meta.url), 'utf8')])))
  const fetch = async (url, init) => {
    const u = new URL(url)
    const path = u.pathname.replace('/repos/owner/repo', '')
    const method = init.method
    const body = init.body ? JSON.parse(init.body) : undefined
    calls.push({ path, method, body, query: u.search })
    const reply = (value, status = 200) => ({ ok: status < 400, status, json: async () => value })
    if (options.override) {
      const result = options.override({ path, method, body, query: u.search }, reply)
      if (result) return result
    }
    if (path === '') return reply({ default_branch: options.defaultBranch ?? 'main', private: options.private ?? false })
    if (path.startsWith('/contents/')) {
      const file = path.slice('/contents/'.length)
      const content = (u.searchParams.get('ref') === 'setup' ? state.setupFiles : state.files)[file]
      return content === undefined ? reply({ message: 'Not Found' }, 404) : reply({ type: 'file', encoding: 'base64', content: Buffer.from(content).toString('base64') })
    }
    if (path === '/rules/branches/main') return reply(options.rules ?? rules.rules)
    if (path === '/rulesets' && method === 'GET') return reply([{ id: 99, name: 'standard', enforcement: 'active' }, ...(state.own ? [{ id: 42, name: 'agentic-sdlc', enforcement: 'active' }] : [])])
    if (path === '/rulesets/99') return reply({ ...rules, id: 99, name: 'standard' })
    if (path === '/rulesets/42' && method === 'GET') return reply(state.own)
    if (path.startsWith('/rulesets') && method !== 'GET') { state.own = { ...body, id: 42 }; return reply(state.own) }
    if (path.startsWith('/git/ref/heads/')) return path.endsWith('sdlc/setup') ? state.branch ? reply({ object: { sha: 'setup' } }) : reply({}, 404) : reply({ object: { sha: 'base' } })
    if (path.startsWith('/compare/')) return reply({ status: 'ahead', files: paths.map(filename => ({ filename })) })
    if (path.startsWith('/git/commits/') && method === 'GET') return reply({ tree: { sha: 'tree' } })
    if (path === '/git/trees') { for (const entry of body.tree) state.setupFiles[entry.path] = entry.content; return reply({ sha: 'tree-next' }) }
    if (path === '/git/commits') return reply({ sha: 'commit-next' })
    if (path === '/git/refs') { state.branch = true; return reply({}) }
    if (path === '/pulls' && method === 'GET') return reply(state.pulls)
    if (path === '/pulls' && method === 'POST') { state.pulls.push({ html_url: 'https://example.test/pull/1' }); return reply(state.pulls[0]) }
    throw new Error(`unhandled stub ${method} ${path}`)
  }
  let stdout = ''
  const ctx = { cwd, env: { SDLC_WORKFLOW_REF: sha }, json: true, stdout: text => { stdout += text }, stderr: () => {} }
  return { cwd, state, rules, calls, ctx, goodFiles, invoke: args => run(['owner/repo', ...args], ctx, { fetch, token: 'fixture-only', confirm: async () => false }), output: () => stdout }
}

describe('REQ-SETUP-01 / REQ-REPO-02 deterministic adoption kit', () => {
  it('defaults to GET-only dry-run, creates exactly seven local files and preserves PR template', async () => {
    const h = await harness({ files: { [paths[4]]: '# Existing\n\n## Summary\n' } })
    const result = await h.invoke([])
    expect(result.exitCode).toBe(0)
    expect(result.data.files).toHaveLength(7)
    expect(result.data.files.map(file => file.path)).toEqual(['orca.yaml', '.github/workflows/sdlc.yml', '.github/CODEOWNERS', '.sdlc/protected-paths', '.github/pull_request_template.md', 'scripts/orca/mac-docker-create.sh', 'scripts/orca/mac-docker-destroy.sh'])
    for (const file of result.data.files.slice(5)) expect((await stat(join(h.cwd, 'out/repo/files', file.path))).mode & 0o111).toBe(0o111)
    const orca = result.data.files[0].content
    expect(orca).toContain('create: ./scripts/orca/mac-docker-create.sh')
    expect(orca).toContain('destroy: ./scripts/orca/mac-docker-destroy.sh')
    expect(result.data.files[5].content).toBe('#!/usr/bin/env bash\nset -euo pipefail\nexec sdlc recipe create mac-docker\n')
    expect(result.data.files[6].content).toBe('#!/usr/bin/env bash\nset -euo pipefail\nexec sdlc recipe destroy mac-docker\n')
    expect(h.calls.every(call => call.method === 'GET')).toBe(true)
    expect(h.output()).toBe('')
    for (const file of result.data.files) expect(await readFile(join(h.cwd, 'out/repo/files', file.path), 'utf8')).toBe(file.content)
    expect(result.data.files[4].content).toContain('# Existing\n\n## Summary\n\n## SDLC')
    expect(result.data.diff).toContain('--- /dev/null\n+++ b/orca.yaml')
    expect(JSON.parse(await readFile(join(h.cwd, 'out/repo/ruleset.json'), 'utf8'))).toEqual(h.rules)
    expect(await readFile(join(h.cwd, 'out/repo/apply-steps.md'), 'utf8')).toContain("gh api --method POST '/repos/owner/repo/rulesets'")
    h.state.files = Object.fromEntries(result.data.files.map(file => [file.path, file.content]))
    const rerun = await h.invoke(['--dry-run'])
    expect(rerun.data.message).toBe('no changes')
    expect(rerun.data.diff).toBe('')
  })
  it('creates files PR then own ruleset through stubs; second run changes nothing', async () => {
    const h = await harness()
    const first = await h.invoke(['--files-pr'])
    expect(first.exitCode).toBe(0)
    expect(Object.keys(h.state.setupFiles).sort()).toEqual([...paths].sort())
    const trees = h.calls.filter(call => call.path === '/git/trees')
    expect(trees.map(call => call.body.tree.map(file => file.path))).toEqual([paths.filter(path => path !== paths[1]), [paths[1]]])
    expect(trees[0].body.tree.map(file => [file.path, file.mode]).filter(([, mode]) => mode === '100755').map(([path]) => path)).toEqual(paths.slice(5))
    expect(trees[1].body.tree[0].mode).toBe('100644')
    expect(h.calls.find(call => call.path === '/git/refs').body).toEqual({ ref: 'refs/heads/sdlc/setup', sha: 'commit-next' })
    expect(h.calls.find(call => call.path === '/pulls' && call.method === 'POST').body.base).toBe('main')
    expect(h.calls.some(call => call.path.startsWith('/rulesets') && call.method !== 'GET')).toBe(false)
    h.calls.length = 0
    expect((await h.invoke(['--files-pr'])).data.message).toBe('no changes; existing PR')
    expect(h.calls.every(call => call.method === 'GET')).toBe(true)
    expect((await h.invoke(['--apply-rules', '--yes'])).exitCode).toBe(0)
    expect(h.calls.find(call => call.path === '/rulesets' && call.method === 'POST').body).toEqual(h.rules)
    h.state.own.rules.reverse()
    h.state.own.rules.find(rule => rule.type === 'required_status_checks').parameters.required_status_checks[0].integration_id = null
    h.calls.length = 0
    expect((await h.invoke(['--apply-rules', '--yes'])).data.message).toBe('no changes')
    expect(h.calls.every(call => call.method === 'GET')).toBe(true)
  })
  it('updates only own ruleset and writes exact PUT step', async () => {
    const h = await harness({ own: { name: 'agentic-sdlc', id: 42, rules: [] } })
    await h.invoke([])
    expect(await readFile(join(h.cwd, 'out/repo/apply-steps.md'), 'utf8')).toContain("gh api --method PUT '/repos/owner/repo/rulesets/42'")
    expect((await h.invoke(['--apply-rules', '--yes'])).exitCode).toBe(0)
    expect(h.calls.filter(call => call.method !== 'GET')).toEqual([{ path: '/rulesets/42', method: 'PUT', body: h.rules, query: '' }])
  })
  it('keeps unrelated null configuration significant', async () => {
    const h = await harness()
    await h.invoke(['--apply-rules', '--yes'])
    h.state.own.rules.find(rule => rule.type === 'pull_request').parameters.integration_id = null
    h.calls.length = 0
    expect((await h.invoke(['--apply-rules', '--yes'])).data.message).toBe('ruleset updated')
    expect(h.calls.filter(call => call.method !== 'GET').map(call => call.path)).toEqual(['/rulesets/42'])
  })
  it('refuses publishing from a checkout without the reusable gate unless pin is explicit', async () => {
    const h = await harness()
    delete h.ctx.env.SDLC_WORKFLOW_REF
    const { execFileSync: exec } = /** @type {typeof import('node:child_process')} */ (await vi.importActual('node:child_process'))
    const git = vi.mocked(childProcess.execFileSync).mockImplementation((command, args, options) => {
      if (command === 'git' && args?.length === 4 && args[0] === '-C' && args[2] === 'rev-parse' && args[3] === 'HEAD') return `${sha}\n`
      if (command === 'git' && args?.length === 4 && args[0] === '-C' && args[2] === 'show' && args[3] === `${sha}:.github/workflows/gate.yml`) throw new Error('fixture: gate missing')
      return exec(command, args, options)
    })
    const result = await h.invoke(['--files-pr'])
    expect(git.mock.calls.some(([command, args]) => command === 'git' && args?.includes(`${sha}:.github/workflows/gate.yml`))).toBe(true)
    expect(result.exitCode).toBe(2)
    expect(result.errors[0]).toContain('checkout does not ship gate.yml')
    expect(h.calls.every(call => call.method === 'GET')).toBe(true)
  })
  it('requires explicit confirmation before any API access', async () => {
    const h = await harness()
    expect((await h.invoke(['--apply-rules'])).exitCode).toBe(2)
    expect(h.calls).toEqual([])
  })
  it('handles non-main default branch without mutating main', async () => {
    const h = await harness({ defaultBranch: 'trunk' })
    await h.invoke(['--files-pr'])
    expect(h.calls.find(call => call.path === '/pulls' && call.method === 'POST').body.base).toBe('trunk')
    await h.invoke(['--apply-rules', '--yes'])
    expect(h.state.own.conditions.ref_name.include).toEqual(['refs/heads/trunk'])
  })
  it('refuses conflicting setup branch rather than overwriting it', async () => {
    const h = await harness({ branch: true, setupFiles: { 'orca.yaml': 'foreign' } })
    expect((await h.invoke(['--files-pr'])).errors).toEqual(['sdlc/setup already exists with different content; review it manually'])
    expect(h.calls.every(call => call.method === 'GET')).toBe(true)
  })
  it('reuses identical branch with omitted comparison files and reads captured SHA', async () => {
    const h = await harness({ branch: true, override: ({ path }, reply) => path.startsWith('/compare/') ? reply({ status: 'identical' }) : null })
    h.state.setupFiles = h.goodFiles
    expect((await h.invoke(['--files-pr'])).exitCode).toBe(0)
    expect(h.calls.filter(call => call.path.startsWith('/contents/') && call.query === '?ref=setup')).toHaveLength(paths.length)
  })
  it('refuses an existing setup branch containing unrelated changes', async () => {
    const h = await harness({ branch: true, override: ({ path }, reply) => path.startsWith('/compare/') ? reply({ status: 'ahead', files: [{ filename: 'unrelated.txt' }] }) : null })
    h.state.setupFiles = h.goodFiles
    expect((await h.invoke(['--files-pr'])).errors).toEqual(['sdlc/setup diverged or contains unrelated changes; review it manually'])
    expect(h.calls.every(call => call.method === 'GET')).toBe(true)
  })
  it('propagates workflow permission refusal without retry or alternate push', async () => {
    let commits = 0
    const h = await harness({ override: ({ path, method }, reply) => path === '/git/commits' && method === 'POST' && ++commits === 2 ? reply({ message: 'workflow permission' }, 403) : null })
    expect((await h.invoke(['--files-pr'])).errors).toEqual(['GitHub API request failed (403)'])
    expect(h.calls.some(call => call.path === '/git/refs')).toBe(false)
  })
  it('produces valid full-file unified diffs including empty files and EOF', () => {
    expect(unifiedDiff('x', null, 'abc\n')).toBe('--- /dev/null\n+++ b/x\n@@ -0,0 +1,1 @@\n+abc\n')
    expect(unifiedDiff('x', 'abc', 'def\n')).toContain('-abc\n\\ No newline at end of file\n+def\n')
    expect(unifiedDiff('x', '', 'def\n')).toContain('@@ -0,0 +1,1 @@')
  })
})

describe('REQ-SETUP-02 item-by-item checks', () => {
  it('good fixture passes without writing files or remote state', async () => {
    const h = await harness()
    h.state.files = h.goodFiles
    expect((await h.invoke(['--check'])).exitCode).toBe(0)
    expect(await readdir(h.cwd)).toEqual([])
    expect(h.calls.every(call => call.method === 'GET')).toBe(true)
  })
  it('accepts the rendered caller and keeps the good fixture in sync', async () => {
    const h = await harness()
    const rendered = await h.invoke(['--dry-run'])
    expect(rendered.data.files.find(file => file.path === paths[1]).content).toBe(h.goodFiles[paths[1]])
    h.state.files = Object.fromEntries(rendered.data.files.map(file => [file.path, file.content]))
    expect((await h.invoke(['--check'])).exitCode).toBe(0)
  })
  it.each(['unpinned ref', 'extra permission', 'extra event'])('rejects caller with %s', async variant => {
    const h = await harness()
    const caller = h.goodFiles[paths[1]]
    const invalid = variant === 'unpinned ref' ? caller.replace(`@${sha}`, '@main')
      : variant === 'extra permission' ? caller.replace('  packages: read', '  packages: read\n  actions: write')
        : caller.replace('reopened, edited]', 'reopened, edited, closed]')
    h.state.files = { ...h.goodFiles, [paths[1]]: invalid }
    expect((await h.invoke(['--check'])).errors).toEqual(['missing: workflow only uses agent-tools'])
  })
  it.each(paths)('missing file %s has exactly one named failure', async path => {
    const fixture = JSON.parse(await readFile(new URL(`./fixtures/setup/missing-${paths.indexOf(path)}/item.json`, import.meta.url), 'utf8'))
    expect(fixture.item).toBe(path)
    const h = await harness()
    h.state.files = { ...h.goodFiles }
    delete h.state.files[path]
    expect((await h.invoke(['--check'])).errors).toEqual([`missing: ${path}`])
  })
  it.each(['required-check', 'approval', 'code-owner', 'thread-resolution'])('missing rule %s has exactly one named failure', async name => {
    const fixture = JSON.parse(await readFile(new URL(`./fixtures/setup/missing-${name}/item.json`, import.meta.url), 'utf8'))
    const h = await harness()
    h.state.files = h.goodFiles
    h.rules.rules.find(rule => rule.type === fixture.type).parameters[fixture.parameter] = fixture.value
    expect((await h.invoke(['--check'])).errors).toEqual([`missing: ${fixture.item}`])
  })
  it('detects app bypass in active rulesets', async () => {
    const h = await harness({ override: ({ path }, reply) => path === '/rulesets/99' ? reply({ bypass_actors: [{ actor_type: 'Integration', actor_id: 123 }] }) : null })
    h.state.files = h.goodFiles
    expect((await h.invoke(['--check'])).errors).toEqual(['missing: worker App not in bypass'])
  })
  it('rejects caller workflow with inline logic', async () => {
    const h = await harness()
    h.state.files = { ...h.goodFiles, [paths[1]]: `${h.goodFiles[paths[1]]}    steps:\n      - run: echo no\n` }
    expect((await h.invoke(['--check'])).errors).toEqual(['missing: workflow only uses agent-tools'])
  })
  it('private-plan rules unavailability is a warning, not a failed rule', async () => {
    const h = await harness({ private: true, override: ({ path }, reply) => path === '/rules/branches/main' ? reply({ message: 'Upgrade to GitHub Pro or make this repository public' }, 403) : null })
    h.state.files = h.goodFiles
    const result = await h.invoke(['--check'])
    expect(result.exitCode).toBe(0)
    expect(result.data.rules).toBe('unavailable (plan)')
    expect(result.data.warnings).toHaveLength(1)
  })
  it('private-plan warning does not hide absent adoption files', async () => {
    const h = await harness({ private: true, override: ({ path }, reply) => path === '/rules/branches/main' ? reply({ message: 'Upgrade to GitHub Pro or make this repository public' }, 403) : null })
    const result = await h.invoke(['--check'])
    expect(result.exitCode).toBe(1)
    expect(result.data.rules).toBe('unavailable (plan)')
    expect(result.errors).toEqual(paths.map(path => `missing: ${path}`))
  })
  it.each([401, 403, 500])('does not suppress non-plan API error %s', async status => {
    const h = await harness({ private: true, override: ({ path }, reply) => path === '/rules/branches/main' ? reply({ message: 'Access denied' }, status) : null })
    expect((await h.invoke(['--check'])).errors).toEqual([`GitHub API request failed (${status})`])
  })
  it('does not confuse malformed or failed content API responses with missing files', async () => {
    for (const status of [200, 403, 500]) {
      const h = await harness({ override: ({ path }, reply) => path.startsWith('/contents/') ? reply({ type: 'dir' }, status) : null })
      expect((await h.invoke([])).exitCode).toBe(1)
    }
  })
  it('paginates rulesets', async () => {
    const h = await harness({ override: ({ path, query }, reply) => path === '/rulesets' ? reply(new URLSearchParams(query).get('page') === '1' ? Array.from({ length: 100 }, (_, id) => ({ id, name: 'other', enforcement: 'disabled' })) : []) : null })
    await h.invoke([])
    expect(h.calls.filter(call => call.path === '/rulesets')).toHaveLength(2)
  })
})

describe('REQ-SDLC-07 setup-repo JSON contract and usage', () => {
  it('routes real handler through one JSON envelope', async () => {
    const h = await harness()
    let output = ''
    const exitCode = await runCli(['setup-repo', 'owner/repo', '--json'], { ...h.ctx, stdout: text => { output += text }, loadCommand: async () => ({ run: async () => h.invoke([]) }) })
    expect(exitCode).toBe(0)
    expect(output.trim().split('\n')).toHaveLength(1)
    expect(JSON.parse(output)).toMatchObject({ ok: true, command: 'setup-repo', errors: [] })
  })
  it.each([[], ['../oops/x'], ['owner/..'], ['owner/repo', '--bad'], ['owner/repo', '--check', '--dry-run'], ['owner/repo', '--yes'], ['owner/repo', '--workflow-ref', 'main']])('rejects invalid usage %j without network', async (...args) => {
    const h = await harness()
    expect((await run(args, h.ctx)).exitCode).toBe(2)
  })
})
