// Restricted-files grant v1 (JAM-428): format, parsing, matching and verification.
// A passkey-signed grant bound to the EXACT changed locked files and their Git blob
// SHAs at the PR head. Any post-signing edit, added/removed locked file, expiry,
// wrong repo/PR/head or fork PR voids it. node:crypto only, no I/O.
//
// The locked-file list is NEVER duplicated here: findChangedRestrictedFiles reuses
// matchProtected from src/lib/protected.js (`.sdlc/protected-paths` semantics), and
// the canonical JSON is shared with src/lib/contract-format.js. Callers read
// `.sdlc/protected-paths` from the trusted base commit / default branch, never from
// the PR checkout (see bin/grant-valid.mjs, bin/merge-pr.mjs, src/commands/ci.js).
import { createHash, createPublicKey, verify as cryptoVerify, timingSafeEqual } from 'node:crypto';
import { canonicalContract } from './contract-format.js';
import { matchProtected } from './protected.js';

export const RESTRICTED_GRANT_PREFIX = 'sdlc-restricted-grant-v1';
export const KIND = 'restricted-files';
export const MAX_RESTRICTED_FILES = 64;
export const MAX_INPUT_BYTES = 16 * 1024;
export const MAX_GRANT_LIFETIME_MS = 24 * 60 * 60 * 1000;
export const FILE_STATUSES = Object.freeze(['added', 'modified', 'removed', 'renamed', 'copied']);
export const MAX_GRANT_LINES_PER_COMMENT = 5;

const BASE_FIELDS = ['kind', 'repo', 'pr', 'head', 'files', 'exp'];
const PROOF_FIELDS = ['credId', 'authenticatorData', 'clientDataJSON', 'signature'];
const ALL_FIELDS = [...BASE_FIELDS, ...PROOF_FIELDS];
const SHA40 = /^[0-9a-f]{40}$/;
const B64URL = /^[A-Za-z0-9_-]*$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
// UTF-16 code-unit order (never localeCompare), matching Array.prototype.sort().
const compareUtf16 = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

const sha256 = (data) => createHash('sha256').update(data).digest();
const fail = (reason, detail) => ({ valid: false, reason, detail });

function decodeB64u(s) {
  if (typeof s !== 'string' || !B64URL.test(s) || s.length % 4 === 1) return null;
  const buf = Buffer.from(s, 'base64url');
  return buf.toString('base64url') === s ? buf : null;
}

// A literal repo-relative path; globs are never valid inside a signed file list.
const literalPath = (p) =>
  typeof p === 'string' &&
  p.length > 0 &&
  p.length <= 512 &&
  !p.includes('\\') &&
  !/[*?]/.test(p) &&
  !p.startsWith('/') &&
  p.split('/').every((part) => part && part !== '.' && part !== '..');

/**
 * The canonical signed payload fields of a restricted-files grant.
 * @param {{kind?:string, repo?:string, pr?:number, head?:string, files?:Array<{path:string,sha:string,status:string}>, exp?:string}} grant
 */
export function restrictedGrantBase(grant) {
  return {
    kind: KIND,
    repo: grant.repo,
    pr: grant.pr,
    head: grant.head,
    files: grant.files,
    exp: grant.exp,
  };
}

/**
 * base64url(SHA-256(UTF-8 "sdlc-restricted-grant-v1\n" + canonical JSON of the base
 * payload)). The batch page vendors this computation byte-for-byte (WebCrypto); any
 * change here must be mirrored in grant-page-src/grant.js.
 * @param {{repo:string, pr:number, head:string, files:Array<{path:string,sha:string,status:string}>, exp:string}} base
 */
export function restrictedGrantChallenge(base) {
  const text = `${RESTRICTED_GRANT_PREFIX}\n${canonicalContract(restrictedGrantBase(base))}`;
  return sha256(Buffer.from(text, 'utf8')).toString('base64url');
}

/**
 * grant: {kind, repo, pr, head, files, exp, credId, authenticatorData, clientDataJSON,
 * signature} -> one `sdlc-restricted-grant-v1 <base64url>` line.
 * @param {Record<string, unknown>} grant
 */
export function encodeRestrictedGrant(grant) {
  const out = {};
  for (const f of ALL_FIELDS) out[f] = grant[f];
  return `${RESTRICTED_GRANT_PREFIX} ${Buffer.from(JSON.stringify(out), 'utf8').toString('base64url')}`;
}

/**
 * Validate the signed file list: 1..64 entries, each exactly {path, sha, status},
 * strictly sorted by path (UTF-16), no duplicates, literal paths only, status in
 * added|modified|removed|renamed|copied, sha a 40-hex lowercase Git blob SHA — or
 * exactly "deleted" when (and only when) the status is "removed".
 * @param {unknown} list
 * @returns {{files: Array<{path:string, sha:string, status:string}>} | {reason: string, detail: string}}
 */
