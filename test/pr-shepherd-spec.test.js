// @ts-check
// SPEC ONLY, Keith item 83. No updater is implemented by this change.
// it.fails marks executable RED acceptance: remove it when feature work is authorized.
// Existing public entry points are exercised, so missing support is a usage refusal,
// not a missing-module/import failure. No real git/network/credential/model access.
import { describe, expect, it, vi } from 'vitest'
import { run as realRunPr } from '../src/commands/pr.js'
// Future sync-mode data extends CommandResult; specification deliberately types that boundary.
const runPr = /** @type {any} */ (realRunPr)
import { main as requestGrant } from '../bin/grant-request.mjs'

const HEAD = 'a'.repeat(40)
const MAIN = 'b'.repeat(40)
const UPDATED = 'c'.repeat(40)
const reply = (/** @type {unknown} */ value) => new Response(JSON.stringify(value), { status: 200 })
const missingFile = async () => { throw Object.assign(new Error('fixture has no file'), { code: 'ENOENT' }) }

function fixture({ conflict = false, operationalError = false, current = false, movedHead = false, app = true, mergeState = 'clean' } = {}) {
  /** @type {any[][]} */
  const events = []
  let remoteHead = HEAD
  let localHead = HEAD
  const pr = () => ({ number: 7, state: 'open', draft: false, head: { sha: remoteHead, ref: 'agent/JAM-355-shepherd', repo: { full_name: 'owner/repo' } }, base: { sha: MAIN, ref: 'main' }, user: { login: 'sdlc-test[bot]', type: 'Bot' }, labels: [{ name: 'sdlc:managed' }], mergeable: true, mergeable_state: mergeState, body: 'Existing human PR prose must survive.' })
  const git = vi.fn(async (/** @type {string[]} */ args) => {
    events.push(['git', ...args])
    if (args[0] === 'remote') return 'https://github.com/owner/repo.git'
    if (args[0] === 'rev-parse') return args.some(arg => String(arg).includes('main')) ? MAIN : localHead
    if (args[0] === 'symbolic-ref') return 'agent/JAM-355-shepherd'
    if (args[0] === 'status') return ''
    if (args[0] === 'merge-base') {
      if (current) return ''
      throw Object.assign(new Error('not ancestor'), { code: 1 })
    }
    if (args[0] === 'merge' && !args.includes('--abort')) {
      if (operationalError) throw Object.assign(new Error('fetch/merge infrastructure failed'), { code: 128 })
      if (conflict) throw Object.assign(new Error('merge conflict'), { code: 1 })
      localHead = UPDATED
      return ''
    }
    if (args[0] === 'diff') return conflict ? 'src/example.js\n' : ''
    if (args[0] === 'push') {
      if (movedHead) throw Object.assign(new Error('non-fast-forward'), { code: 1 })
      remoteHead = localHead
      return ''
    }
    if (['fetch', 'checkout', 'switch', 'config', 'log', 'merge'].includes(args[0])) return ''
    throw new Error(`Unexpected fixture git: ${args.join(' ')}`)
  })
  const fetchImpl = vi.fn(async (/** @type {string | URL} */ url, /** @type {any} */ options) => {
    const path = new URL(url).pathname
    events.push(['api', options.method, path])
    if (path === '/repos/owner/repo/pulls/7') return reply(pr())
    if (path === '/repos/owner/repo/pulls') return reply([pr(), { ...pr(), number: 8, head: { ...pr().head, ref: 'agent/JAM-355-second' } }])
    if (path.endsWith('/check-runs')) return reply({ check_runs: [{ name: 'test', status: 'completed', conclusion: 'success', app: { id: 15368 } }] })
    if (path.endsWith('/statuses') || path.endsWith('/reviews')) return reply([])
    if (path === '/graphql') return reply({ data: { repository: { pullRequest: { reviewThreads: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } } } })
    if (path.endsWith('/git/ref/heads/main')) return reply({ object: { sha: MAIN } })
    if (path.endsWith('/comments') && options.method === 'POST') return reply({ id: 1 })
    throw new Error(`Unexpected fixture API: ${options.method} ${path}`)
  })
  const notifyConflict = vi.fn(async (/** @type {unknown} */ event) => { events.push(['wake', event]) })
  // Future sync mode must require recipe/App execution; host-token fallback is forbidden.
  const context = { cwd: '/fixture', env: app ? { SDLC_CONTAINER_ID: 'fixture-container', SDLC_REPO: 'owner/repo' } : {}, json: true, stdout: vi.fn(), stderr: vi.fn() }
  const deps = { git, fetchImpl, readTokenFile: async () => 'synthetic-app-token', readAttestFile: missingFile, privacy: async () => {}, notifyConflict, now: () => 0, sleep: async () => {} }
  return { events, git, notifyConflict, invoke: (/** @type {string[]} */ args = []) => runPr(['shepherd', '7', '--timeout', '0', ...args], context, /** @type {any} */ (deps)), all: () => runPr(['shepherd', '--all', '--sync-base', '--timeout', '0'], context, /** @type {any} */ (deps)) }
}

