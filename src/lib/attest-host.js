// @ts-check
import { issueCert, generateKeyPair, CERT_TTL_SECONDS } from './attest.js'

export const CA_SERVICE = 'sdlc-attest-ca'
export const CA_ACCOUNT = 'JamesMillerBlog'
const SECURITY = '/usr/bin/security'
/** Renew automatically (watcher, restart) once less than this much validity remains; explicit refresh-token always renews. */
export const RENEW_MARGIN_SECONDS = 4 * 60 * 60
if (RENEW_MARGIN_SECONDS >= CERT_TTL_SECONDS) throw new Error('renewal margin must be shorter than the cert lifetime')

/**
 * Runs inside the container as `agent` (docker exec ... node -e). Writes the ephemeral private key
 * to tmpfs 0600 and prints ONLY the public key (base64 SPKI). The key never reaches argv or logs.
 */
export const KEYGEN_SCRIPT = [
  "const c=require('crypto'),f=require('fs')",
  "const k=c.generateKeyPairSync('ed25519')",
  "const pub=k.publicKey.export({type:'spki',format:'der'}).toString('base64')",
  "f.writeFileSync('/run/sdlc/attest.key',k.privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600,flag:'w'})",
  "f.writeFileSync('/run/sdlc/attest.pub',pub,{mode:0o644})",
  'process.stdout.write(pub)',
].join(';')

/** @typedef {(command: string, args: string[], input?: string) => Promise<string>} Execute */

/** security prints hex when the secret is not plain text (as for a multiline PEM stored with -X).
 * @param {string} raw */
function pemFromKeychain(raw) {
  const value = raw.trim()
  return /^(?:[0-9a-f]{2})+$/i.test(value) ? Buffer.from(value, 'hex').toString('utf8') : value
}

/** @param {Execute} execute @returns {Promise<string>} CA private PEM, held in memory only */
async function readCaPem(execute) {
  return pemFromKeychain(await execute(SECURITY, ['find-generic-password', '-s', CA_SERVICE, '-a', CA_ACCOUNT, '-w']))
}

/**
 * One-time host setup. Generates the CA key straight into the Keychain (PEM via `security -i` stdin,
 * never argv or a file) and returns only the public key. Refuses to overwrite an existing CA.
 * @param {Execute} execute
 */
export async function initCa(execute) {
  let exists = true
  try { await execute(SECURITY, ['find-generic-password', '-s', CA_SERVICE, '-a', CA_ACCOUNT]) } catch { exists = false }
  if (exists) throw new Error('A CA key already exists in the Keychain; refusing to overwrite (use `sdlc attest pub`)')
  const pair = generateKeyPair()
  await execute(SECURITY, ['-i'], `add-generic-password -s ${CA_SERVICE} -a ${CA_ACCOUNT} -X ${Buffer.from(pair.privatePem).toString('hex')}\n`)
  return pair.publicB64
}

/** Public half of the Keychain CA key (what rules/attest-ca.pub must contain).
 * @param {Execute} execute */
export async function caPublic(execute) {
  const { createPrivateKey } = await import('node:crypto')
  const { publicB64 } = await import('./attest.js')
  return publicB64(createPrivateKey(await readCaPem(execute)))
}

/**
 * Host recipe step: have the container make its own ephemeral key, certify the public key with the CA,
 * put the certificate in the container's tmpfs. Best effort: with no CA the container simply cannot
 * attest and the gate fails its PRs (fail closed at the gate, not at container creation).
 * @param {{execute: Execute, id: string, repo: string, now?: number, secretWrite: string, generate?: boolean}} input
 * @returns {Promise<{issued: boolean, reason?: string, exp?: number}>}
 */