export function checkRestrictedFiles(list) {
  if (!Array.isArray(list) || list.length === 0)
    return { reason: 'malformed', detail: 'files must be a non-empty array' };
  if (list.length > MAX_RESTRICTED_FILES)
    return { reason: 'too_many_files', detail: `at most ${MAX_RESTRICTED_FILES} files` };
  const files = [];
  for (const e of list) {
    if (
      !e ||
      typeof e !== 'object' ||
      Array.isArray(e) ||
      Object.keys(e).sort().join(',') !== ['path', 'sha', 'status'].join(',')
    ) {
      return { reason: 'malformed', detail: 'file entry must be exactly {path, sha, status}' };
    }
    if (!literalPath(e.path))
      return { reason: 'malformed', detail: 'file path must be a literal repo-relative path' };
    if (!FILE_STATUSES.includes(e.status))
      return {
        reason: 'malformed',
        detail: `file status must be one of ${FILE_STATUSES.join('|')}`,
      };
    if (e.status === 'removed' ? e.sha !== 'deleted' : !SHA40.test(e.sha)) {
      return {
        reason: 'malformed',
        detail: 'sha must be a 40-hex lowercase Git blob SHA, or "deleted" for removals',
      };
    }
    files.push({ path: e.path, sha: e.sha, status: e.status });
  }
  for (let i = 1; i < files.length; i++) {
    const c = compareUtf16(files[i - 1].path, files[i].path);
    if (c === 0) return { reason: 'duplicate_files', detail: 'duplicate file path' };
    if (c > 0) return { reason: 'unsorted_files', detail: 'files must be sorted by path' };
  }
  return { files };
}

/**
 * Parse one `sdlc-restricted-grant-v1 <payload>` line. Size is checked before any
 * decoding or JSON parse. Returns {ok:true, grant} or {ok:false, reason, detail}.
 * @param {string} input
 */
export function parseRestrictedGrantLine(input) {
  if (typeof input !== 'string')
    return { ok: false, reason: 'malformed', detail: 'input is not a string' };
  if (Buffer.byteLength(input, 'utf8') > MAX_INPUT_BYTES) {
    return {
      ok: false,
      reason: 'input_too_large',
      detail: `input exceeds ${MAX_INPUT_BYTES} bytes`,
    };
  }
  const line = input.trim();
  const sp = line.indexOf(' ');
  if (sp < 0 || line.slice(0, sp) !== RESTRICTED_GRANT_PREFIX)
    return {
      ok: false,
      reason: 'malformed',
      detail: `expected "${RESTRICTED_GRANT_PREFIX} <payload>"`,
    };
  const raw = decodeB64u(line.slice(sp + 1));
  if (!raw) return { ok: false, reason: 'malformed', detail: 'payload is not base64url' };
  let obj;
  try {
    obj = JSON.parse(raw.toString('utf8'));
  } catch {
    return { ok: false, reason: 'malformed', detail: 'payload is not JSON' };
  }
  if (
    !obj ||
    typeof obj !== 'object' ||
    Array.isArray(obj) ||
    Object.keys(obj).sort().join(',') !== [...ALL_FIELDS].sort().join(',')
  ) {
    return { ok: false, reason: 'malformed', detail: 'payload fields missing or unexpected' };
  }
  if (obj.kind !== KIND)
    return { ok: false, reason: 'malformed', detail: `kind must be "${KIND}"` };
  if (typeof obj.repo !== 'string' || !REPO_RE.test(obj.repo))
    return { ok: false, reason: 'malformed', detail: 'repo must be owner/name' };
  if (!Number.isSafeInteger(obj.pr) || obj.pr < 1)
    return { ok: false, reason: 'malformed', detail: 'pr must be a positive integer' };
  if (typeof obj.head !== 'string' || !SHA40.test(obj.head))
    return { ok: false, reason: 'malformed', detail: 'head must be 40 lowercase hex' };
  const checked = checkRestrictedFiles(obj.files);
  if (!checked.files) return { ok: false, reason: checked.reason, detail: checked.detail };
  if (typeof obj.exp !== 'string' || !ISO.test(obj.exp) || !Number.isFinite(Date.parse(obj.exp))) {
    return { ok: false, reason: 'malformed', detail: 'exp is not an ISO timestamp' };
  }
  for (const f of PROOF_FIELDS) {
    if (typeof obj[f] !== 'string' || obj[f] === '')
      return { ok: false, reason: 'malformed', detail: `field ${f} missing or wrong type` };
  }
  const grant = {
    kind: KIND,
    repo: obj.repo,
    pr: obj.pr,
    head: obj.head,
    files: checked.files,
    exp: obj.exp,
  };
  for (const f of PROOF_FIELDS) grant[f] = obj[f];
  return { ok: true, grant };
}

