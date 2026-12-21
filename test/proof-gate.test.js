// @ts-check
// JAM-359 expected-red spec, PR 64 it.fails convention. No network/process/secret I/O.
import { describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ body: '', summary: '', paths: /** @type {string[]} */ ([]) }))
vi.mock('node:fs/promises', async importOriginal => ({
  ...await importOriginal(),
  readFile: vi.fn(async path => {
    if (path !== '/fixture/event.json') throw new Error('unexpected fixture read')
    return JSON.stringify({ pull_request: { body: state.body, title: 'Proof specification', head: { sha: 'a'.repeat(40) }, base: { sha: 'b'.repeat(40), repo: { full_name: 'owner/repo' } }, user: { login: 'agent-sdlc-tools[bot]' }, updated_at: '2027-01-15T08:00:00Z' } })
  }),
  appendFile: vi.fn(async (_path, text) => { state.summary += text }),
}))
vi.mock('node:child_process', () => ({ execFile: Object.assign(vi.fn((_cmd, _args, _options, callback) => callback(null, '', '')), {}), spawn: vi.fn(() => { throw new Error('process forbidden in fixture') }) }))
vi.mock('../src/lib/protected.js', () => ({ readAtCommit: async () => 'rules/**\n', changedPaths: async () => state.paths, matchProtected: () => [] }))
// Isolate requirement gate from existing head attestation; proof signature verification
// is NOT mocked in proof-run.test.js. Production must still enforce both trust chains.
vi.mock('../src/lib/attest.js', async importOriginal => ({ ...await importOriginal(), loadAnchor: async () => 'synthetic-anchor', verifyAttestation: () => ({ ok: true, message: 'fixture head attestation' }) }))
vi.mock('../src/lib/privacy.js', async importOriginal => ({ ...await importOriginal(), createScope: async () => ({}), scanText: async () => [], describeFinding: () => 'fixture finding' }))

import { run as realRunCi } from '../src/commands/ci.js'
import { renderBody as realRenderBody } from '../src/commands/pr.js'
const runCi = /** @type {any} */ (realRunCi)
const renderBody = /** @type {any} */ (realRenderBody)
const spec = process.env.SDLC_SPEC_RED === '1' ? it : it.fails
const HEAD = 'a'.repeat(40)
const MAIN = 'b'.repeat(40)
const IMAGE = `sha256:${'c'.repeat(64)}`
const sections = { summary: 'Specify signed per-requirement proof recording and replay.', verification: 'Run `npm test -- test/proof-gate.test.js`; record exact exit codes.', risks: 'Specification only; implementation and trusted workflow rollout remain pending.' }

/** @returns {any} */
function record(req = 'REQ-PROOF-1') {
  return { v: 1, requirement: { id: req, text: 'Each requirement has its own checked proof.' }, claim: 'Each requirement has its own record', repo: 'owner/repo', head: HEAD, image: IMAGE, createdAt: 1800000000000,
    command: { argv: ['node', 'check.mjs', req], cwd: '.' },
    result: { exitCode: 0, signal: null, stdout: 'checked\n', stderr: '', truncated: false, status: 'PASS', assertions: [{ field: 'exitCode', expected: 0, actual: 0, pass: true }] },
    cert: { fixture: true }, sig: 'synthetic-fixture-signature',
  }
}

/** @param {{reqs?: string[], records?: any[], replayOutput?: string, evidence?: any, paths?: string[], proofUrls?: string[]}} [options] */
function fixture({ reqs = ['REQ-PROOF-1'], records = [record()], replayOutput = 'checked\n', evidence = null, paths = ['src/check.mjs'], proofUrls = records.map(proof => `https://example.test/proofs/${proof.requirement.id}.json`) } = {}) {
  state.body = renderBody('', 'JAM-359', reqs, proofUrls, '', sections)
  state.summary = ''
  state.paths = paths
  const replay = vi.fn(async proof => ({ ...structuredClone(proof.result), stdout: replayOutput }))
  const verifyRecord = vi.fn(async proof => ({ ok: !!proof.sig, message: proof.sig ? 'fixture signature valid' : 'signature missing' }))
  const mainFailureEvidence = vi.fn(async () => evidence)
  const dependencies = { proofs: { loadRecords: async () => records, verifyRecord, replay, mainFailureEvidence, image: IMAGE, now: () => 1800000000000 } }
  const context = { cwd: '/fixture', env: { GITHUB_EVENT_PATH: '/fixture/event.json', GITHUB_STEP_SUMMARY: '/fixture/summary.md' }, stdout: vi.fn(), stderr: vi.fn(), json: true }
  return { replay, verifyRecord, mainFailureEvidence, invoke: () => runCi(['gate'], context, dependencies) }
}