export async function provisionAttestation({ execute, id, repo, now = Date.now(), secretWrite, generate = true }) {
  let caPem
  try { caPem = await readCaPem(execute) } catch { return { issued: false, reason: 'no attestation CA key in the Keychain (run sdlc attest ca-init); PRs from this container will fail the gate' } }
  try {
    const pub = (generate
      ? await execute('docker', ['exec', '--user', 'agent', id, 'node', '-e', KEYGEN_SCRIPT])
      : await execute('docker', ['exec', '--user', 'agent', id, 'cat', '/run/sdlc/attest.pub'])).trim()
    const cert = issueCert({ caPem, repo, cid: id, pub, now })
    await execute('docker', ['exec', '-i', id, 'sh', '-c', secretWrite, 'write-secret', 'attest.cert'], JSON.stringify(cert))
    return { issued: true, exp: cert.exp }
  } catch {
    return { issued: false, reason: 'could not provision container attestation; PRs from this container will fail the gate' }
  }
}

/**
 * Pure renewal decision from the cert currently in the container (public data).
 * Renews when absent, malformed, for another container or repo, not yet valid, expired, or when
 * remaining validity is below the margin (remaining === margin does not renew; one second less does).
 * @param {unknown} cert @param {{id: string, repo: string, now: number, margin?: number}} subject
 * @returns {{renew: boolean, reason: string}}
 */
export function renewalDecision(cert, { id, repo, now, margin = RENEW_MARGIN_SECONDS }) {
  const c = /** @type {Record<string, unknown> | null} */ (cert && typeof cert === 'object' ? cert : null)
  if (!c || !Number.isSafeInteger(c.nbf) || !Number.isSafeInteger(c.exp)) return { renew: true, reason: 'no readable certificate' }
  if (c.cid !== id || c.repo !== repo) return { renew: true, reason: 'certificate is for another container or repository' }
  const nowSeconds = Math.floor(now / 1000)
  const nbf = /** @type {number} */ (c.nbf)
  const exp = /** @type {number} */ (c.exp)
  if (nowSeconds < nbf) return { renew: true, reason: 'certificate not yet valid' }
  if (nowSeconds >= exp) return { renew: true, reason: 'certificate expired' }
  if (exp - nowSeconds < margin) return { renew: true, reason: 'certificate near expiry' }
  return { renew: false, reason: 'certificate valid' }
}

/**
 * Renew the container certificate for the container's EXISTING key (public half only crosses; the
 * private key stays in /run/sdlc). If the key is gone (container restart clears tmpfs) a new key is
 * made inside the container first. The CA is read only when a renewal is due. The new cert replaces
 * the old one through `secretWrite` (tmp file + mv, mode 0600), so a failure never leaves a partial cert.
 * Never throws: failures come back as {error} with a fixed, non-secret message.
 * @param {{execute: Execute, id: string, repo: string, now?: number, secretWrite: string, force?: boolean, margin?: number}} input
 * @returns {Promise<{renewed: boolean, reason: string, exp?: number, error?: string}>}
 */
export async function renewAttestation({ execute, id, repo, now = Date.now(), secretWrite, force = false, margin = RENEW_MARGIN_SECONDS }) {
  let hasKey = true
  try { await execute('docker', ['exec', '--user', 'agent', id, 'test', '-s', '/run/sdlc/attest.key']) } catch { hasKey = false }
  let reason = 'explicit refresh'
  if (!force && hasKey) {
    let cert = null
    try { cert = JSON.parse(await execute('docker', ['exec', '--user', 'agent', id, 'cat', '/run/sdlc/attest.cert'])) } catch { cert = null }
    const decision = renewalDecision(cert, { id, repo, now, margin })
    if (!decision.renew) return { renewed: false, reason: decision.reason }
    reason = decision.reason
  }
  if (!hasKey) reason = 'attestation key missing; generated a new one'
  const result = await provisionAttestation({ execute, id, repo, now, secretWrite, generate: !hasKey })
  return result.issued ? { renewed: true, reason, exp: result.exp } : { renewed: false, reason, error: result.reason ?? 'attestation renewal failed' }
}
