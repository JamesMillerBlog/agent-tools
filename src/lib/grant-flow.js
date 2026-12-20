// Local one-approval grant flow (S3.4): request parsing, URLs and receiver-side verification.
// Pure functions, node builtins plus src/lib/grant.js. No network, no credentials.
import { randomBytes } from 'node:crypto';
import { ALLOWED_REPOS, MAX_ENTRIES, parseGrantLine, verifyGrant } from './grant.js';

export const DEFAULT_EXP_HOURS = 2;
export const MAX_EXP_HOURS = 24;
export const NONCE_BYTES = 32; // base64url, 43 chars, no padding
// Strict loopback return URL. Same rule is enforced by grant-page-src/grant.js (cross-checked in tests).
export const RETURN_RE = /^http:\/\/127\.0\.0\.1:([1-9]\d{3,4})\/r\/([A-Za-z0-9_-]{43})$/;

const SHA40 = /^[0-9a-f]{40}$/;
const compare = (a, b) => (a.repo < b.repo ? -1 : a.repo > b.repo ? 1 : a.pr - b.pr);

export const isValidReturn = value => typeof value === 'string' && RETURN_RE.test(value) && Number(RETURN_RE.exec(value)[1]) <= 65535;
export const newNonce = () => randomBytes(NONCE_BYTES).toString('base64url');
export const isoSeconds = ms => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
export const canonical = entries => entries.map(e => ({ repo: e.repo, pr: e.pr, sha: e.sha })).sort(compare);
export const entryKey = e => `${e.repo}#${e.pr}@${e.sha}`;

// "<repo>#<pr>[@sha]" -> {repo, pr, sha|null}. Only the two allowed repos.
export function parseEntryArg(text) {
  const m = /^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#([1-9]\d{0,8})(?:@([0-9a-fA-F]{7,40}))?$/.exec(String(text));
  if (!m) throw new Error(`bad entry "${text}": expected <repo>#<pr>[@sha]`);
  if (!ALLOWED_REPOS.includes(m[1])) throw new Error(`repo ${m[1]} is not allowed (only ${ALLOWED_REPOS.join(', ')})`);
  return { repo: m[1], pr: Number(m[2]), sha: m[3] ? m[3].toLowerCase() : null };
}

export function parseEntryArgs(list) {
  if (!Array.isArray(list) || list.length < 1 || list.length > MAX_ENTRIES) throw new Error(`need 1 to ${MAX_ENTRIES} entries`);
  const out = [];
  const seen = new Set();
  for (const item of list) {
    const e = parseEntryArg(item);
    const k = `${e.repo}#${e.pr}`;
    if (seen.has(k)) throw new Error(`duplicate entry ${k}`);
    seen.add(k);
    out.push(e);
  }
  return out;
}

export function parseExpHours(value) {
  if (value === undefined) return DEFAULT_EXP_HOURS;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0 || n > MAX_EXP_HOURS) throw new Error(`--exp-hours must be > 0 and at most ${MAX_EXP_HOURS}`);
  return n;
}

// Requested sha must equal the current head. Short shas are prefixes of it. Never accepts a stale sha.
export function resolveEntry(requested, headSha) {
  if (!SHA40.test(headSha ?? '')) throw new Error(`${requested.repo}#${requested.pr}: GitHub did not return a valid head sha`);
  if (requested.sha && !headSha.startsWith(requested.sha)) {
    throw new Error(`${requested.repo}#${requested.pr}: @${requested.sha.slice(0, 7)} is not the current head (${headSha.slice(0, 7)}); refusing`);
  }
  return { repo: requested.repo, pr: requested.pr, sha: headSha };
}

// Reasons that only concern the grant itself. Everything else blocks the request.
export const isGrantReason = reason => /grant-valid/i.test(reason);
export function blockingReasons(reasons) {
  return (Array.isArray(reasons) ? reasons : []).filter(r => !isGrantReason(String(r)));
}

export function newReturnUrl(port, nonce) {
  const url = `http://127.0.0.1:${port}/r/${nonce}`;
  if (!RETURN_RE.test(url)) throw new Error('internal: return url failed its own validation');
  return url;
}

export function buildPageUrl(origin, entries, exp, returnUrl) {
  const u = new URL('/', origin);
  u.searchParams.set('entries', canonical(entries).map(entryKey).join(','));
  u.searchParams.set('exp', exp);
  u.searchParams.set('return', returnUrl);
  return u.href;
}

export function sameEntries(a, b) {
  const x = canonical(a).map(entryKey);
  const y = canonical(b).map(entryKey);
  return x.length === y.length && x.every((v, i) => v === y[i]);
}

// Receiver-side check. request: {entries (with shas), exp}. heads: Map "repo#pr" -> current sha (fetched NOW).
// credentials: Map repo -> credential. Returns {ok:true, grant} or {ok:false, reason}.
export function checkGrantForRequest({ line, request, heads, credentials, now }) {
  const parsed = parseGrantLine(line);
  if (!parsed.ok) return { ok: false, reason: `${parsed.reason}: ${parsed.detail}` };
  const g = parsed.grant;
  if (!sameEntries(g.entries, request.entries)) return { ok: false, reason: 'entries_mismatch: grant does not cover exactly the requested entries' };
  if (g.exp !== request.exp) return { ok: false, reason: 'exp_mismatch: grant exp is not the requested exp' };
  for (const e of request.entries) {
    const head = heads.get(`${e.repo}#${e.pr}`);
    if (head !== e.sha) return { ok: false, reason: `stale_head: ${e.repo}#${e.pr} head changed since the request` };
    const credential = credentials.get(e.repo);
    if (!credential) return { ok: false, reason: `unknown_key: no credential for ${e.repo}` };
    const r = verifyGrant({ input: line, credential, expected: { repo: e.repo, pr: e.pr, sha: head }, now });
    if (!r.valid) return { ok: false, reason: `${r.reason}: ${r.detail} (${e.repo}#${e.pr})` };
  }
  return { ok: true, grant: g };
}