/** @param {any} result */
function proofCheck(result, req = 'REQ-PROOF-1') {
  return result.data.checks.find(check => check.name === `proof:${req}`)
}

describe('current gate control', () => {
  it('currently passes declared REQ with no proof; no unrelated fixture prerequisite failure', async () => {
    const f = fixture({ records: [] })
    const result = await f.invoke()
    expect(result.exitCode).toBe(0)
    expect(result.data.checks.filter(check => check.status === 'fail')).toEqual([])
    expect(f.replay).not.toHaveBeenCalled()
  })
})

describe('SPEC RED REQ-PROOF-4: pinned head replay and complete coverage', () => {
  spec('each REQ has one verified replay bound to PR head and pinned image', async () => {
    const f = fixture({ reqs: ['REQ-PROOF-1', 'REQ-PROOF-2'], records: [record(), record('REQ-PROOF-2')] })
    const result = await f.invoke()
    expect(result.exitCode).toBe(0)
    expect(f.verifyRecord).toHaveBeenCalledTimes(2)
    expect(f.replay).toHaveBeenCalledTimes(2)
    expect(f.replay).toHaveBeenCalledWith(expect.objectContaining({ requirement: { id: 'REQ-PROOF-1', text: expect.any(String) } }), expect.objectContaining({ head: HEAD, image: IMAGE, credentials: false, network: false }))
    expect(proofCheck(result).status).toBe('pass')
    expect(proofCheck(result, 'REQ-PROOF-2').status).toBe('pass')
  })

  spec('missing proof fails, even when other requirements have valid proof', async () => {
    const f = fixture({ reqs: ['REQ-PROOF-1', 'REQ-PROOF-2'] })
    const result = await f.invoke()
    expect(result.exitCode).toBe(1)
    expect(proofCheck(result, 'REQ-PROOF-2')).toMatchObject({ status: 'fail', message: expect.stringMatching(/missing proof/) })
  })

  spec('duplicate per-REQ records fail rather than selecting a convenient PASS', async () => {
    const f = fixture({ records: [record(), record()] })
    const result = await f.invoke()
    expect(result.exitCode).toBe(1)
    expect(proofCheck(result).message).toMatch(/exactly one/)
    expect(f.replay).not.toHaveBeenCalled()
  })

  spec('catch-all does not satisfy declared requirements', async () => {
    const f = fixture({ records: [record('ALL')] })
    const result = await f.invoke()
    expect(result.exitCode).toBe(1)
    expect(proofCheck(result).status).toBe('fail')
  })

  spec('unsigned record is rejected before executing its command', async () => {
    const unsigned = record()
    delete unsigned.sig
    const f = fixture({ records: [unsigned] })
    const result = await f.invoke()
    expect(result.exitCode).toBe(1)
    expect(proofCheck(result).message).toMatch(/signature/)
    expect(f.replay).not.toHaveBeenCalled()
  })

  spec('stdout replay mismatch fails despite matching zero exit code', async () => {
    const f = fixture({ replayOutput: 'different\n' })
    const result = await f.invoke()
    expect(result.exitCode).toBe(1)
    expect(f.replay).toHaveBeenCalledTimes(1)
    expect(proofCheck(result)).toMatchObject({ status: 'fail', message: expect.stringMatching(/replay differs/) })
  })

  spec.each(['head', 'image'])('stale %s fails before replay', async (/** @type {string} */ field) => {
    const stale = record()
    stale[field] = field === 'head' ? MAIN : `sha256:${'d'.repeat(64)}`
    const f = fixture({ records: [stale] })
    const result = await f.invoke()
    expect(result.exitCode).toBe(1)
    expect(proofCheck(result).message).toContain(field)
    expect(f.replay).not.toHaveBeenCalled()
  })
})

