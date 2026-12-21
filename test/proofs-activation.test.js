import { describe, it, expect } from 'vitest'
import { mkdtemp, cp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { loadEnrollment, snapshotDigest } from '../src/lib/proof-transport.js'

const ROOT = new URL('../', import.meta.url).pathname
const BUNDLE = join(ROOT, 'patches/proofs-activation')
const BASE = 'eca277cda433653868f028218bb609a4ea385df5'
const DIGEST = `sha256:${'123456789abcdef0'.repeat(4)}` // DRY-RUN ONLY, not published evidence.

// Unit tests never apply an admin patch. verify-bundle.mjs owns the explicit scratch landing.
describe('proof activation bundle', () => {
  it('fills only added pins and bundled image.lock, is idempotent, and summarizes changes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'proof-fill-'))
    try {
      await cp(BUNDLE, dir, { recursive: true })
      const fill = () => spawnSync(process.execPath, [join(dir, 'fill-digest.mjs'), DIGEST], { encoding: 'utf8' })
      const before = await readFile(join(dir, 'gate.patch'), 'utf8')
      const enrollmentBefore = await readFile(join(dir, '.sdlc/proof-enrollment.json'), 'utf8')
      const snapshotLines = text => text.split('\n').filter(line => line.includes('snapshotDigest'))
      expect(before).toMatch(/\+digest: sha256:(?:PROOFS_ACTIVATION_DIGEST|[a-f0-9]{64})/)
      const first = fill()
      expect(first.status, first.stderr).toBe(0)
      expect(first.stdout).toMatch(/gate.patch/)
      expect(first.stdout).toMatch(/image.lock/)
      const after = await readFile(join(dir, 'gate.patch'), 'utf8')
      expect(after).not.toContain('sha256:PROOFS_ACTIVATION_DIGEST')
      expect(snapshotLines(after)).toEqual(snapshotLines(before))
      expect(await readFile(join(dir, '.sdlc/proof-enrollment.json'), 'utf8')).toBe(enrollmentBefore)
      expect(after.split('\n').filter(line => line.startsWith('-'))).toEqual(before.split('\n').filter(line => line.startsWith('-')))
      expect(after).toContain(`+digest: ${DIGEST}`)
      expect(await readFile(join(dir, 'image.lock'), 'utf8')).toBe(`digest: ${DIGEST}\n`)
      const second = fill()
      expect(second.status, second.stderr).toBe(0)
      expect(second.stdout).toMatch(/unchanged/)
      expect(await readFile(join(dir, 'gate.patch'), 'utf8')).toBe(after)
      // Exercise unresolved template input even when delivered bundle is already filled.
      for (const name of ['gate.patch', 'gate.yml.txt', 'image.lock']) {
        const path = join(dir, name)
        await writeFile(path, (await readFile(path, 'utf8')).replaceAll(DIGEST, 'sha256:PROOFS_ACTIVATION_DIGEST'))
      }
      expect(fill().status).toBe(0)
      expect(await readFile(join(dir, 'gate.patch'), 'utf8')).toBe(after)
      const other = `sha256:${'fedcba9876543210'.repeat(4)}`
      expect(spawnSync(process.execPath, [join(dir, 'fill-digest.mjs'), other], { encoding: 'utf8' }).status).toBe(0)
      const repinned = await readFile(join(dir, 'gate.patch'), 'utf8')
      expect(repinned).toContain(`+digest: ${other}`)
      expect(snapshotLines(repinned)).toEqual(snapshotLines(before))
      expect(await readFile(join(dir, '.sdlc/proof-enrollment.json'), 'utf8')).toBe(enrollmentBefore)
    } finally { await rm(dir, { recursive: true, force: true }) }
  })

  it.each(['', 'sha256:PROOFS_ACTIVATION_DIGEST', 'sha256:IMAGE_LOCK_PENDING_T12', `sha256:${'0'.repeat(64)}`, `sha256:${'a'.repeat(64)}`, `sha256:${'A'.repeat(64)}`, `sha256:${'1'.repeat(63)}`, `sha256:${'1'.repeat(65)}`, 'not-a-digest'])('refuses malformed or placeholder digest %s without modifying bundle', async digest => {
    const dir = await mkdtemp(join(tmpdir(), 'proof-refuse-'))
    try {
      await cp(BUNDLE, dir, { recursive: true })
      const before = await readFile(join(dir, 'gate.patch'), 'utf8')
      const result = spawnSync(process.execPath, [join(dir, 'fill-digest.mjs'), digest], { encoding: 'utf8' })
      expect(result.status).not.toBe(0)
      expect(result.stderr).toMatch(/digest/i)
      expect(await readFile(join(dir, 'gate.patch'), 'utf8')).toBe(before)
    } finally { await rm(dir, { recursive: true, force: true }) }
  })

  it('uses full verbatim reviewed requirements and passes production enrollment and snapshot validation', async () => {
    const text = await readFile(join(BUNDLE, '.sdlc/proof-enrollment.json'), 'utf8')
    const policy = JSON.parse(text)
    expect(Object.keys(policy).sort()).toEqual(['tickets', 'v'])
    expect(Object.keys(policy.tickets).sort()).toEqual(['JAM-358', 'JAM-359'])
    // Expected Git blob IDs independently captured from the reviewed immutable main.
    // Hash frozen source bytes offline: Actions depth-1 checkouts do not contain BASE.
    const gitBlob = bytes => createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex')
    for (const [ticket, path, pattern, count, expectedBlob] of [
      ['JAM-359', 'docs/proofs-design.md', /REQ-PROOF-([1-7]): ([\s\S]*?)(?=\nREQ-PROOF-|\n\n)/g, 7, '538f72ab2ac63138d67e97aa49538be0c0574d7d'],
      ['JAM-358', 'docs/keith-computer-design.md', /## \d\. [^\n]*\((REQ-KEITH-0[1-5])\)\n\n([\s\S]*?)(?=\n## |$)/g, 5, '70f709135be7d10190a4975d58082f44970ac641'],
    ]) {
      const bytes = await readFile(join(BUNDLE, 'sources', `${path.slice('docs/'.length)}.txt`))
      expect(gitBlob(bytes)).toBe(expectedBlob)
      expect(gitBlob(Buffer.concat([bytes, Buffer.from('tampered')]))).not.toBe(expectedBlob)
      const source = bytes.toString('utf8')
      const requirements = Object.fromEntries([...source.matchAll(pattern)].map(match => [ticket === 'JAM-359' ? `REQ-PROOF-${match[1]}` : match[1], match[2].trimEnd()]))
      expect(Object.keys(requirements)).toHaveLength(count)
      expect(policy.tickets[ticket].requirements).toEqual(requirements)
      expect(policy.tickets[ticket].source).toBe(`${path}@${BASE}`)
      const loaded = await loadEnrollment({ cwd: ROOT, env: {} }, BASE, ticket, 'JamesMillerBlog/agent-tools', DIGEST, async () => text)
      expect(loaded.identity.requirements).toEqual(requirements)
      expect(loaded.identity.snapshotDigest).toBe(snapshotDigest(requirements))
      const changed = structuredClone(policy)
      changed.tickets[ticket].requirements[Object.keys(requirements)[0]] += ' tampered'
      await expect(loadEnrollment({ cwd: ROOT, env: {} }, BASE, ticket, 'JamesMillerBlog/agent-tools', DIGEST, async () => JSON.stringify(changed))).rejects.toThrow(/digest/)
    }
  })
  it('layout.patch carries only layout wiring, same-push test updates and no digest token', async () => {
    const text = await readFile(join(BUNDLE, 'layout.patch'), 'utf8')
    const files = [...text.matchAll(/^diff --git a\/(\S+) b\//gm)].map(match => match[1]).sort()
    expect(files).toEqual(['src/commands/ci.js', 'test/ci.test.js', 'test/proof-gate.test.js', 'test/proof-layout-landed.test.js'])
    expect(text).not.toMatch(/sha256:|PROOFS_ACTIVATION_DIGEST/)
    expect(text).toContain("+  checks.push(await proofLayoutCheck(context, /** @type {any} */ (dependencies.layout)))")
  })

  it('verifier applies gate.patch then layout.patch on a scratch checkout (dummy digest, DRY-RUN ONLY)', async () => {
    const { verifyBundle } = await import('../patches/proofs-activation/verify-bundle.mjs')
    const result = await verifyBundle({ dryRun: true, applyOnly: true, quiet: true, base: 'HEAD', keep: true })
    try {
      const ci = await readFile(join(result.checkout, 'src/commands/ci.js'), 'utf8')
      expect(ci).toContain('proofLayoutCheck(context')
      expect(ci).toContain('proofChecks(context, dependencies)')
      expect(await readFile(join(result.checkout, 'test/proof-layout-landed.test.js'), 'utf8')).toContain('proof layout gate is activated')
      expect(await readFile(join(result.checkout, '.sdlc/proof-enrollment.json'), 'utf8')).toContain('"JAM-359"')
    } finally { await rm(join(result.checkout, '..'), { recursive: true, force: true }) }
  }, 60000)
  it('workflow-env.patch is only the SDLC_PROOFS_COMMIT export, applies alone on main, then the rest stack', async () => {
    const text = await readFile(join(BUNDLE, 'workflow-env.patch'), 'utf8')
    expect([...text.matchAll(/^diff --git a\/(\S+) b\//gm)].map(match => match[1])).toEqual(['.github/workflows/pr-artifacts.yml'])
    expect(text.split('\n').filter(line => /^\+(?!\+\+)/.test(line))).toHaveLength(2)
    expect(text.split('\n').filter(line => /^-(?!--)/.test(line))).toHaveLength(0)
    expect(text).toContain('SDLC_PROOFS_COMMIT=%s')
    expect(text).not.toMatch(/REPLAY_URL|sha256:/)
    // Alone, on an untouched scratch checkout of HEAD (no gate/layout patch applied first).
    const dir = await mkdtemp(join(tmpdir(), 'wf-env-'))
    try {
      const clone = spawnSync('git', ['clone', '-q', '--shared', ROOT, dir], { encoding: 'utf8' })
      expect(clone.status).toBe(0)
      const check = spawnSync('git', ['apply', '--check', join(BUNDLE, 'workflow-env.patch')], { cwd: dir, encoding: 'utf8' })
      expect(check.status, check.stderr).toBe(0)
    } finally { await rm(dir, { recursive: true, force: true }) }
    // Stack: env, then gate, then layout (layout must not duplicate the export).
    const { verifyBundle } = await import('../patches/proofs-activation/verify-bundle.mjs')
    const result = await verifyBundle({ dryRun: true, applyOnly: true, quiet: true, base: 'HEAD', keep: true })
    try {
      const workflow = await readFile(join(result.checkout, '.github/workflows/pr-artifacts.yml'), 'utf8')
      expect(workflow.match(/SDLC_PROOFS_COMMIT=/g)).toHaveLength(1)
    } finally { await rm(join(result.checkout, '..'), { recursive: true, force: true }) }
  }, 60000)
})
