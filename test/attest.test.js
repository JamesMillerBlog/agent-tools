// @ts-check
import { describe, expect, it, vi } from 'vitest'
import { generateKeyPair, issueCert, verifyAttestation, createAttestation, APP_LOGIN, CERT_TTL_SECONDS } from '../src/lib/attest.js'
import { initCa, caPublic, provisionAttestation, renewAttestation, renewalDecision, RENEW_MARGIN_SECONDS, KEYGEN_SCRIPT } from '../src/lib/attest-host.js'
import { run } from '../src/commands/attest.js'
import { runCli } from '../src/cli.js'

const cid = 'e'.repeat(64)

/** Fake host: Keychain holds the CA PEM (as hex, like `security -w`); container holds its own key. */
function fakeHost() {
  const calls = /** @type {{command: string, args: string[], input?: string}[]} */ ([])
  const keychain = { pem: /** @type {string | null} */ (null) }
  const container = generateKeyPair()
  /** @type {import('../src/lib/attest-host.js').Execute} */
  const execute = async (command, args, input) => {
    calls.push({ command, args, input })
    if (command === '/usr/bin/security') {
      if (args[0] === '-i') { keychain.pem = Buffer.from(/-X ([0-9a-f]+)/.exec(input ?? '')?.[1] ?? '', 'hex').toString(); return '' }
      if (keychain.pem === null) throw new Error('missing')
      return args.includes('-w') ? Buffer.from(keychain.pem).toString('hex') : 'attributes'
    }
    if (args.includes('node')) return container.publicB64
    if (args.includes('cat')) return container.publicB64
    return ''
  }
  return { calls, keychain, container, execute }
}

describe('JAM-355 attestation CA and provisioning (host)', () => {
  it('ca-init stores the PEM only via security stdin and returns only a public key; refuses to overwrite', async () => {
    const host = fakeHost()
    const pub = await initCa(host.execute)
    expect(pub).toMatch(/^[A-Za-z0-9+/=]+$/)
    expect(host.keychain.pem).toContain('PRIVATE KEY')
    for (const call of host.calls) expect(call.args.join(' ')).not.toMatch(/PRIVATE|[0-9a-f]{200}/)
    expect(await caPublic(host.execute)).toBe(pub)
    await expect(initCa(host.execute)).rejects.toThrow(/already exists/)
  })

  it('provision: container generates its key, host certifies, cert lands in tmpfs; no private key crosses', async () => {
    const host = fakeHost()
    const ca = await initCa(host.execute)
    const result = await provisionAttestation({ execute: host.execute, id: cid, repo: 'owner/repo', secretWrite: 'SW', now: Date.now() })
    expect(result.issued).toBe(true)
    const keygen = host.calls.find(call => call.args.includes('node'))
    expect(keygen?.args).toEqual(['exec', '--user', 'agent', cid, 'node', '-e', KEYGEN_SCRIPT])
    const write = host.calls.find(call => call.args.at(-1) === 'attest.cert')
    expect(write?.args.slice(0, 4)).toEqual(['exec', '-i', cid, 'sh'])
    const cert = JSON.parse(write?.input ?? '')
    expect(JSON.stringify(host.calls)).not.toContain(host.container.privatePem.slice(40, 80))
    // The cert chains to the CA public key and binds the container key.
    const block = createAttestation({ keyPem: host.container.privatePem, cert, repo: 'owner/repo', head: 'a'.repeat(40) })
    expect(verifyAttestation({ body: block, repo: 'owner/repo', head: 'a'.repeat(40), author: APP_LOGIN, at: Date.now(), anchor: ca })).toMatchObject({ ok: true })
  })

  it('renewal reuses the container public key without regenerating', async () => {
    const host = fakeHost()
    await initCa(host.execute)
    const result = await provisionAttestation({ execute: host.execute, id: cid, repo: 'owner/repo', secretWrite: 'SW', generate: false })
    expect(result.issued).toBe(true)
    expect(host.calls.some(call => call.args.includes('node'))).toBe(false)
  })

  it('without a CA key provisioning reports not issued and writes nothing', async () => {
    const host = fakeHost()
    const result = await provisionAttestation({ execute: host.execute, id: cid, repo: 'owner/repo', secretWrite: 'SW' })
    expect(result.issued).toBe(false)
    expect(host.calls.some(call => call.args.at(-1) === 'attest.cert')).toBe(false)
  })

  it('refuses certs for malformed subjects', () => {
    const ca = generateKeyPair()
    const key = generateKeyPair()
    expect(() => issueCert({ caPem: ca.privatePem, repo: 'bad repo', cid, pub: key.publicB64, now: 0 })).toThrow()
    expect(() => issueCert({ caPem: ca.privatePem, repo: 'o/r', cid: 'short', pub: key.publicB64, now: 0 })).toThrow()
  })

  it('sdlc attest: usage, non-mac refusal, never prints a private key', async () => {
    expect((await run([], null)).exitCode).toBe(2)
    expect((await run(['pub'], null, { platform: 'linux' })).exitCode).toBe(1)
    const host = fakeHost()
    const result = await run(['ca-init'], null, { execute: host.execute, platform: 'darwin' })
    expect(result.exitCode).toBe(0)
    expect(JSON.stringify(result)).not.toContain('PRIVATE')
    const again = await run(['ca-init'], null, { execute: host.execute, platform: 'darwin' })
    expect(again.exitCode).toBe(1)
  })

  it('is registered in the CLI', async () => {
    let out = ''
    const code = await runCli(['attest', '--json'], { cwd: '.', env: {}, stdout: t => { out += t }, stderr: vi.fn() })
    expect(code).toBe(2)
    expect(JSON.parse(out).errors).toEqual(['usage: sdlc attest ca-init | pub'])
  })
})