function toMs(now) {
  const ms = now instanceof Date ? now.getTime() : typeof now === 'number' ? now : Date.parse(now);
  return Number.isFinite(ms) ? ms : null;
}

function loadKey(credential) {
  const jwk = credential?.publicKeyJwk;
  if (!jwk || typeof jwk !== 'object')
    return { reason: 'unknown_key', detail: 'credential has no publicKeyJwk' };
  if (
    jwk.kty !== 'EC' ||
    jwk.crv !== 'P-256' ||
    (jwk.alg !== undefined && jwk.alg !== 'ES256') ||
    jwk.d !== undefined
  ) {
    return {
      reason: 'unsupported_key',
      detail: 'public key must be a public EC P-256 (ES256) JWK',
    };
  }
  try {
    return {
      key: createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y }, format: 'jwk' }),
    };
  } catch {
    return { reason: 'unsupported_key', detail: 'public key JWK is not a valid P-256 point' };
  }
}

const canonicalFiles = (files) =>
  canonicalContract([...files].sort((a, b) => compareUtf16(a.path, b.path)));

/**
 * Verify a restricted-files grant line. `expected` binds {repo, pr, head, files}:
 * the signed list must match the expected changed locked files EXACTLY (same paths,
 * same blob SHAs, same statuses), so any post-signing edit or added/removed locked
 * file voids the grant. `now` (Date | ms | ISO string) is REQUIRED.
 * @param {{input?:string, credential?:{credentialId:string, publicKeyJwk:object, rpId:string, origin:string}, expected?:{repo:string, pr:number, head:string, files:Array<{path:string,sha:string,status:string}>}, now?:Date|number|string}} args
 * @returns {{valid:true, grant:object} | {valid:false, reason:string, detail:string}}
 */
export function verifyRestrictedGrant({ input, credential, expected, now } = {}) {
  const nowMs = now === undefined ? null : toMs(now);
  if (nowMs === null)
    throw new TypeError('verify requires an injected clock: now (Date, ms or ISO string)');
  if (
    !expected ||
    typeof expected.repo !== 'string' ||
    !Number.isSafeInteger(Number(expected.pr)) ||
    typeof expected.head !== 'string' ||
    !Array.isArray(expected.files)
  ) {
    throw new TypeError('verify requires {repo, pr, head, files}');
  }
  const parsed = parseRestrictedGrantLine(input);
  if (!parsed.ok) return fail(parsed.reason, parsed.detail);
  const g = parsed.grant;

  if (g.repo !== expected.repo) return fail('repo_mismatch', 'grant is not for this repository');
  if (g.pr !== Number(expected.pr))
    return fail('pr_mismatch', 'grant is not for this pull request');
  if (g.head !== expected.head.toLowerCase())
    return fail('head_mismatch', 'grant is not for the current head commit');
  if (canonicalFiles(g.files) !== canonicalFiles(expected.files)) {
    return fail(
      'files_mismatch',
      'signed file list does not match the exact changed locked files (path, blob SHA or status differs)',
    );
  }

  const expMs = Date.parse(g.exp);
  if (expMs <= nowMs) return fail('expired', 'grant has expired');
  if (expMs - nowMs > MAX_GRANT_LIFETIME_MS)
    return fail('exp_too_far', 'grant expiry is more than 24h ahead');

  if (!credential || typeof credential !== 'object')
    return fail('unknown_key', 'no credential configured');
  if (g.credId !== credential.credentialId)
    return fail('credential_id_mismatch', 'grant credential id is not the registered one');
  const loaded = loadKey(credential);
  if (!loaded.key) return fail(loaded.reason, loaded.detail);

  const authData = decodeB64u(g.authenticatorData);
  const clientDataBytes = decodeB64u(g.clientDataJSON);
  const sig = decodeB64u(g.signature);
  if (!authData || !clientDataBytes || !sig)
    return fail('malformed', 'authenticatorData, clientDataJSON or signature is not base64url');
  if (authData.length < 37) return fail('malformed', 'authenticatorData too short');

  // Signature first: nothing inside authData or clientData is believed until it verifies.
  let sigOk = false;
  try {
    sigOk = cryptoVerify(
      'sha256',
      Buffer.concat([authData, sha256(clientDataBytes)]),
      loaded.key,
      sig,
    );
  } catch {
    sigOk = false;
  }
  if (!sigOk)
    return fail('bad_signature', 'ES256 signature does not verify against the registered key');

  let cd;
  try {
    cd = JSON.parse(clientDataBytes.toString('utf8'));
  } catch {
    return fail('malformed', 'clientDataJSON is not JSON');
  }
  if (!cd || typeof cd !== 'object') return fail('malformed', 'clientDataJSON is not an object');
  if (cd.type !== 'webauthn.get') return fail('bad_type', 'clientData type is not webauthn.get');
  if (cd.crossOrigin === true)
    return fail('cross_origin', 'assertion was made in a cross-origin context');
  if (cd.origin !== credential.origin)
    return fail('origin_mismatch', 'clientData origin is not the registered origin');
  const want = Buffer.from(restrictedGrantChallenge(g), 'utf8');
  const got = Buffer.from(typeof cd.challenge === 'string' ? cd.challenge : '', 'utf8');
  if (got.length !== want.length || !timingSafeEqual(got, want)) {
    return fail(
      'challenge_mismatch',
      'signed challenge does not match the exact file list, repo, pr, head and exp',
    );
  }

  if (
    typeof credential.rpId !== 'string' ||
    !authData.subarray(0, 32).equals(sha256(Buffer.from(credential.rpId, 'utf8')))
  ) {
    return fail('rpid_hash_mismatch', 'authenticatorData rpIdHash is not the registered rpId');
  }
  const flags = authData[32];
  if (!(flags & 0x01)) return fail('user_not_present', 'UP flag not set');
  if (!(flags & 0x04)) return fail('user_not_verified', 'UV flag not set');
  return { valid: true, grant: g };
}

