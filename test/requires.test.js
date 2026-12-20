// @ts-check
import { mkdtemp, mkdir, rm, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runCli } from '../src/cli.js'
import { parseRequires, evaluateRequires } from '../src/lib/requires.js'
import { APP_LOGIN, createAttestation, generateKeyPair, issueCert } from '../src/lib/attest.js'
import { validateContainmentProof, verifyContainment } from '../src/lib/proof.js'
import { goodBody, goodSections, sectionArgs } from './fixtures/pr-body.js'

const digest = `sha256:${'a'.repeat(64)}`
const layer = { status: 'pass', evidence: 'ok' }
const goodProof = () => ({
  schema: 1, image_digest: digest, test_commit: 'b'.repeat(40), date: '2026-12-19',
  layers: { launch: layer, credentials: layer, merge_backstop: layer, detection: layer },
})
const PROOF_URL = 'https://raw.githubusercontent.com/JamesMillerBlog/agent-tools/HEAD/proofs/containment.json'
const LOCK_URL = 'https://raw.githubusercontent.com/JamesMillerBlog/agent-tools/HEAD/image.lock'

/** @param {Record<string, {status?: number, body?: string} | 'throw'>} routes */
function fakeFetch(routes) {
  return vi.fn(async (/** @type {string} */ url) => {
    const route = routes[url]
    if (!route || route === 'throw') throw new Error('network')
    const status = route.status ?? 200
    return new Response(status === 200 ? route.body ?? '' : 'x', { status })
  })
}
const okRoutes = () => ({
  [PROOF_URL]: { body: JSON.stringify(goodProof()) },
  [LOCK_URL]: { body: `digest: ${digest}\n` },
})

describe('parseRequires', () => {
  it('returns nothing without markers', () => {
    expect(parseRequires('Summary\n<!-- sdlc:pr v1 -->')).toEqual([])
  })
  it('collects multiple markers, de-duplicated, order kept', () => {
    expect(parseRequires('<!-- sdlc:requires containment-proof -->\n<!--sdlc:requires other-thing  containment-proof-->'))
      .toEqual(['containment-proof', 'other-thing'])
  })
  it('reports an empty marker as an empty name (fails closed later)', () => {
    expect(parseRequires('<!-- sdlc:requires -->')).toEqual([''])
  })
})

describe('validateContainmentProof', () => {
  it('accepts a good proof', () => expect(validateContainmentProof(goodProof())).toEqual([]))
  it.each([
    ['non-object', null], ['array', []], ['wrong schema', { ...goodProof(), schema: 2 }],
    ['bad digest', { ...goodProof(), image_digest: 'sha256:xyz' }],
    ['bad commit', { ...goodProof(), test_commit: 'nope' }],
    ['bad date', { ...goodProof(), date: 'yesterday' }],
    ['extra key', { ...goodProof(), extra: 1 }],
    ['missing layer', { ...goodProof(), layers: { launch: layer } }],
    ['extra layer', { ...goodProof(), layers: { ...goodProof().layers, bonus: layer } }],
    ['bad status', { ...goodProof(), layers: { ...goodProof().layers, launch: { status: 'maybe' } } }],
    ['bad evidence', { ...goodProof(), layers: { ...goodProof().layers, launch: { status: 'pass', evidence: 5 } } }],
  ])('rejects %s', (_name, value) => expect(validateContainmentProof(value).length).toBeGreaterThan(0))
  it('accepts a layer without evidence', () => {
    const proof = goodProof(); proof.layers.launch = { status: 'pass' }
    expect(validateContainmentProof(proof)).toEqual([])
  })
})