describe('SPEC RED REQ-PROOF-5: only trusted CI main-failure evidence excuses test failure', () => {
  function failed() {
    const proof = record()
    proof.result = { ...proof.result, exitCode: 1, stdout: 'test model-selection failed\n', status: 'FAIL', assertions: [{ field: 'exitCode', expected: 0, actual: 1, pass: false }] }
    return proof
  }

  spec('agent prose claiming pre-existing failure never excuses failed proof', async () => {
    const f = fixture({ records: [failed()], replayOutput: 'test model-selection failed\n' })
    state.body += '\nFailure already exists on main; agent checked it.\n'
    const result = await f.invoke()
    expect(result.exitCode).toBe(1)
    expect(proofCheck(result).message).toMatch(/main.failure evidence required/)
  })

  spec('matching main run may excuse test regression but never rewrites FAIL as proof PASS', async () => {
    const proof = failed()
    const evidence = { trusted: true, source: 'github-actions', repo: 'owner/repo', ref: 'refs/heads/main', head: MAIN, runId: 123, conclusion: 'failure', image: IMAGE, command: proof.command, testId: 'model-selection', failureFingerprint: 'model-selection:assertion-1', prTestId: 'model-selection', prFailureFingerprint: 'model-selection:assertion-1' }
    const f = fixture({ records: [proof], replayOutput: proof.result.stdout, evidence })
    const result = await f.invoke()
    // REQ-PROOF-4 still requires successful proof. Baseline exception only affects
    // test-regression check; it must not launder failure into requirement coverage.
    expect(result.exitCode).toBe(1)
    expect(f.mainFailureEvidence).toHaveBeenCalled()
    expect(result.data.checks).toContainEqual(expect.objectContaining({ name: 'proof-baseline:REQ-PROOF-1', status: 'pass', message: expect.stringMatching(/123/) }))
    expect(proofCheck(result).status).toBe('fail')
  })

  spec.each(['untrusted', 'wrong-test', 'wrong-repo', 'wrong-image', 'wrong-branch', 'wrong-command', 'successful-main'])('%s main evidence cannot excuse failing test', async (/** @type {string} */ variant) => {
    const proof = failed()
    const evidence = { trusted: true, source: 'github-actions', repo: 'owner/repo', ref: 'refs/heads/main', head: MAIN, runId: 123, conclusion: 'failure', image: IMAGE, command: proof.command, testId: 'model-selection', failureFingerprint: 'model-selection:assertion-1', prTestId: 'model-selection', prFailureFingerprint: 'model-selection:assertion-1' }
    if (variant === 'untrusted') evidence.trusted = false
    if (variant === 'wrong-test') evidence.testId = 'different-test'
    if (variant === 'wrong-repo') evidence.repo = 'other/repo'
    if (variant === 'wrong-image') evidence.image = `sha256:${'d'.repeat(64)}`
    if (variant === 'wrong-branch') evidence.ref = 'refs/heads/feature'
    if (variant === 'wrong-command') evidence.command = { argv: ['node', 'different.mjs'], cwd: '.' }
    if (variant === 'successful-main') evidence.conclusion = 'success'
    const f = fixture({ records: [proof], replayOutput: proof.result.stdout, evidence })
    const result = await f.invoke()
    expect(result.exitCode).toBe(1)
    expect(result.data.checks).toContainEqual(expect.objectContaining({ name: 'proof-baseline:REQ-PROOF-1', status: 'fail' }))
  })
})