/** @param {ReturnType<typeof fixture>} f */
function updates(f) { return f.events.filter(event => event[0] === 'git' && ['merge', 'push'].includes(event[1])) }

// These controls prove today's behavior and the exact missing-feature failure.
describe('shepherd current behavior (characterization, not desired readiness policy)', () => {
  it('only polls; can report READY even when GitHub mergeable_state is blocked', async () => {
    const f = fixture({ mergeState: 'blocked' })
    const result = await f.invoke()
    expect(result.exitCode).toBe(0)
    expect(result.data.status).toBe('READY')
    expect(updates(f)).toEqual([])
    expect(f.notifyConflict).not.toHaveBeenCalled()
  })

  it('sync-base currently fails explicitly as unsupported CLI usage before I/O', async () => {
    const f = fixture()
    const result = await f.invoke(['--sync-base'])
    expect(result.exitCode).toBe(2)
    expect(f.git).not.toHaveBeenCalled()
  })
})

describe('SPEC RED: deterministic branch synchronization', () => {
  it.fails('merges moved main and publishes feature head without force-push', async () => {
    const f = fixture()
    const result = await f.invoke(['--sync-base'])
    expect(result.exitCode).toBe(0)
    expect(updates(f).some(event => event[1] === 'merge')).toBe(true)
    const pushes = updates(f).filter(event => event[1] === 'push')
    expect(pushes).toHaveLength(1)
    expect(pushes[0].join(' ')).not.toMatch(/--force|\+HEAD|refs\/heads\/main/)
    expect(f.notifyConflict).not.toHaveBeenCalled()
  })

  it.fails('main already contained is idempotent: no merge, push or wake', async () => {
    const f = fixture({ current: true })
    expect((await f.invoke(['--sync-base'])).exitCode).toBe(0)
    expect(updates(f)).toEqual([])
    expect(f.notifyConflict).not.toHaveBeenCalled()
  })

  it.fails('only an unmerged index wakes a conflict agent, never pushes partial merge', async () => {
    const f = fixture({ conflict: true })
    const result = await f.invoke(['--sync-base'])
    expect(result.exitCode).toBe(1)
    expect(result.data.status).toBe('CONFLICT')
    expect(f.notifyConflict).toHaveBeenCalledTimes(1)
    expect(updates(f).filter(event => event[1] === 'push')).toEqual([])
  })

  it.fails('operational failure without unmerged paths reports ERROR, never wakes a model', async () => {
    const f = fixture({ operationalError: true })
    const result = await f.invoke(['--sync-base'])
    expect(result.exitCode).toBe(1)
    expect(result.data.status).toBe('ERROR')
    expect(f.notifyConflict).not.toHaveBeenCalled()
  })

  it.fails('concurrent head change fails closed with no forced update or grant readiness', async () => {
    const f = fixture({ movedHead: true })
    const result = await f.invoke(['--sync-base'])
    expect(result.exitCode).toBe(3)
    expect(result.data.grantReady).toBe(false)
    expect(JSON.stringify(updates(f))).not.toContain('--force')
    expect(f.notifyConflict).not.toHaveBeenCalled()
  })

  it.fails('batch mode discovers every enrolled open agent PR rather than only one number', async () => {
    const f = fixture()
    const result = await f.all()
    expect(result.exitCode).toBe(0)
    expect(result.data.results.map((/** @type {{number: number}} */ item) => item.number)).toEqual([7, 8])
  })

  it.fails('sync mode refuses non-container execution rather than using host credentials', async () => {
    const f = fixture({ app: false })
    const result = await f.invoke(['--sync-base'])
    expect(result.exitCode).toBe(1)
    expect(result.data.status).toBe('ERROR')
    expect(updates(f)).toEqual([])
    expect(f.notifyConflict).not.toHaveBeenCalled()
  })
})

