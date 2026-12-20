// Passkey merge grant v2 (batch): format, parsing and verification (S3.1b). node:crypto only.
// The verifier trusts nothing about transport: the WebAuthn signature is the authority.
import { createHash, createPublicKey, verify as cryptoVerify, timingSafeEqual } from 'node:crypto';

export const GRANT_PREFIX = 'sdlc-grant-v2';
export const ALLOWED_REPOS = Object.freeze(['JamesMillerBlog/agent-tools', 'JamesMillerBlog/blog']);
export const MAX_ENTRIES = 10;
export const MAX_INPUT_BYTES = 8192;
export const MAX_GRANT_LIFETIME_MS = 24 * 60 * 60 * 1000;

const FIELDS = ['exp', 'credId', 'authenticatorData', 'clientDataJSON', 'signature'];
const SHA40 = /^[0-9a-f]{40}$/;
const B64URL = /^[A-Za-z0-9_-]*$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

const sha256 = data => createHash('sha256').update(data).digest();
const fail = (reason, detail) => ({ valid: false, reason, detail });

function decodeB64u(s) {
  if (typeof s !== 'string' || !B64URL.test(s) || s.length % 4 === 1) return null;
  const buf = Buffer.from(s, 'base64url');
  return buf.toString('base64url') === s ? buf : null;
}

// base64url(SHA-256(UTF-8 "sdlc-grant-v2\n<exp ISO>\n" + entries as "<repo>#<pr>@<sha>" joined by "\n"))
export function buildChallenge(entries, exp) {
  const body = entries.map(e => `${e.repo}#${e.pr}@${e.sha}`).join('\n');
  return sha256(Buffer.from(`${GRANT_PREFIX}\n${exp}\n${body}`, 'utf8')).toString('base64url');
}

// Canonical order: repo, then pr (numeric).
const compareEntries = (a, b) => (a.repo < b.repo ? -1 : a.repo > b.repo ? 1 : a.pr - b.pr);

// grant: {exp, entries, credId, authenticatorData, clientDataJSON, signature} -> one grant line.
export function encodeGrant(grant) {
  const out = {};
  for (const f of [...FIELDS.slice(0, 1), 'entries', ...FIELDS.slice(1)]) out[f] = grant[f];
  return `${GRANT_PREFIX} ${Buffer.from(JSON.stringify(out), 'utf8').toString('base64url')}`;
}

function checkEntries(list) {
  if (!Array.isArray(list) || list.length === 0) return { reason: 'malformed', detail: 'entries must be a non-empty array' };
  if (list.length > MAX_ENTRIES) return { reason: 'too_many_entries', detail: `at most ${MAX_ENTRIES} entries` };
  const entries = [];
  for (const e of list) {
    if (!e || typeof e !== 'object' || Array.isArray(e)) return { reason: 'malformed', detail: 'entry is not an object' };
    if (!ALLOWED_REPOS.includes(e.repo)) return { reason: 'malformed', detail: 'entry repo is not an allowed repository' };
    if (!Number.isSafeInteger(e.pr) || e.pr < 1) return { reason: 'malformed', detail: 'entry pr must be a positive integer' };
    if (typeof e.sha !== 'string' || !SHA40.test(e.sha)) return { reason: 'malformed', detail: 'entry sha must be 40 lowercase hex' };
    entries.push({ repo: e.repo, pr: e.pr, sha: e.sha });
  }
  for (let i = 1; i < entries.length; i++) {
    const c = compareEntries(entries[i - 1], entries[i]);
    if (c === 0) return { reason: 'duplicate_entries', detail: 'duplicate repo#pr entry' };
    if (c > 0) return { reason: 'unsorted_entries', detail: 'entries must be sorted by repo, then pr' };
  }
  return { entries };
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
    if (typeof obj[f] !== 'string' || obj[f] === '') return { ok: false, reason: 'malformed', detail: `field ${f} missing or wrong type` };
  }
  const checked = checkEntries(obj.entries);
  if (!checked.entries) return { ok: false, reason: checked.reason, detail: checked.detail };
  const grant = { exp: obj.exp, entries: checked.entries };
  for (const f of FIELDS.slice(1)) grant[f] = obj[f];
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

// verify(line, credential, {repo, pr, head, now}) -> {valid:true, grant} | {valid:false, reason, detail}
// Valid only if (repo, pr, head) is one entry of the signed list AND the signature covers the whole list.
export function verify(line, credential, { repo, pr, head, now } = {}) {
  return verifyGrant({ input: line, credential, expected: { repo, pr, sha: head }, now });
}

// Same as verify, object form. `now` (Date | ms | ISO string) is REQUIRED and is the only time source.
export function verifyGrant({ input, credential, expected, now } = {}) {
  const nowMs = now === undefined ? null : toMs(now);
  if (nowMs === null) throw new TypeError('verify requires an injected clock: now (Date, ms or ISO string)');
  if (!expected || typeof expected.repo !== 'string' || typeof expected.sha !== 'string' || !Number.isSafeInteger(Number(expected.pr))) {
    throw new TypeError('verify requires {repo, pr, head}');
  }
  const parsed = parseGrantLine(input);
  if (!parsed.ok) return fail(parsed.reason, parsed.detail);
  const g = parsed.grant;

  const inRepo = g.entries.filter(e => e.repo === expected.repo);
  if (!inRepo.length) return fail('repo_mismatch', 'no grant entry for this repository');
  const inPr = inRepo.find(e => e.pr === Number(expected.pr));
  if (!inPr) return fail('pr_mismatch', 'pull request is not in the grant');
  if (inPr.sha !== expected.sha.toLowerCase()) return fail('sha_mismatch', 'grant is not for the current head commit');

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
  try { sigOk = cryptoVerify('sha256', Buffer.concat([authData, sha256(clientDataBytes)]), loaded.key, sig); } catch { sigOk = false; }
  if (!sigOk) return fail('bad_signature', 'ES256 signature does not verify against the registered key');

  let cd;
  try { cd = JSON.parse(clientDataBytes.toString('utf8')); } catch { return fail('malformed', 'clientDataJSON is not JSON'); }
  if (!cd || typeof cd !== 'object') return fail('malformed', 'clientDataJSON is not an object');
  if (cd.type !== 'webauthn.get') return fail('bad_type', 'clientData type is not webauthn.get');
  if (cd.crossOrigin === true) return fail('cross_origin', 'assertion was made in a cross-origin context');
  if (cd.origin !== credential.origin) return fail('origin_mismatch', 'clientData origin is not the registered origin');
  const want = Buffer.from(buildChallenge(g.entries, g.exp), 'utf8');
  const got = Buffer.from(typeof cd.challenge === 'string' ? cd.challenge : '', 'utf8');
  if (got.length !== want.length || !timingSafeEqual(got, want)) return fail('challenge_mismatch', 'signed challenge does not match the entry list and exp');

  if (typeof credential.rpId !== 'string' || !authData.subarray(0, 32).equals(sha256(Buffer.from(credential.rpId, 'utf8')))) {
    return fail('rpid_hash_mismatch', 'authenticatorData rpIdHash is not the registered rpId');
  }
  const flags = authData[32];
  if (!(flags & 0x01)) return fail('user_not_present', 'UP flag not set');
  if (!(flags & 0x04)) return fail('user_not_verified', 'UV flag not set');
  // Signature counter (authData[33..36]) is deliberately ignored: synced passkeys report 0.
  return { valid: true, grant: g };
}
