// @ts-check
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto'
import { readFile } from 'node:fs/promises'

/**
 * Container attestation (JAM-355). Three Ed25519 keys, two trust hops:
 *
 *   trust anchor (CA public key, rules/attest-ca.pub, baked into the pinned gate image)
 *     -> signs a short-lived CERT binding a per-container ephemeral public key, repo and expiry
 *        (host recipe only: the CA private key lives in the host Keychain, never in a container)
 *       -> the ephemeral key signs the head SHA of the PR (inside the container, in `sdlc pr`)
 *
 * The attestation is a PR-body block: `<!-- sdlc:attest v1 BASE64URL(JSON) -->`. The gate verifies
 * the chain, the repo, the head SHA, the PR author and the time window. See docs/attestation.md.
 */

export const APP_LOGIN = 'agent-sdlc-tools[bot]'
export const CERT_TTL_SECONDS = 12 * 60 * 60
export const BLOCK = /<!-- sdlc:attest v1 ([A-Za-z0-9_-]+) -->/g
const ANCHOR_URL = new URL('../../rules/attest-ca.pub', import.meta.url)

/** @param {string} repo @param {string} cid @param {string} pub @param {number} nbf @param {number} exp */
export function certMessage(repo, cid, pub, nbf, exp) {
  return Buffer.from(`sdlc-attest-cert-v1\nrepo=${repo}\ncid=${cid}\npub=${pub}\nnbf=${nbf}\nexp=${exp}\n`)
}

/** @param {string} repo @param {string} head @param {string} cid */
export function headMessage(repo, head, cid) {
  return Buffer.from(`sdlc-attest-head-v1\nrepo=${repo}\nhead=${head}\ncid=${cid}\n`)
}

/** Raw public key as base64 SPKI DER (what certs and anchors carry).
 * @param {import('node:crypto').KeyObject} key */
export function publicB64(key) { return createPublicKey(key).export({ type: 'spki', format: 'der' }).toString('base64') }

/** @param {string} b64 */
function publicFromB64(b64) {
  const key = createPublicKey({ key: Buffer.from(b64, 'base64'), format: 'der', type: 'spki' })
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('not ed25519')
  return key
}

/** New Ed25519 key pair; private key as PEM string, public as base64 SPKI. */
export function generateKeyPair() {
  const { privateKey } = generateKeyPairSync('ed25519')
  return { privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), publicB64: publicB64(privateKey) }
}

/**
 * Host-only: the CA certifies one container key. CA PEM never leaves this call.
 * @param {{caPem: string, repo: string, cid: string, pub: string, now: number, ttl?: number}} input
 */
export function issueCert({ caPem, repo, cid, pub, now, ttl = CERT_TTL_SECONDS }) {
  if (!/^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_.-]+$/.test(repo) || !/^[a-f0-9]{64}$/.test(cid)) throw new Error('bad cert subject')
  publicFromB64(pub)
  const nbf = Math.floor(now / 1000)
  const exp = nbf + ttl
  const key = createPrivateKey(caPem)
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('CA key must be ed25519')
  return { v: 1, repo, cid, pub, nbf, exp, sig: sign(null, certMessage(repo, cid, pub, nbf, exp), key).toString('base64') }
}

/**
 * Container-only: sign the head SHA and return the PR-body block.
 * @param {{keyPem: string, cert: ReturnType<typeof issueCert>, repo: string, head: string}} input
 */
export function createAttestation({ keyPem, cert, repo, head }) {
  if (!/^[0-9a-f]{40,64}$/.test(head)) throw new Error('bad head sha')
  const key = createPrivateKey(keyPem)
  const sig = sign(null, headMessage(repo, head, cert.cid), key).toString('base64')
  if (cert.repo !== repo || publicB64(key) !== cert.pub) throw new Error('certificate does not match this key and repository')
  const payload = Buffer.from(JSON.stringify({ v: 1, repo, head, cid: cert.cid, cert, sig })).toString('base64url')
  return `<!-- sdlc:attest v1 ${payload} -->`
}

/** @returns {Promise<string>} CA public key (base64 SPKI) from the image, '' when absent. */
export async function loadAnchor(url = ANCHOR_URL) {
  try { return (await readFile(url, 'utf8')).trim() } catch { return '' }
}

/**
 * Gate verification. Fail closed with a reason that never echoes attacker text.
 * @param {{body: string, repo: string, head: string, author: string, at: number, anchor: string}} input
 *   `at` is the trusted time reference: GitHub-set pull_request.updated_at in ms.
 * @returns {{ok: boolean, message: string}}
 */
export function verifyAttestation({ body, repo, head, author, at, anchor }) {
  const fail = (/** @type {string} */ message) => ({ ok: false, message })
  if (author !== APP_LOGIN) return fail(`PR author must be ${APP_LOGIN}; host-made PRs fail`)
  if (!anchor) return fail('attestation trust anchor (rules/attest-ca.pub) is missing from the gate image; failing closed')
  const blocks = [...body.matchAll(BLOCK)]
  if (!blocks.length) return fail('no container attestation block; open the PR from a recipe container with sdlc pr')
  let lastProblem = 'attestation invalid'
  for (const [, payload] of blocks.reverse()) {
    try {
      const value = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
      const cert = value?.cert
      if (value?.v !== 1 || cert?.v !== 1) throw new Error('unsupported version')
      if (value.repo !== repo || cert.repo !== repo) throw new Error('repository mismatch')
      if (value.head !== head) throw new Error('attestation is for a different head commit; re-run sdlc pr attest in the container')
      if (value.cid !== cert.cid || typeof cert.cid !== 'string') throw new Error('container mismatch')
      if (!Number.isSafeInteger(cert.nbf) || !Number.isSafeInteger(cert.exp)) throw new Error('bad certificate times')
      if (!verify(null, certMessage(cert.repo, cert.cid, cert.pub, cert.nbf, cert.exp), publicFromB64(anchor), Buffer.from(cert.sig, 'base64'))) throw new Error('certificate not signed by the trust anchor')
      if (at < cert.nbf * 1000 || at > cert.exp * 1000) throw new Error('certificate not valid at the PR update time')
      if (!verify(null, headMessage(repo, head, cert.cid), publicFromB64(cert.pub), Buffer.from(value.sig, 'base64'))) throw new Error('head signature invalid')
      return { ok: true, message: `head ${head.slice(0, 12)} attested by container ${cert.cid.slice(0, 12)}` }
    } catch (error) {
      lastProblem = error instanceof Error && /^[a-z]/.test(error.message) && error.message.length < 120 && !/JSON|Unexpected|ASN|asn1|DECODER|unsupported/i.test(error.message.slice(0, 40)) ? error.message : 'attestation malformed'
    }
  }
  return fail(lastProblem)
}
