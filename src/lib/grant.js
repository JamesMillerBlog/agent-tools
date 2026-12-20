// Passkey merge grant: format, parsing and verification (S3.1). node:crypto only.
// The verifier trusts nothing about transport: the WebAuthn signature is the authority.
import { createHash, createPublicKey, verify, timingSafeEqual } from 'node:crypto';

export const GRANT_PREFIX = 'sdlc-grant-v1';
export const MAX_INPUT_BYTES = 8192;
export const MAX_GRANT_LIFETIME_MS = 24 * 60 * 60 * 1000;

const FIELDS = ['repo', 'pr', 'sha', 'exp', 'credId', 'authenticatorData', 'clientDataJSON', 'signature'];
const B64URL = /^[A-Za-z0-9_-]*$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

const sha256 = data => createHash('sha256').update(data).digest();
const fail = (reason, detail) => ({ valid: false, reason, detail });

function decodeB64u(s) {
  if (typeof s !== 'string' || !B64URL.test(s) || s.length % 4 === 1) return null;
  const buf = Buffer.from(s, 'base64url');
  return buf.toString('base64url') === s ? buf : null;
}

// base64url(SHA-256(UTF-8 "sdlc-grant-v1\n<repo>\n<pr>\n<sha>\n<exp>"))
export function buildChallenge({ repo, pr, sha, exp }) {
  return sha256(Buffer.from(`${GRANT_PREFIX}\n${repo}\n${pr}\n${sha}\n${exp}`, 'utf8')).toString('base64url');
}

// Returns {ok:true, grant} or {ok:false, reason, detail}. Size is checked before any decoding or JSON parse.
export function parseGrantLine(input) {
  if (typeof input !== 'string') return { ok: false, reason: 'malformed', detail: 'input is not a string' };
  if (Buffer.byteLength(input, 'utf8') > MAX_INPUT_BYTES) {
    return { ok: false, reason: 'input_too_large', detail: `input exceeds ${MAX_INPUT_BYTES} bytes` };
  }
  const line = input.trim();
  const sp = line.indexOf(' ');
  if (sp < 0 || line.slice(0, sp) !== GRANT_PREFIX) return { ok: false, reason: 'malformed', detail: `expected "${GRANT_PREFIX} <payload>"` };
  const raw = decodeB64u(line.slice(sp + 1));
  if (!raw) return { ok: false, reason: 'malformed', detail: 'payload is not base64url' };
  let obj;
  try { obj = JSON.parse(raw.toString('utf8')); } catch { return { ok: false, reason: 'malformed', detail: 'payload is not JSON' }; }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { ok: false, reason: 'malformed', detail: 'payload is not an object' };
  for (const f of FIELDS) {
    const t = typeof obj[f];
    if (f === 'pr' ? !Number.isSafeInteger(obj[f]) : t !== 'string' || obj[f] === '') {
      return { ok: false, reason: 'malformed', detail: `field ${f} missing or wrong type` };
    }
  }
  const grant = {};
  for (const f of FIELDS) grant[f] = obj[f];
  return { ok: true, grant };
}

function toMs(now) {
  const ms = now instanceof Date ? now.getTime() : typeof now === 'number' ? now : Date.parse(now);
  return Number.isFinite(ms) ? ms : null;
}

function loadKey(credential) {
  const jwk = credential?.publicKeyJwk;
  if (!jwk || typeof jwk !== 'object') return { reason: 'unknown_key', detail: 'credential has no publicKeyJwk' };
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256' || (jwk.alg !== undefined && jwk.alg !== 'ES256') || jwk.d !== undefined) {
    return { reason: 'unsupported_key', detail: 'public key must be a public EC P-256 (ES256) JWK' };
  }
  try { return { key: createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y }, format: 'jwk' }) }; }
  catch { return { reason: 'unsupported_key', detail: 'public key JWK is not a valid P-256 point' }; }
}