function grantFixture({ status = 'CURRENT', grantReady = true, updated = false, pending = false, pinned = false } = {}) {
  /** @type {string[]} */
  const order = []
  /** @type {string[]} */
  const output = []
  let head = HEAD
  const synchronize = vi.fn(async (/** @type {string} */ repo, /** @type {number[]} */ prs) => {
    order.push('sync')
    expect(repo).toBe('JamesMillerBlog/agent-tools')
    expect(prs).toEqual([7])
    if (updated) head = UPDATED
    return new Map([[7, { status, head, base: MAIN, grantReady, reasons: grantReady ? [] : [status] }]])
  })
  const api = vi.fn(async (/** @type {string} */ path) => {
    if (path === '/repos/JamesMillerBlog/agent-tools/pulls/7') { order.push('head'); return { state: 'open', head: { sha: head }, base: { sha: MAIN } } }
    if (path.includes('/compare/')) return { status: 'ahead', behind_by: 0 }
    // Synthetic public registration metadata only; no actual key or credential is read.
    if (path.includes('/contents/rules/grant-credential.json')) return JSON.stringify({ origin: 'https://approval.example', rpId: 'approval.example' })
    throw new Error(`Unexpected grant fixture read: ${path}`)
  })
  const readiness = vi.fn(async () => { order.push('ready'); return new Map([[7, { reasons: pending ? ['check pending: test'] : [] }]]) })
  const createReceiver = vi.fn(() => ({ start: async () => ({ returnUrl: 'http://127.0.0.1:12345/return' }), result: Promise.resolve({ ok: false, reason: 'fixture receiver stops without signing' }) }))
  const invoke = () => requestGrant([`JamesMillerBlog/agent-tools#7${pinned ? `@${HEAD}` : ''}`, '--no-open'], { api, readiness, synchronize, createReceiver, stdout: (/** @type {string} */ text) => output.push(text), stderr: () => {}, now: () => 0 })
  return { order, output, synchronize, createReceiver, invoke }
}

describe('SPEC RED: synchronize before requesting a head-bound grant', () => {
  it.fails('barrier runs before head resolution/readiness or any approval URL', async () => {
    const f = grantFixture()
    await f.invoke()
    expect(f.order.slice(0, 3)).toEqual(['sync', 'head', 'ready'])
    expect(f.synchronize).toHaveBeenCalledTimes(1)
  })

  it.fails('link contains post-sync head, never obsolete pre-merge head', async () => {
    const f = grantFixture({ status: 'UPDATED', updated: true })
    await f.invoke()
    expect(f.output.some(line => line.includes('Page:'))).toBe(true)
    expect(f.output.join('\n')).toContain(UPDATED)
    expect(f.output.join('\n')).not.toContain(HEAD)
  })

  it.fails.each(['CONFLICT', 'ERROR', 'RACE'])('%s suppresses link and receiver creation', async (/** @type {string} */ status) => {
    const f = grantFixture({ status, grantReady: false })
    expect(await f.invoke()).toBe(1)
    expect(f.createReceiver).not.toHaveBeenCalled()
    expect(f.output).toEqual([])
  })

  it.fails('caller-pinned stale head is refused after automatic branch update', async () => {
    const f = grantFixture({ status: 'UPDATED', updated: true, pinned: true })
    expect(await f.invoke()).toBe(1)
    expect(f.createReceiver).not.toHaveBeenCalled()
    expect(f.output).toEqual([])
  })

  it('negative control: currently pending checks already suppress approval', async () => {
    const f = grantFixture({ pending: true })
    expect(await f.invoke()).toBe(1)
    expect(f.createReceiver).not.toHaveBeenCalled()
    expect(f.output).toEqual([])
  })
})