/**
 * Signed-line candidates in body order, both the hidden HTML-comment form and a raw
 * line, at most `max`. Candidates are UNTRUSTED: the caller must verify each one.
 * @param {string} body
 * @param {number} [max]
 */
export function extractRestrictedGrantLines(body, max = Infinity) {
  if (typeof body !== 'string') return [];
  const out = [];
  const hidden = /^<!-- (sdlc-restricted-grant-v1 [A-Za-z0-9_-]+) -->$/;
  for (const raw of body.split('\n')) {
    if (out.length >= max) break;
    const line = raw.replace(/\r$/, '').trim();
    const h = hidden.exec(line);
    if (h) out.push(h[1]);
    else if (line.startsWith(`${RESTRICTED_GRANT_PREFIX} `)) out.push(line);
  }
  return out;
}

/**
 * The changed locked files among PR-file entries, matched with the single source of
 * truth: matchProtected from src/lib/protected.js (`.sdlc/protected-paths` globs).
 * `files` are GitHub PR-file entries ({filename, status, sha, previous_filename});
 * `sha` is the head blob SHA (40-hex) or "deleted" for removals and renamed-away
 * paths (a locked file renamed away is still a protected change; a copied file's
 * source keeps existing and is not listed).
 * @param {Array<{filename:string, status:string, sha?:string|null, previous_filename?:string}>} files
 * @param {string[]} protectedGlobs
 * @returns {Array<{path:string, sha:string, status:string}>}
 */
export function findChangedRestrictedFiles(files, protectedGlobs) {
  if (!Array.isArray(files) || !Array.isArray(protectedGlobs) || !protectedGlobs.length) return [];
  /** @type {Array<{filename:string, status:string, sha?:string|null, previous_filename?:string}>} */
  const entries = [];
  for (const f of files) {
    if (!f || typeof f.filename !== 'string') continue;
    // Fail closed on unexpected statuses (e.g. "changed"): a locked path always
    // counts as a changed restricted file, whatever GitHub calls the change.
    const status = FILE_STATUSES.includes(f.status) ? f.status : 'modified';
    // Canonical rename/copy representation shared by every producer and consumer
    // (page, gate, grant-valid, merge-pr): the new path is an addition and, for a
    // rename, the old path a removal - exactly the D/A pair that
    // git diff --no-renames yields in the gate, so a grant signed by the page can
    // verify there. A copied file's source keeps existing and is not listed.
    entries.push({
      filename: f.filename,
      status: status === 'renamed' || status === 'copied' ? 'added' : status,
      sha: f.sha,
    });
    if (
      status === 'renamed' &&
      typeof f.previous_filename === 'string' &&
      f.previous_filename !== f.filename
    ) {
      entries.push({ filename: f.previous_filename, status: 'removed', sha: null });
    }
  }
  const hits = matchProtected(
    entries.map((e) => e.filename),
    protectedGlobs,
  );
  const byPath = new Map(entries.map((e) => [e.filename, e]));
  const out = [];
  const seen = new Set();
  for (const hit of hits) {
    if (seen.has(hit.file)) continue;
    seen.add(hit.file);
    const e = byPath.get(hit.file);
    const sha =
      e.status === 'removed' || typeof e.sha !== 'string' || !SHA40.test(e.sha) ? 'deleted' : e.sha;
    out.push({ path: hit.file, sha, status: e.status });
  }
  return out.sort((a, b) => compareUtf16(a.path, b.path));
}