describe('SPEC RED REQ-PROOF-6: proof presence and strict docs-only exemption', () => {
  spec('no proofs on code diff fails instead of accepting None supplied', async () => {
    const f = fixture({ records: [], paths: ['src/check.mjs'] })
    expect(state.body).toContain('Proofs:\n- None supplied')
    const result = await f.invoke()
    expect(result.exitCode).toBe(1)
    expect(result.data.checks).toContainEqual(expect.objectContaining({ name: 'proofs-required', status: 'fail', message: expect.stringMatching(/missing proof/) }))
  })

  spec('listed, verified per-REQ proofs on code diff pass presence gate', async () => {
    const f = fixture({ paths: ['src/check.mjs'] })
    const result = await f.invoke()
    expect(result.exitCode).toBe(0)
    expect(result.data.checks).toContainEqual(expect.objectContaining({ name: 'proofs-required', status: 'pass' }))
    expect(proofCheck(result).status).toBe('pass')
    expect(f.replay).toHaveBeenCalledTimes(1)
  })

  spec('docs-only diff without proof entry passes with explicit docs-only exemption', async () => {
    const f = fixture({ records: [], paths: ['README.md', 'docs/guide.md', 'docs/nested/design.md'] })
    state.body = state.body.replace('Proofs:\n- None supplied\n', '')
    const result = await f.invoke()
    expect(result.exitCode).toBe(0)
    expect(result.data.checks).toContainEqual(expect.objectContaining({ name: 'proofs-required', status: 'skip', message: expect.stringMatching(/docs-only/) }))
    expect(f.replay).not.toHaveBeenCalled()
  })

  spec('docs-only plus one code file loses exemption and fails without proofs', async () => {
    const f = fixture({ records: [], paths: ['README.md', 'docs/guide.md', 'src/check.mjs'] })
    const result = await f.invoke()
    expect(result.exitCode).toBe(1)
    expect(result.data.checks).toContainEqual(expect.objectContaining({ name: 'proofs-required', status: 'fail' }))
  })

  spec('literal None supplied is allowed when trusted diff is docs-only', async () => {
    const f = fixture({ records: [], paths: ['docs/design.md'] })
    expect(state.body).toContain('Proofs:\n- None supplied')
    const result = await f.invoke()
    expect(result.exitCode).toBe(0)
    expect(result.data.checks).toContainEqual(expect.objectContaining({ name: 'proofs-required', status: 'skip', message: expect.stringMatching(/docs-only/) }))
  })

  spec('listed proof for one REQ cannot hide missing proof entry for another', async () => {
    const f = fixture({ reqs: ['REQ-PROOF-1', 'REQ-PROOF-2'], paths: ['src/check.mjs'] })
    const result = await f.invoke()
    expect(result.exitCode).toBe(1)
    expect(result.data.checks).toContainEqual(expect.objectContaining({ name: 'proofs-required', status: 'fail', message: expect.stringMatching(/REQ-PROOF-2/) }))
  })

  spec('unlisted record does not bypass None supplied in managed block', async () => {
    const f = fixture({ proofUrls: [], paths: ['src/check.mjs'] })
    const result = await f.invoke()
    expect(result.exitCode).toBe(1)
    expect(result.data.checks).toContainEqual(expect.objectContaining({ name: 'proofs-required', status: 'fail' }))
  })

  spec.each([
    { paths: ['docs/check.js'] }, { paths: ['test/README.md'] },
    { paths: ['.github/workflows/README.md'] }, { paths: ['package.json'] },
    { paths: [] }, { paths: ['docs/../src/check.md'] },
  ])('non-docs or invalid diff $paths never earns exemption', async ({ paths }) => {
    const f = fixture({ records: [], paths })
    const result = await f.invoke()
    expect(result.exitCode).toBe(1)
    expect(result.data.checks).toContainEqual(expect.objectContaining({ name: 'proofs-required', status: 'fail' }))
  })
})

describe('SPEC RED REQ-PROOF-2: PR artifacts layout', () => {
  spec('renders one entry per REQ, plain requirement, concrete PASS claim, exact how and table', () => {
    const proofs = [record(), record('REQ-PROOF-2')].map((proof, index) => ({ ...proof, url: `https://example.test/proofs/${index}.json` }))
    const body = renderBody('', 'JAM-359', ['REQ-PROOF-1', 'REQ-PROOF-2'], proofs.map(proof => proof.url), '', sections, { records: proofs })
    expect(body).toContain('### PR Artifacts')
    expect(body).toContain('| Requirement | Proof | PASS/FAIL | How verified |')
    for (const proof of proofs) {
      expect(body).toContain(`#### ${proof.requirement.id}`)
      expect(body).toContain(proof.requirement.text)
      expect(body).toContain(`PASS: ${proof.claim}`)
      expect(body).toContain(proof.command.argv.join(' '))
      expect(body).toContain('expected: 0; actual: 0')
      expect(body).toContain(`| ${proof.requirement.id} | [record](${proof.url}) | PASS |`)
    }
  })
})