describe('JAM-355 attestation cert renewal', () => {
  const T0 = 1_800_000_000_000
  const cert = (/** @type {number} */ nbf, /** @type {number} */ exp) => ({ cid, repo: 'owner/repo', nbf, exp })
  const at = (/** @type {number} */ seconds) => ({ id: cid, repo: 'owner/repo', now: T0 + seconds * 1000 })

  it('renewal margin is shorter than the cert lifetime', () => {
    expect(RENEW_MARGIN_SECONDS).toBeLessThan(CERT_TTL_SECONDS)
  })

  it('expiry boundaries: renews strictly below the margin, never at or above it', () => {
    const nbf = T0 / 1000
    const exp = nbf + CERT_TTL_SECONDS
    const atRemaining = (/** @type {number} */ remaining) => renewalDecision(cert(nbf, exp), at(CERT_TTL_SECONDS - remaining))
    expect(atRemaining(CERT_TTL_SECONDS).renew).toBe(false)
    expect(atRemaining(RENEW_MARGIN_SECONDS + 1).renew).toBe(false)
    expect(atRemaining(RENEW_MARGIN_SECONDS).renew).toBe(false)
    expect(atRemaining(RENEW_MARGIN_SECONDS - 1).renew).toBe(true)
    expect(atRemaining(1).renew).toBe(true)
    expect(atRemaining(0)).toEqual({ renew: true, reason: 'certificate expired' })
    expect(atRemaining(-1).renew).toBe(true)
    expect(renewalDecision(cert(nbf, exp), at(-1)).reason).toBe('certificate not yet valid')
  })

  it('renews for missing, malformed or foreign certs', () => {
    for (const bad of [null, undefined, 'x', {}, { ...cert(1, 2), nbf: 'a' }, { ...cert(0, 9e9), cid: 'f'.repeat(64) }, { ...cert(0, 9e9), repo: 'o/other' }])
      expect(renewalDecision(bad, at(0)).renew).toBe(true)
  })

  /** Container fake with a persistent key, cert slot and tmpfs-clear on demand. */
  async function containerHost() {
    const host = fakeHost()
    await initCa(host.execute)
    const state = { cert: /** @type {string | null} */ (null), hasKey: true, failWrite: false, keygens: 0 }
    const base = host.execute
    /** @type {import('../src/lib/attest-host.js').Execute} */
    const execute = async (command, args, input) => {
      if (command === 'docker') {
        if (args.includes('test')) { if (!state.hasKey) throw new Error('no key'); return '' }
        if (args.includes('node')) { state.hasKey = true; state.keygens++; return host.container.publicB64 }
        if (args.includes('/run/sdlc/attest.cert')) { if (state.cert === null) throw new Error('no cert'); return state.cert }
        if (args.at(-1) === 'attest.cert') { if (state.failWrite) throw new Error('write failed'); state.cert = input ?? ''; return '' }
      }
      return base(command, args, input)
    }
    return { host, state, execute }
  }

  it('skips while valid, renews below the margin, always renews when forced; same key, new window, CA never in argv', async () => {
    const { host, state, execute } = await containerHost()
    const first = await provisionAttestation({ execute, id: cid, repo: 'owner/repo', secretWrite: 'SW', now: T0 })
    expect(first.issued).toBe(true)
    state.cert = state.cert ?? ''
    const original = JSON.parse(state.cert)
    const skip = await renewAttestation({ execute, id: cid, repo: 'owner/repo', secretWrite: 'SW', now: T0 + 60_000 })
    expect(skip.renewed).toBe(false)
    expect(state.cert).toBe(JSON.stringify(original))
    const late = T0 + (CERT_TTL_SECONDS - RENEW_MARGIN_SECONDS + 1) * 1000
    const due = await renewAttestation({ execute, id: cid, repo: 'owner/repo', secretWrite: 'SW', now: late })
    expect(due.renewed).toBe(true)
    const renewed = JSON.parse(state.cert)
    expect(renewed.pub).toBe(original.pub)
    expect(renewed.exp).toBeGreaterThan(original.exp)
    const forced = await renewAttestation({ execute, id: cid, repo: 'owner/repo', secretWrite: 'SW', now: T0 + 120_000, force: true })
    expect(forced.renewed).toBe(true)
    expect(state.keygens).toBe(1) // only the initial provisioning; renewals never regenerate
    for (const call of host.calls) expect(call.args.join(' ')).not.toMatch(/PRIVATE/)
  })

  it('regenerates the key when tmpfs was cleared by a restart, then certifies it', async () => {
    const { state, execute } = await containerHost()
    state.hasKey = false
    state.cert = null
    const result = await renewAttestation({ execute, id: cid, repo: 'owner/repo', secretWrite: 'SW', now: T0 })
    expect(result.renewed).toBe(true)
    expect(state.keygens).toBe(1)
    expect(JSON.parse(state.cert ?? '').cid).toBe(cid)
  })

  it('failure keeps the old cert, reports a fixed message and never throws', async () => {
    const { state, execute } = await containerHost()
    await provisionAttestation({ execute, id: cid, repo: 'owner/repo', secretWrite: 'SW', now: T0 })
    const old = state.cert
    state.failWrite = true
    const result = await renewAttestation({ execute, id: cid, repo: 'owner/repo', secretWrite: 'SW', now: T0, force: true })
    expect(result.renewed).toBe(false)
    expect(result.error).toMatch(/could not provision/)
    expect(state.cert).toBe(old)
  })

  it('no CA key: reports an error, writes nothing', async () => {
    const host = fakeHost()
    const result = await renewAttestation({ execute: host.execute, id: cid, repo: 'owner/repo', secretWrite: 'SW', force: true })
    expect(result.renewed).toBe(false)
    expect(result.error).toMatch(/no attestation CA key/)
    expect(host.calls.some(call => call.args.at(-1) === 'attest.cert')).toBe(false)
  })
})

