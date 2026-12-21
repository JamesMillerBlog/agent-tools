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

/** @param {{reqs?: string[], records?: any[], replayOutput?: string, evidence?: any, paths?: string[], proofUrls?: string[], scope?: any, changes?: any[]}} [options] */
function fixture({ reqs = ['REQ-PROOF-1'], records = [record()], replayOutput = 'checked\n', evidence = null, paths = ['src/check.mjs'], proofUrls = records.map(proof => `https://example.test/proofs/${proof.requirement.id}.json`), scope = { v: 1, ticket: 'JAM-359', allow: paths }, changes = paths.map(path => ({ status: 'M', path, oldMode: '100644', newMode: '100644' })) } = {}) {
  state.body = renderBody('', 'JAM-359', reqs, proofUrls, '', sections)
  state.summary = ''
  state.paths = paths
  const replay = vi.fn(async proof => ({ ...structuredClone(proof.result), stdout: replayOutput }))
  const verifyRecord = vi.fn(async proof => ({ ok: !!proof.sig, message: proof.sig ? 'fixture signature valid' : 'signature missing' }))
  const mainFailureEvidence = vi.fn(async () => evidence)
  // Proposed REQ-PROOF-7 boundary: scope is loaded from trusted base/ticket only; `changes` is the
  // trusted base-to-head diff with status, old path and modes. Ignored by the current gate.
  const loadScope = vi.fn(async () => scope)
  const diffChanges = vi.fn(async () => changes)
  const dependencies = { proofs: { loadRecords: async () => records, verifyRecord, replay, mainFailureEvidence, image: IMAGE, now: () => 1800000000000 }, scope: { load: loadScope, changes: diffChanges } }
  const context = { cwd: '/fixture', env: { GITHUB_EVENT_PATH: '/fixture/event.json', GITHUB_STEP_SUMMARY: '/fixture/summary.md' }, stdout: vi.fn(), stderr: vi.fn(), json: true }
  return { replay, verifyRecord, mainFailureEvidence, loadScope, diffChanges, invoke: () => runCi(['gate'], context, dependencies) }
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

describe('SPEC RED REQ-PROOF-7: trusted pre-declared change scope', () => {
  const change = (path, extra = {}) => ({ status: 'M', path, oldMode: '100644', newMode: '100644', ...extra })
  const scopeCheck = result => result.data.checks.find(check => check.name === 'scope')
  const ALLOW = { v: 1, ticket: 'JAM-359', allow: ['src/lib/', 'test/proof-gate.test.js', 'docs/proofs-design.md'] }
  const failsScope = async f => {
    const result = await f.invoke()
    expect(result.exitCode).toBe(1)
    expect(scopeCheck(result)).toMatchObject({ status: 'fail' })
    return result
  }

  spec('every changed path inside exact entries and directory prefixes passes with summary line', async () => {
    const f = fixture({ scope: ALLOW, changes: [change('src/lib/a.js'), change('src/lib/deep/b.js', { status: 'A', oldMode: '000000' }), change('test/proof-gate.test.js')] })
    const result = await f.invoke()
    expect(result.exitCode).toBe(0)
    expect(scopeCheck(result)).toMatchObject({ status: 'pass', message: expect.stringMatching(/files changed: all within allowed scope \(3 files, 3 in scope\)/) })
    expect(state.summary).toContain('files changed: all within allowed scope')
    for (const path of ['src/lib/a.js', 'src/lib/deep/b.js', 'test/proof-gate.test.js']) expect(state.summary).toContain(path)
    expect(f.loadScope).toHaveBeenCalledTimes(1)
  })

  spec('one file outside scope fails and names it first in the summary', async () => {
    const f = fixture({ scope: ALLOW, changes: [change('src/lib/a.js'), change('src/commands/ci.js'), change('bin/other.mjs')] })
    const result = await failsScope(f)
    expect(scopeCheck(result).message).toMatch(/files outside allowed scope \(2\): src\/commands\/ci\.js, bin\/other\.mjs/)
    expect(state.summary).toMatch(/files outside allowed scope[^\n]*src\/commands\/ci\.js/)
  })

  spec('scope declared only in the PR head is ignored and fails closed', async () => {
    const f = fixture({ scope: null, changes: [change('.sdlc/scope/JAM-359.json', { status: 'A', oldMode: '000000' }), change('src/lib/a.js')] })
    const result = await failsScope(f)
    expect(scopeCheck(result).message).toMatch(/no allowed scope declared/)
    // loader is bound to trusted base commit/ticket, never to PR head contents
    expect(f.loadScope).toHaveBeenCalledWith(expect.objectContaining({ ticket: 'JAM-359', base: MAIN }))
    expect(f.loadScope).not.toHaveBeenCalledWith(expect.objectContaining({ head: expect.anything() }))
  })

  spec('PR widening the base scope file cannot widen its own scope', async () => {
    const f = fixture({ scope: ALLOW, changes: [change('.sdlc/scope/JAM-359.json'), change('src/commands/ci.js')] })
    const result = await failsScope(f)
    expect(scopeCheck(result).message).toMatch(/\.sdlc\/scope\/JAM-359\.json/)
  })

  spec('rename needs both old and new path in scope', async () => {
    const rename = (oldPath, path) => change(path, { status: 'R', oldPath })
    const inside = fixture({ scope: ALLOW, changes: [rename('src/lib/old.js', 'src/lib/new.js')] })
    expect((await inside.invoke()).exitCode).toBe(0)
    const leaving = fixture({ scope: ALLOW, changes: [rename('src/lib/old.js', 'bin/new.js')] })
    expect((await failsScope(leaving)).data.checks.find(check => check.name === 'scope').message).toContain('bin/new.js')
    const entering = fixture({ scope: ALLOW, changes: [rename('rules/secret.txt', 'src/lib/new.js')] })
    expect((await failsScope(entering)).data.checks.find(check => check.name === 'scope').message).toContain('rules/secret.txt')
  })

  spec('deletion of an out-of-scope file fails', async () => {
    const f = fixture({ scope: ALLOW, changes: [change('src/lib/a.js'), change('src/commands/ci.js', { status: 'D', newMode: '000000' })] })
    const result = await failsScope(f)
    expect(scopeCheck(result).message).toContain('src/commands/ci.js')
  })

  spec('mode change on an out-of-scope file fails; in-scope mode change passes', async () => {
    const outside = fixture({ scope: ALLOW, changes: [change('bin/tool.sh', { oldMode: '100644', newMode: '100755' })] })
    expect((await failsScope(outside)).data.checks.find(check => check.name === 'scope').message).toContain('bin/tool.sh')
    const inside = fixture({ scope: ALLOW, changes: [change('src/lib/run.sh', { oldMode: '100644', newMode: '100755' })] })
    expect((await inside.invoke()).exitCode).toBe(0)
  })

  spec.each([
    { label: 'symlink', newMode: '120000' }, { label: 'gitlink', newMode: '160000' }, { label: 'symlink replaced by file', oldMode: '120000', newMode: '100644' },
  ])('$label is refused even at an in-scope path', async ({ oldMode = '100644', newMode }) => {
    const f = fixture({ scope: ALLOW, changes: [change('src/lib/link', { oldMode, newMode })] })
    const result = await failsScope(f)
    expect(scopeCheck(result).message).toMatch(/symlink|gitlink|non-regular/)
  })

  spec.each([
    { path: 'src/lib/../../rules/x.txt' }, { path: '../outside.txt' }, { path: '/etc/passwd' }, { path: 'src\\lib\\a.js' }, { path: 'src/lib/./a.js' },
  ])('changed path $path is refused as malformed', async ({ path }) => {
    const f = fixture({ scope: ALLOW, changes: [change(path)] })
    const result = await failsScope(f)
    expect(scopeCheck(result).message).toMatch(/invalid path/)
  })

  spec.each([
    { entry: '**' }, { entry: 'src/**' }, { entry: 'src/*.js' }, { entry: '' }, { entry: '/' }, { entry: '../src/lib/' }, { entry: '/src/lib/' },
  ])('scope entry $entry is invalid and fails closed', async ({ entry }) => {
    const f = fixture({ scope: { v: 1, ticket: 'JAM-359', allow: [entry] }, changes: [change('src/lib/a.js')] })
    const result = await failsScope(f)
    expect(scopeCheck(result).message).toMatch(/invalid scope entry/)
  })

  spec('matching is case-sensitive and prefix needs a path boundary', async () => {
    const f = fixture({ scope: ALLOW, changes: [change('SRC/lib/a.js'), change('src/library/b.js')] })
    const result = await failsScope(f)
    expect(scopeCheck(result).message).toMatch(/SRC\/lib\/a\.js.*src\/library\/b\.js/)
  })

  spec('no declared scope fails closed for a code PR', async () => {
    const f = fixture({ scope: null, changes: [change('src/lib/a.js')] })
    const result = await failsScope(f)
    expect(scopeCheck(result).message).toMatch(/no allowed scope declared/)
  })

  spec('no declared scope with docs-only diff is exempt from scope (REQ-PROOF-6 rule)', async () => {
    const f = fixture({ records: [], scope: null, paths: ['README.md', 'docs/guide.md'] })
    const result = await f.invoke()
    expect(result.exitCode).toBe(0)
    expect(scopeCheck(result)).toMatchObject({ status: 'skip', message: expect.stringMatching(/docs-only/) })
  })

  spec('a declared scope still binds a docs-only PR', async () => {
    const f = fixture({ records: [], scope: ALLOW, changes: [change('docs/other.md'), change('docs/proofs-design.md')] })
    const result = await failsScope(f)
    expect(scopeCheck(result).message).toContain('docs/other.md')
  })

  spec('unreadable diff or unreadable scope source fails closed', async () => {
    const noDiff = fixture({ scope: ALLOW })
    noDiff.diffChanges.mockRejectedValue(new Error('diff unavailable'))
    expect((await failsScope(noDiff)).data.checks.find(check => check.name === 'scope').message).toMatch(/diff/)
    const noScope = fixture({ scope: ALLOW })
    noScope.loadScope.mockRejectedValue(new Error('scope source unavailable'))
    expect((await failsScope(noScope)).data.checks.find(check => check.name === 'scope').message).toMatch(/scope source/)
  })

  spec('scope updated by coordinator mid-work flips the same PR from fail to pass on re-evaluation', async () => {
    const f = fixture({ scope: ALLOW, changes: [change('src/commands/ci.js')] })
    await failsScope(f)
    f.loadScope.mockResolvedValue({ ...ALLOW, allow: [...ALLOW.allow, 'src/commands/ci.js'] })
    const result = await f.invoke()
    expect(result.exitCode).toBe(0)
    expect(scopeCheck(result).status).toBe('pass')
  })

  spec('scope ticket must match PR ticket', async () => {
    const f = fixture({ scope: { ...ALLOW, ticket: 'JAM-999' }, changes: [change('src/lib/a.js')] })
    const result = await failsScope(f)
    expect(scopeCheck(result).message).toMatch(/ticket/)
  })

  spec('failing summary caps listed paths and reports total count', async () => {
    const f = fixture({ scope: ALLOW, changes: Array.from({ length: 12 }, (_, index) => change(`bin/f${index}.js`)) })
    const result = await failsScope(f)
    expect(scopeCheck(result).message).toMatch(/files outside allowed scope \(12\)/)
    expect(state.summary).toContain('bin/f0.js')
    expect(state.summary).not.toContain('bin/f11.js')
    expect(state.summary).toMatch(/and 7 more/)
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