describe('verifyContainment', () => {
  it('met when proof valid, all pass and digest matches lock', async () => {
    const result = await verifyContainment(fakeFetch(okRoutes()))
    expect(result).toMatchObject({ met: true, problems: [], image_digest: digest, lock_digest: digest })
  })
  it('not met when proof file absent on main', async () => {
    const routes = { ...okRoutes(), [PROOF_URL]: { status: 404 } }
    const result = await verifyContainment(fakeFetch(routes))
    expect(result.met).toBe(false)
    expect(result.problems[0]).toContain('proofs/containment.json not found')
  })
  it('not met when a layer fails', async () => {
    const proof = goodProof(); proof.layers.detection = { status: 'fail', evidence: 'x' }
    const result = await verifyContainment(fakeFetch({ ...okRoutes(), [PROOF_URL]: { body: JSON.stringify(proof) } }))
    expect(result.met).toBe(false)
    expect(result.problems.join()).toContain('detection')
  })
  it('not met on stale digest', async () => {
    const result = await verifyContainment(fakeFetch({ ...okRoutes(), [LOCK_URL]: { body: `digest: sha256:${'c'.repeat(64)}\n` } }))
    expect(result.met).toBe(false)
    expect(result.problems.join()).toContain('does not match')
  })
  it.each(['not json', '{"schema":1}'])('not met on bad proof %j', async body => {
    expect((await verifyContainment(fakeFetch({ ...okRoutes(), [PROOF_URL]: { body } }))).met).toBe(false)
  })
  it('fails closed on network error and on bad image.lock', async () => {
    expect((await verifyContainment(fakeFetch({ ...okRoutes(), [PROOF_URL]: 'throw' }))).met).toBe(false)
    expect((await verifyContainment(fakeFetch({ ...okRoutes(), [LOCK_URL]: { body: 'digest:\n' } }))).met).toBe(false)
    expect((await verifyContainment(fakeFetch({ ...okRoutes(), [LOCK_URL]: { status: 500 } }))).met).toBe(false)
  })
  it('never follows redirects and has a size cap', async () => {
    const fetchImpl = fakeFetch({ ...okRoutes(), [PROOF_URL]: { body: 'x'.repeat(200_000) } })
    expect((await verifyContainment(fetchImpl)).met).toBe(false)
    expect(fetchImpl.mock.calls[0][1]).toMatchObject({ redirect: 'error' })
  })
})

describe('evaluateRequires', () => {
  it('unknown dependency fails closed', async () => {
    const [check] = await evaluateRequires(['mystery'], fakeFetch({}))
    expect(check).toMatchObject({ name: 'requires:mystery', status: 'fail' })
    expect(check.message).toContain('unknown dependency')
  })
  it('names the dependency and what satisfies it when unmet', async () => {
    const [check] = await evaluateRequires(['containment-proof'], fakeFetch({ ...okRoutes(), [PROOF_URL]: { status: 404 } }))
    expect(check.status).toBe('fail')
    expect(check.message).toContain('containment-proof')
    expect(check.message).toContain('proofs/containment.json')
  })
  it('passes when met', async () => {
    expect((await evaluateRequires(['containment-proof'], fakeFetch(okRoutes())))[0].status).toBe('pass')
  })
})

describe('sdlc proof verify containment', () => {
  /** @param {string[]} args */
  async function invoke(args) {
    let stdout = ''
    const exitCode = await runCli(args, { stdout: t => { stdout += t }, stderr: () => {} })
    return { exitCode, json: JSON.parse(stdout) }
  }
  afterEach(() => vi.unstubAllGlobals())
  it('exit 0 and JSON when met', async () => {
    vi.stubGlobal('fetch', fakeFetch(okRoutes()))
    const { exitCode, json } = await invoke(['proof', 'verify', 'containment', '--json'])
    expect(exitCode).toBe(0)
    expect(json).toMatchObject({ ok: true, command: 'proof', data: { proof: 'containment', met: true } })
  })
  it('exit 1 when not met', async () => {
    vi.stubGlobal('fetch', fakeFetch({ ...okRoutes(), [PROOF_URL]: { status: 404 } }))
    const { exitCode, json } = await invoke(['proof', 'verify', 'containment', '--json'])
    expect(exitCode).toBe(1)
    expect(json.data.met).toBe(false)
  })
  it.each([[['proof']], [['proof', 'verify']], [['proof', 'verify', 'other']], [['proof', 'verify', 'containment', 'x']]])('exit 2 on usage %j', async args => {
    expect((await invoke([...args, '--json'])).exitCode).toBe(2)
  })
})