// verifyGrant({input, credential, expected:{repo,pr,sha}, now}) -> {valid:true, grant} | {valid:false, reason, detail}
// `now` (Date | ms | ISO string) is REQUIRED and is the only time source.
export function verifyGrant({ input, credential, expected, now } = {}) {
  const nowMs = now === undefined ? null : toMs(now);
  if (nowMs === null) throw new TypeError('verifyGrant requires an injected clock: now (Date, ms or ISO string)');
  if (!expected || typeof expected.repo !== 'string' || typeof expected.sha !== 'string' || !Number.isSafeInteger(Number(expected.pr))) {
    throw new TypeError('verifyGrant requires expected {repo, pr, sha}');
  }
  const parsed = parseGrantLine(input);
  if (!parsed.ok) return fail(parsed.reason, parsed.detail);
  const g = parsed.grant;

  if (g.repo.toLowerCase() !== expected.repo.toLowerCase()) return fail('repo_mismatch', 'grant is for a different repository');
  if (g.pr !== Number(expected.pr)) return fail('pr_mismatch', 'grant is for a different pull request');
  if (g.sha.toLowerCase() !== expected.sha.toLowerCase()) return fail('sha_mismatch', 'grant is not for the current head commit');

  if (!ISO.test(g.exp) || !Number.isFinite(Date.parse(g.exp))) return fail('malformed', 'exp is not an ISO timestamp');
  const expMs = Date.parse(g.exp);
  if (expMs <= nowMs) return fail('expired', 'grant has expired');
  if (expMs - nowMs > MAX_GRANT_LIFETIME_MS) return fail('exp_too_far', 'grant expiry is more than 24h ahead');

  if (!credential || typeof credential !== 'object') return fail('unknown_key', 'no credential configured');
  if (g.credId !== credential.credentialId) return fail('credential_id_mismatch', 'grant credential id is not the registered one');
  const loaded = loadKey(credential);
  if (!loaded.key) return fail(loaded.reason, loaded.detail);

  const authData = decodeB64u(g.authenticatorData);
  const clientDataBytes = decodeB64u(g.clientDataJSON);
  const sig = decodeB64u(g.signature);
  if (!authData || !clientDataBytes || !sig) return fail('malformed', 'authenticatorData, clientDataJSON or signature is not base64url');
  if (authData.length < 37) return fail('malformed', 'authenticatorData too short');

  // Signature first: nothing inside authData or clientData is believed until it verifies.
  let sigOk = false;
  try { sigOk = verify('sha256', Buffer.concat([authData, sha256(clientDataBytes)]), loaded.key, sig); } catch { sigOk = false; }
  if (!sigOk) return fail('bad_signature', 'ES256 signature does not verify against the registered key');

  let cd;
  try { cd = JSON.parse(clientDataBytes.toString('utf8')); } catch { return fail('malformed', 'clientDataJSON is not JSON'); }
  if (!cd || typeof cd !== 'object') return fail('malformed', 'clientDataJSON is not an object');
  if (cd.type !== 'webauthn.get') return fail('bad_type', 'clientData type is not webauthn.get');
  if (cd.crossOrigin === true) return fail('cross_origin', 'assertion was made in a cross-origin context');
  if (cd.origin !== credential.origin) return fail('origin_mismatch', 'clientData origin is not the registered origin');
  const want = Buffer.from(buildChallenge({ repo: expected.repo, pr: Number(expected.pr), sha: expected.sha, exp: g.exp }), 'utf8');
  const got = Buffer.from(typeof cd.challenge === 'string' ? cd.challenge : '', 'utf8');
  if (got.length !== want.length || !timingSafeEqual(got, want)) return fail('challenge_mismatch', 'signed challenge does not match repo/pr/sha/exp');

  if (typeof credential.rpId !== 'string' || !authData.subarray(0, 32).equals(sha256(Buffer.from(credential.rpId, 'utf8')))) {
    return fail('rpid_hash_mismatch', 'authenticatorData rpIdHash is not the registered rpId');
  }
  const flags = authData[32];
  if (!(flags & 0x01)) return fail('user_not_present', 'UP flag not set');
  if (!(flags & 0x04)) return fail('user_not_verified', 'UV flag not set');
  // Signature counter (authData[33..36]) is deliberately ignored: synced passkeys report 0.
  return { valid: true, grant: g };
}