describe('JAM-355 gate verification of renewed certs', () => {
  const repo = 'owner/repo'
  const head = 'a'.repeat(40)
  const T0 = 1_800_000_000_000
  const proof = (/** @type {{privatePem: string, publicB64: string}} */ ca, /** @type {{privatePem: string, publicB64: string}} */ key, now = T0) => {
    const certificate = issueCert({ caPem: ca.privatePem, repo, cid, pub: key.publicB64, now })
    return { certificate, body: `x\n${createAttestation({ keyPem: key.privatePem, cert: certificate, repo, head })}\n` }
  }
  const verify = (/** @type {string} */ body, /** @type {string} */ anchor, at = T0 + 1000) => verifyAttestation({ body, repo, head, author: APP_LOGIN, at, anchor })

  it('accepts a renewed cert for the same key after the old one expired; rejects the old proof there', () => {
    const ca = generateKeyPair()
    const key = generateKeyPair()
    const old = proof(ca, key)
    const later = T0 + (CERT_TTL_SECONDS + 3600) * 1000
    const renewed = proof(ca, key, later - 60_000)
    expect(verify(old.body, ca.publicB64).ok).toBe(true)
    expect(verify(renewed.body, ca.publicB64, later).ok).toBe(true)
    const replay = verify(old.body, ca.publicB64, later)
    expect(replay.ok).toBe(false)
    expect(replay.message).toMatch(/not valid at the PR update time/)
  })

  it('rejects an expired cert, a not-yet-valid cert, another CA, and a cert for another key', () => {
    const ca = generateKeyPair()
    const key = generateKeyPair()
    const good = proof(ca, key)
    expect(verify(good.body, ca.publicB64, T0 + (CERT_TTL_SECONDS + 1) * 1000).ok).toBe(false)
    expect(verify(good.body, ca.publicB64, T0 - 5000).ok).toBe(false)
    expect(verify(good.body, generateKeyPair().publicB64).message).toMatch(/not signed by the trust anchor/)
    // cert certifies another key; the head is signed by ours
    const other = generateKeyPair()
    const forged = issueCert({ caPem: ca.privatePem, repo, cid, pub: other.publicB64, now: T0 })
    const block = good.body.replace(/<!-- sdlc:attest v1 ([A-Za-z0-9_-]+) -->/, (_m, p) => {
      const value = JSON.parse(Buffer.from(p, 'base64url').toString())
      return `<!-- sdlc:attest v1 ${Buffer.from(JSON.stringify({ ...value, cert: forged })).toString('base64url')} -->`
    })
    expect(verify(block, ca.publicB64).message).toMatch(/head signature invalid/)
  })
})