// Trust anchor is baked into the image in production; tests inject their own CA.
const ca = generateKeyPair()
const container = generateKeyPair()
vi.mock('../src/lib/attest.js', async importOriginal => ({ ...await importOriginal(), loadAnchor: async () => ca.publicB64 }))
/** @param {string} head */
function attest(head) {
  const cert = issueCert({ caPem: ca.privatePem, repo: 'owner/repo', cid: 'd'.repeat(64), pub: container.publicB64, now: Date.now() })
  return createAttestation({ keyPem: container.privatePem, cert, repo: 'owner/repo', head })
}

describe('gate requires check', () => {
  /** @type {string} */ let cwd
  /** @type {NodeJS.ProcessEnv} */ let env
  /** @param {string} body */
  async function gate(body) {
    const git = (/** @type {string[]} */ ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...a], { cwd, encoding: 'utf8' }).trim()
    const base = git('rev-parse', 'HEAD~1')
    const head = git('rev-parse', 'HEAD')
    await writeFile(env.GITHUB_EVENT_PATH ?? '', JSON.stringify({ pull_request: { title: 'feat: x', body: `${body}\n${attest(head)}\n`, user: { login: APP_LOGIN }, updated_at: new Date().toISOString(), base: { sha: base, repo: { full_name: 'owner/repo' } }, head: { sha: head } } }))
    let stdout = ''
    const exitCode = await runCli(['ci', 'gate', '--json'], { cwd, env, stdout: t => { stdout += t }, stderr: () => {} })
    return { exitCode, json: JSON.parse(stdout) }
  }
  beforeEach(async () => {
    cwd = await mkdtemp(join(tmpdir(), 'sdlc-req-'))
    await mkdir(join(cwd, '.sdlc'))
    await writeFile(join(cwd, '.sdlc/protected-paths'), '.sdlc/**\n')
    env = { PATH: process.env.PATH, GITHUB_EVENT_PATH: join(cwd, 'event.json') }
    const git = (/** @type {string[]} */ ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...a], { cwd })
    git('init', '-q'); await writeFile(join(cwd, 'a'), 'a'); git('add', 'a', '.sdlc/protected-paths'); git('commit', '-qm', 'base')
    await writeFile(join(cwd, 'b'), 'b'); git('add', 'b'); git('commit', '-qm', 'feat: x')
  })
  afterEach(async () => { vi.unstubAllGlobals(); await rm(cwd, { recursive: true, force: true }) })
  /** @param {any} json @param {string} name */
  const find = (json, name) => json.data.checks.find((/** @type {any} */ c) => c.name === name)

  it('skips when no marker and never touches the network', async () => {
    const fetchMock = fakeFetch({}); vi.stubGlobal('fetch', fetchMock)
    const { exitCode, json } = await gate(goodBody)
    expect(exitCode).toBe(0)
    expect(find(json, 'requires').status).toBe('skip')
    expect(fetchMock).not.toHaveBeenCalled()
  })
  it('fails while the dependency is unmet, naming it', async () => {
    vi.stubGlobal('fetch', fakeFetch({ ...okRoutes(), [PROOF_URL]: { status: 404 } }))
    const { exitCode, json } = await gate(`${goodBody}\n<!-- sdlc:requires containment-proof -->`)
    expect(exitCode).toBe(1)
    expect(json.errors.join()).toContain('requires:containment-proof')
  })
  it('passes once the proof is met', async () => {
    vi.stubGlobal('fetch', fakeFetch(okRoutes()))
    const { exitCode, json } = await gate(`${goodBody}\n<!-- sdlc:requires containment-proof -->`)
    expect(exitCode).toBe(0)
    expect(find(json, 'requires:containment-proof').status).toBe('pass')
  })
  it('fails closed on unknown dependency', async () => {
    vi.stubGlobal('fetch', fakeFetch({}))
    const { exitCode } = await gate(`${goodBody}\n<!-- sdlc:requires nonsense -->`)
    expect(exitCode).toBe(1)
  })
})

describe('requires-recheck workflow', () => {
  it('exists, is scheduled/dispatchable and reusable', async () => {
    const text = await readFile(new URL('../patches/cp5/requires-recheck.yml.txt', import.meta.url), 'utf8')
    for (const needle of ['workflow_call', 'actions: write', 'sdlc proof verify containment', 'gh run rerun']) expect(text).toContain(needle)
  })
})
