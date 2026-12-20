// @ts-check
import { describe, expect, it, vi } from 'vitest'
import { generateKeyPair, issueCert, verifyAttestation, createAttestation, APP_LOGIN } from '../src/lib/attest.js'
import { initCa, caPublic, provisionAttestation, KEYGEN_SCRIPT } from '../src/lib/attest-host.js'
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
