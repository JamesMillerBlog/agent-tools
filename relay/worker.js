// sdlc-grant-relay Cloudflare Worker (S3.7). One tap: the grant page POSTs the signed
// sdlc-grant-v2 line here and the relay posts it as a PR comment via a GitHub App.
//
// Security model (see /tmp/s3-plan.md "Relay plan delta"): the transport is untrusted.
// This worker only re-posts a line whose WebAuthn signature verifies against the
// registered public key, and only for open PRs whose CURRENT head equals the signed sha.
// `sdlc / grant-valid` in each repo re-verifies the signature itself, so a fully
// compromised relay cannot forge a grant. The relay never holds a token of James's.
//
// Verification logic is NOT duplicated: it is imported from src/lib/grant.js
// (node:crypto, bundled by wrangler via nodejs_compat; also importable in Node tests).
// A test fails if this file stops importing it or starts reimplementing it.
import {
  verifyGrant,
  parseGrantLine,
  GRANT_PREFIX,
} from '../src/lib/grant.js';
import { formatGrantComment, extractGrantLine, formatExpiry } from '../src/lib/grant-comment.js';
import { RESTRICTED_GRANT_PREFIX, parseRestrictedGrantLine, verifyRestrictedGrant, extractRestrictedGrantLines, MAX_GRANT_LINES_PER_COMMENT } from '../src/lib/restricted-grant.js';
import { serveRequest } from './private-page.mjs';
import { CONTRACT_GRANT_PREFIX, CONTRACT_BATCH_PREFIX } from '../src/lib/contract-grant.js';
import { relayContractGrant, relayContractBatchGrant } from './contract-grants.js';
import { contractGrantStore, ContractStoreError, classifyGithubError } from './contract-store.js';

// Restricted-files grant (JAM-428): `sdlc-restricted-grant-v1` lines, same trust model
// as the v2 merge grant. The
// relay only re-posts a line whose WebAuthn signature verifies against the
// registered public key, for an open same-repository PR whose CURRENT head equals
// the signed head. `sdlc / grant-valid` (from main) re-verifies the signature and
// the exact file list itself, so a compromised relay still cannot forge a grant.
export async function relayRestrictedGrant({ line, credential, gh, env, nowMs }) {
  const parsed = parseRestrictedGrantLine(line);
  if (!parsed.ok) {
    logEvent('restricted_refused', { reason: parsed.reason, repo: null });
    return { ok: false, status: 'refused', reason: parsed.reason };
  }
  const g = parsed.grant;
  let verdict;
  try {
    verdict = verifyRestrictedGrant({ input: line, credential, expected: { repo: g.repo, pr: g.pr, head: g.head, files: g.files }, now: nowMs });
  } catch {
    verdict = { valid: false, reason: 'malformed' };
  }
  if (!verdict.valid) {
    logEvent('restricted_refused', { reason: verdict.reason, repo: g.repo });
    return { ok: false, status: 'refused', reason: verdict.reason ?? 'malformed' };
  }

  let installations;
  try {
    installations = JSON.parse(env.INSTALLATIONS_JSON);
  } catch {
    return { ok: false, status: 'misconfigured', reason: 'relay_misconfigured' };
  }
  const installationId = installations[g.repo];
  if (!Number.isSafeInteger(Number(installationId)) || Number(installationId) < 1) {
    return { ok: false, status: 'misconfigured', reason: 'relay_misconfigured' };
  }
  const t = await installationToken(gh, env.APP_ID, env.RELAY_APP_PRIVATE_KEY, installationId, nowMs);
  if (!t.token) return { ok: false, status: 'misconfigured', reason: t.reason };

  const prRes = await gh(`https://api.github.com/repos/${g.repo}/pulls/${g.pr}`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${t.token}` },
  });
  if (prRes.fail || !prRes.res.ok) {
    return { ok: false, status: 'refused', reason: prRes.fail ?? `github_unavailable:${prRes.res.status}` };
  }
  let pr;
  try { pr = await prRes.res.json(); } catch { return { ok: false, status: 'refused', reason: 'github_unavailable:invalid' }; }
  if (pr?.state !== 'open') return { ok: false, status: 'refused', reason: 'closed_pr' };
  if (pr?.head?.sha !== g.head) return { ok: false, status: 'refused', reason: 'stale_head' };
  // Both repositories must be the grant's own repository: a deleted fork
  // reports head.repo (or base.repo) as null, and two nulls must not compare equal.
  if (pr?.head?.repo?.full_name !== g.repo || pr?.base?.repo?.full_name !== g.repo) {
    return { ok: false, status: 'refused', reason: 'fork_pr' };
  }

  const entry = { repo: g.repo, pr: g.pr };
  // Idempotency for the restricted format: retries of the same signed line are
  // skipped instead of posting a duplicate comment. All candidate lines of each
  // comment are compared, not only the first.
  const existing = await commentAlreadyPosted(gh, t.token, entry, line, body => (extractRestrictedGrantLines(body, MAX_GRANT_LINES_PER_COMMENT).includes(line) ? line : null));
  if (existing.error) return { ok: false, status: 'failed', reason: existing.error };
  if (existing.exists) {
    logEvent('restricted_relayed', { entries: [`${g.repo}#${g.pr}`], results: [`${g.repo}#${g.pr}:skipped`] });
    return { ok: true, status: 'skipped', repo: g.repo, pr: g.pr };
  }
  const posted = await postComment(gh, t.token, entry, restrictedGrantCommentBody(line, g));
  if (posted.error) return { ok: false, status: 'failed', reason: posted.error };
  logEvent('restricted_relayed', { entries: [`${g.repo}#${g.pr}`], results: [`${g.repo}#${g.pr}:${posted.commentId ? 'posted' : 'posted_unconfirmed'}`] });
  return { ok: true, status: 'posted', repo: g.repo, pr: g.pr, commentId: posted.commentId };
}

// Visible text comes only from the signature-verified grant; the signed line stays
// hidden in an HTML comment, exactly like the v2 merge grant comments.
export function restrictedGrantCommentBody(line, grant) {
  return `Restricted-files grant from James (passkey) for ${grant.repo}#${grant.pr} @ ${grant.head.slice(0, 7)}, expires ${formatExpiry(grant.exp)}\ncovers ${grant.files.length} locked file(s)\n\n<!-- ${line} -->`;
}

export const ALLOWED_PATH = '/grant';
export const MAX_BODY_BYTES = 16 * 1024;
// Idempotency scan: newest-first pages of issue comments (bounded; a flood cannot
// make this unbounded).
export const MAX_IDEMPOTENCY_PAGES = 10;
// In-memory rate limit, fixed 60 s window, per-IP and global. Best effort: Workers
// isolates are ephemeral and this is per-isolate state, documented in docs/relay-setup.md.
// It stops casual floods and accidental loops; Cloudflare native rate limiting
// (WAF rule or rate limit binding) is the production-grade option, see the docs.
export const RATE_WINDOW_MS = 60_000;
export const RATE_PER_IP = 5;
export const RATE_GLOBAL = 30;

const ipHits = new Map(); // ip -> { window, count }
let globalHits = { window: 0, count: 0 };

export function resetRateLimits() {
  ipHits.clear();
  globalHits = { window: 0, count: 0 };
}

function rateLimited(ip, nowMs) {
  const window = Math.floor(nowMs / RATE_WINDOW_MS);
  if (globalHits.window !== window) globalHits = { window, count: 0 };
  globalHits.count += 1;
  if (globalHits.count > RATE_GLOBAL) return true;
  let hit = ipHits.get(ip);
  if (!hit || hit.window !== window) {
    if (ipHits.size > 10_000) ipHits.clear(); // bound memory under spoofed-IP floods
    hit = { window, count: 0 };
    ipHits.set(ip, hit);
  }
  hit.count += 1;
  return hit.count > RATE_PER_IP;
}

// Structured logging: entries (repo#pr) and per-entry statuses only. Never the grant
// line, never tokens, never key material.
function logEvent(event, fields) {
  try { console.log(JSON.stringify({ event, ...fields })); } catch { /* logging must never fail a request */ }
}

// ---- Minimal PKCS#8 -> RSA JWK (WebCrypto needs a JWK; Workers accept no PEM). ----

function b64u(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// One DER TLV at `off`. Long-form lengths only as long as this key needs.
function readDer(buf, off) {
  if (off + 2 > buf.length) throw new Error('truncated DER');
  const tag = buf[off];
  let idx = off + 1;
  let len = buf[idx++];
  if (len & 0x80) {
    const n = len & 0x7f;
    if (idx + n > buf.length || n > 4) throw new Error('bad DER length');
    len = 0;
    for (let i = 0; i < n; i++) len = len * 256 + buf[idx++];
  }
  if (idx + len > buf.length) throw new Error('DER value overruns buffer');
  return { tag, start: idx, end: idx + len };
}

const b64uBytes = arr => {
  let i = 0;
  while (i < arr.length - 1 && arr[i] === 0) i++; // JWK integers are minimal unsigned
  return b64u(arr.subarray ? arr.subarray(i) : arr.slice(i));
};

export function pemToRsaPrivateJwk(pem) {
  if (typeof pem !== 'string' || !/-----BEGIN .*PRIVATE KEY-----/.test(pem)) {
    throw new Error('private key is not a PEM');
  }
  const b64 = pem.replace(/-----[A-Z ]*-----/g, '').replace(/\s+/g, '');
  const bin = atob(b64);
  const der = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) der[i] = bin.charCodeAt(i);
  // PKCS#1 ("BEGIN RSA PRIVATE KEY", what GitHub issues) is the RSAPrivateKey SEQ itself.
  // PKCS#8 wraps it: SEQ { INTEGER version, SEQ algId, OCTET STRING pkcs1 }.
  let inner;
  if (/-----BEGIN RSA PRIVATE KEY-----/.test(pem)) {
    inner = readDer(der, 0);
  } else {
    const outer = readDer(der, 0);
    if (outer.tag !== 0x30) throw new Error('not a PKCS#8 structure');
    const version = readDer(der, outer.start);
    const algId = readDer(der, version.end);
    const octet = readDer(der, algId.end);
    if (octet.tag !== 0x04) throw new Error('unexpected PKCS#8 layout');
    inner = readDer(der, octet.start);
  }
  // RSAPrivateKey: SEQ { version, n, e, d, p, q, dp, dq, qi }
  if (inner.tag !== 0x30) throw new Error('not a PKCS#1 RSA key');
  const ints = [];
  let off = inner.start;
  for (let i = 0; i < 9; i++) {
    const t = readDer(der, off);
    if (t.tag !== 0x02) throw new Error('expected RSA INTEGER');
    ints.push(der.slice(t.start, t.end));
    off = t.end;
  }
  const [, n, e, d, p, q, dp, dq, qi] = ints;
  return { kty: 'RSA', n: b64uBytes(n), e: b64uBytes(e), d: b64uBytes(d), p: b64uBytes(p), q: b64uBytes(q), dp: b64uBytes(dp), dq: b64uBytes(dq), qi: b64uBytes(qi) };
}

// ---- GitHub App JWT (RS256 via WebCrypto) and installation token. ----

export async function buildAppJwt(appId, jwk, nowMs, subtle = globalThis.crypto?.subtle) {
  if (!subtle) throw new Error('WebCrypto unavailable');
  const enc = new TextEncoder();
  const iat = Math.floor(nowMs / 1000);
  const unsigned = `${b64u(enc.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })))}.${b64u(enc.encode(JSON.stringify({ iat, exp: iat + 540, iss: String(appId) })))}`;
  const key = await subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await subtle.sign('RSASSA-PKCS1-v1_5', key, enc.encode(unsigned)));
  return `${unsigned}.${b64u(sig)}`;
}

// GitHub rejects requests without a User-Agent (403), so EVERY GitHub call goes through
// apiHeaders, and every outgoing call gets a timeout (ghClient below).
export const USER_AGENT = 'sdlc-grant-relay';
export const GITHUB_TIMEOUT_MS = 8000;

function apiHeaders(extra) {
  return { 'User-Agent': USER_AGENT, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...extra };
}

// Wraps fetch: User-Agent on every call plus an AbortSignal timeout. Never throws:
// returns { res } or { fail: 'timeout' | 'network' }. Only status codes ever leave
// this layer, never bodies, tokens or keys.
function ghClient(fetchFn, timeoutMs) {
  return async (url, init = {}) => {
    try {
      const res = await fetchFn(url, { ...init, headers: apiHeaders(init.headers), signal: AbortSignal.timeout(timeoutMs) });
      return { res };
    } catch (e) {
      return { fail: e?.name === 'TimeoutError' || e?.name === 'AbortError' ? 'timeout' : 'network' };
    }
  };
}
const statusTag = r => r.fail ?? String(r.res.status);

// Token lives in memory for the request only. Never logged, never in a response.
// Returns { token } or { reason } (reason carries the HTTP status code only).
async function installationToken(gh, appId, privateKey, installationId, nowMs) {
  let jwt;
  try { jwt = await buildAppJwt(appId, pemToRsaPrivateJwk(privateKey), nowMs); } catch { return { reason: 'relay_error' }; }
  const r = await gh('https://api.github.com/app/installations/' + installationId + '/access_tokens', {
    method: 'POST',
    headers: { Authorization: `Bearer ${jwt}` },
  });
  if (r.fail || !r.res.ok) return { reason: `token_failed:${statusTag(r)}` };
  let data;
  try { data = await r.res.json(); } catch { return { reason: 'token_failed:invalid' }; }
  if (typeof data?.token !== 'string' || !data.token) return { reason: 'token_failed:invalid' };
  return { token: data.token };
}

// ---- Grant comment (fixed template). ----

// Visible text comes only from the signature-verified entries/exp; the signed line is
// hidden in an HTML comment (see src/lib/grant-comment.js).
export function grantCommentBody(line, entries, exp) {
  return formatGrantComment(line, entries, exp);
}

// ---- Request handling. ----

function jsonResponse(status, obj, corsOrigin) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8' };
  if (corsOrigin) {
    headers['Access-Control-Allow-Origin'] = corsOrigin;
    headers['Vary'] = 'Origin';
  }
  return new Response(JSON.stringify(obj), { status, headers });
}

function entryList(grant) {
  return grant.entries.map(e => `${e.repo}#${e.pr}`);
}

async function checkEntry(gh, token, entry) {
  // Authenticated with the installation token: unauthenticated calls from shared
  // Cloudflare IPs hit GitHub's 60/h limit.
  const r = await gh(`https://api.github.com/repos/${entry.repo}/pulls/${entry.pr}`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}` },
  });
  if (r.fail) return { reason: `github_unavailable:${r.fail}` };
  if (!r.res.ok) return { reason: r.res.status === 404 ? 'pr_not_found' : `github_unavailable:${r.res.status}` };
  let pr;
  try { pr = await r.res.json(); } catch { return { reason: 'github_unavailable:invalid' }; }
  if (pr?.state !== 'open') return { reason: 'closed_pr' };
  if (pr?.head?.sha !== entry.sha) return { reason: 'stale_head' };
  return {};
}

// Idempotent by the hidden signed line, whatever the surrounding text or format.
// The extractLine argument picks the grant line of the submitted format out of a
// comment body: v2 merge grants and restricted-files grants use different prefixes.
async function commentAlreadyPosted(gh, token, entry, line, extractLine = extractGrantLine) {
  for (let page = 1; page <= MAX_IDEMPOTENCY_PAGES; page++) {
    const r = await gh(
      `https://api.github.com/repos/${entry.repo}/issues/${entry.pr}/comments?per_page=100&page=${page}`,
      { method: 'GET', headers: { Authorization: `Bearer ${token}` } },
    );
    if (r.fail || !r.res.ok) return { error: `comment_scan_failed:${statusTag(r)}` };
    let comments;
    try { comments = await r.res.json(); } catch { return { error: 'comment_scan_failed:invalid' }; }
    if (!Array.isArray(comments)) return { error: 'comment_scan_failed' };
    if (comments.some(c => extractLine(c?.body) === line)) return { exists: true };
    if (comments.length < 100) return { exists: false };
  }
  return { error: 'comment_scan_failed' };
}

async function postComment(gh, token, entry, body) {
  const r = await gh(`https://api.github.com/repos/${entry.repo}/issues/${entry.pr}/comments`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ body }),
  });
  if (r.fail || !r.res.ok) return { error: `comment_post_failed:${statusTag(r)}` };
  let created;
  try { created = await r.res.json(); } catch { return { commentId: undefined }; }
  return { commentId: created?.id };
}

export async function handleRequest(request, env, deps = {}) {
  const fetchFn = deps.fetch ?? ((u, i) => fetch(u, i));
  const gh = ghClient(fetchFn, deps.githubTimeoutMs ?? GITHUB_TIMEOUT_MS);
  const nowMs = deps.now ? deps.now() : Date.now();
  const allowedOrigin = typeof env?.ALLOWED_ORIGIN === 'string' ? env.ALLOWED_ORIGIN : '';
  const origin = request.headers.get('Origin') ?? '';
  const cors = origin === allowedOrigin ? allowedOrigin : null;

  let pathname;
  try { pathname = new URL(request.url).pathname; } catch { pathname = null; }
  if (pathname !== ALLOWED_PATH) {
    return jsonResponse(404, { ok: false, error: 'not_found' }, cors);
  }

  // CORS preflight for the one allowed origin only.
  if (request.method === 'OPTIONS') {
    if (!cors) return new Response(null, { status: 204 });
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': cors,
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Max-Age': '600',
        Vary: 'Origin',
      },
    });
  }

  if (request.method !== 'POST') return jsonResponse(405, { ok: false, error: 'method_not_allowed' }, cors);
  if (!cors) return jsonResponse(403, { ok: false, error: 'origin_not_allowed' }, null);
  const contentType = request.headers.get('Content-Type') ?? '';
  if (!/^application\/json\b/.test(contentType)) return jsonResponse(415, { ok: false, error: 'unsupported_media_type' }, cors);

  const declared = Number(request.headers.get('Content-Length'));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    return jsonResponse(413, { ok: false, error: 'body_too_large' }, cors);
  }
  const bodyBuf = await request.arrayBuffer();
  if (bodyBuf.byteLength > MAX_BODY_BYTES) return jsonResponse(413, { ok: false, error: 'body_too_large' }, cors);

  const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  if (rateLimited(ip, nowMs)) {
    logEvent('rate_limited', { ip: ip === 'unknown' ? null : 'present', entries: null });
    return jsonResponse(429, { ok: false, error: 'rate_limited' }, cors);
  }

  let payload;
  try {
    payload = JSON.parse(new TextDecoder().decode(bodyBuf));
  } catch {
    return jsonResponse(400, { ok: false, error: 'invalid_json' }, cors);
  }
  // Unknown fields are ignored; nothing user-supplied other than `line` is ever used.
  const line = payload && typeof payload === 'object' && !Array.isArray(payload) && typeof payload.line === 'string'
    ? payload.line
    : null;
  if (!line || (!line.startsWith(`${GRANT_PREFIX} `) && !line.startsWith(`${CONTRACT_GRANT_PREFIX} `) && !line.startsWith(`${CONTRACT_BATCH_PREFIX} `) && !line.startsWith(`${RESTRICTED_GRANT_PREFIX} `))) {
    return jsonResponse(400, { ok: false, error: 'expected_grant_line' }, cors);
  }

  let credential;
  try {
    credential = JSON.parse(env.CREDENTIAL_JSON);
  } catch {
    return jsonResponse(500, { ok: false, error: 'relay_misconfigured' }, cors);
  }

  if (line.startsWith(`${CONTRACT_BATCH_PREFIX} `)) {
    const tokens = new Map();
    const api = async (repo, path, method = 'GET', body) => {
      if (!path.startsWith(`/repos/${repo}`)) throw new Error('invalid contract ledger path');
      if (!tokens.has(repo)) {
        let installations;
        try { installations = JSON.parse(env.INSTALLATIONS_JSON); } catch { throw new Error('relay configuration unavailable'); }
        const id = installations[repo];
        if (!Number.isSafeInteger(Number(id)) || Number(id) < 1) throw new Error('installation unavailable');
        const result = await installationToken(gh, env.APP_ID, env.RELAY_APP_PRIVATE_KEY, id, nowMs);
        if (!result.token) throw new Error('installation unavailable');
        tokens.set(repo, result.token);
      }
      const token = tokens.get(repo);
      const result = await gh(`https://api.github.com${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      if (result.fail || !result.res.ok) throw new Error('contract ledger unavailable');
      try { return await result.res.json(); } catch { throw new Error('contract ledger metadata invalid'); }
    };
    const result = await relayContractBatchGrant(
      line,
      credential,
      deps.contractStore || contractGrantStore(api),
      nowMs,
    );
    return jsonResponse(
      result.ok ? 200 : result.status === 'refused' ? 422 : 502,
      {
        ok: result.ok,
        batchHash: result.batchHash,
        posted: result.posted,
        failed: result.failed,
        results: result.results,
      },
      cors,
    );
  }

  if (line.startsWith(`${CONTRACT_GRANT_PREFIX} `)) {
    const startedAt = Date.now();
    let token;
    let activeRepo;
    const api = async (repo, path, method = 'GET', body) => {
      if (activeRepo && activeRepo !== repo) throw new ContractStoreError('contract_repo_changed');
      if (!path.startsWith(`/repos/${repo}`)) throw new ContractStoreError('invalid_contract_ledger_path');
      if (!token) {
        let installations;
        try { installations = JSON.parse(env.INSTALLATIONS_JSON); } catch { throw new ContractStoreError('installation_token_failed'); }
        const id = installations[repo];
        if (!Number.isSafeInteger(Number(id)) || Number(id) < 1) throw new ContractStoreError('installation_token_failed');
        const result = await installationToken(gh, env.APP_ID, env.RELAY_APP_PRIVATE_KEY, id, nowMs);
        if (!result.token) throw new ContractStoreError('installation_token_failed');
        token = result.token;
        activeRepo = repo;
      }
      const result = await gh(`https://api.github.com${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      if (result.fail || !result.res.ok) throw classifyGithubError(result);
      try { return await result.res.json(); } catch { throw new ContractStoreError('github_invalid_response'); }
    };
    const result = await relayContractGrant(
      line,
      credential,
      deps.contractStore || contractGrantStore(api),
      nowMs,
    );
    const confirmed =
      (result.status === 'posted' || result.status === 'skipped') &&
      Number.isSafeInteger(result.commentId) &&
      result.commentId >= 1;
    const httpStatus = confirmed
      ? 200
      : result.status === 'refused'
        ? 422
        : result.reason === 'github_rate_limited'
          ? 429
          : 502;
    const errorCode = confirmed ? null : (result.reason || 'comment_not_confirmed');
    logEvent('contract_approval', {
      outcome: result.status,
      approved: confirmed,
      reason: errorCode,
      repo: result.repo ?? null,
      ticket: result.ticket ?? null,
      hashPrefix: typeof result.hash === 'string' ? result.hash.slice(0, 12) : null,
      commentId: confirmed ? result.commentId : null,
      httpStatus,
      durationMs: Math.max(0, Date.now() - startedAt),
    });
    return jsonResponse(
      httpStatus,
      confirmed
        ? {
            ok: true,
            approved: true,
            status: result.status,
            repo: result.repo,
            ticket: result.ticket,
            hash: result.hash,
            commentId: result.commentId,
            results: [result],
          }
        : {
            ok: false,
            approved: false,
            error: errorCode,
            repo: result.repo ?? null,
            ticket: result.ticket ?? null,
            hash: result.hash ?? null,
            ...(result.retryAfter ? { retryAfter: result.retryAfter } : {}),
            results: [result],
          },
      cors,
    );
  }

  if (line.startsWith(`${RESTRICTED_GRANT_PREFIX} `)) {
    const result = await relayRestrictedGrant({ line, credential, gh, env, nowMs });
    const httpStatus = result.ok ? 200 : result.status === 'refused' ? 422 : result.status === 'misconfigured' ? 500 : 502;
    return jsonResponse(
      httpStatus,
      result.ok
        ? { ok: true, status: result.status, repo: result.repo, pr: result.pr, commentId: result.commentId ?? null, results: [result] }
        : { ok: false, error: result.reason, repo: result.repo ?? null, pr: result.pr ?? null, results: [result] },
      cors,
    );
  }

  // Same verifier as `sdlc / grant-valid`. Parsing first gives the first entry as the
  // probe; a valid batch assertion proves the signature covers the WHOLE entry list
  // (challenge = all entries + exp), the credential, exp window, origin, rpId and flags.
  const parsed = parseGrantLine(line);
  if (!parsed.ok) {
    logEvent('grant_refused', { reason: parsed.reason, entries: null });
    return jsonResponse(422, { ok: false, error: parsed.reason }, cors);
  }
  const first = parsed.grant.entries[0];
  let verdict;
  try {
    verdict = verifyGrant({ input: line, credential, expected: { repo: first.repo, pr: first.pr, sha: first.sha }, now: nowMs });
  } catch {
    verdict = { valid: false, reason: 'malformed' };
  }
  if (!verdict.valid) {
    logEvent('grant_refused', { reason: verdict.reason, entries: null });
    return jsonResponse(422, { ok: false, error: verdict.reason }, cors);
  }
  const grant = verdict.grant;

  let installations;
  try {
    installations = JSON.parse(env.INSTALLATIONS_JSON);
  } catch {
    return jsonResponse(500, { ok: false, error: 'relay_misconfigured' }, cors);
  }

  // Installation tokens first (one per installation, request-scoped): the PR read below
  // is authenticated with them.
  const tokens = new Map(); // installationId -> { token } | { reason }
  const tokenFor = async installationId => {
    if (!tokens.has(installationId)) {
      tokens.set(installationId, await installationToken(gh, env.APP_ID, env.RELAY_APP_PRIVATE_KEY, installationId, nowMs));
    }
    return tokens.get(installationId);
  };

  // All-or-nothing: check EVERY entry first; one bad entry means no comment at all.
  const checks = [];
  for (const entry of grant.entries) {
    const installationId = installations[entry.repo];
    if (!Number.isSafeInteger(Number(installationId)) || Number(installationId) < 1) {
      checks.push({ entry, outcome: { reason: 'relay_misconfigured' } });
      continue;
    }
    const t = await tokenFor(installationId);
    checks.push({ entry, outcome: t.token ? await checkEntry(gh, t.token, entry) : { reason: t.reason } });
  }
  const refused = checks.filter(c => c.outcome.reason);
  if (refused.length) {
    logEvent('entry_refused', {
      entries: entryList(grant),
      results: checks.map(c => ({ repo: c.entry.repo, pr: c.entry.pr, status: 'refused', reason: c.outcome.reason })),
    });
    return jsonResponse(422, {
      ok: false,
      error: 'entry_refused',
      results: checks.map(c => (c.outcome.reason
        ? { repo: c.entry.repo, pr: c.entry.pr, status: 'refused', reason: c.outcome.reason }
        : { repo: c.entry.repo, pr: c.entry.pr, status: 'refused' })),
    }, cors);
  }

  const results = [];
  let failed = false;
  for (const { entry } of checks) {
    const { token } = await tokenFor(installations[entry.repo]);
    const body = grantCommentBody(line, grant.entries, grant.exp);
    const fail = reason => { failed = true; results.push({ repo: entry.repo, pr: entry.pr, status: 'failed', reason }); };
    try {
      const existing = await commentAlreadyPosted(gh, token, entry, line);
      if (existing.error) { fail(existing.error); continue; }
      if (existing.exists) { results.push({ repo: entry.repo, pr: entry.pr, status: 'skipped' }); continue; }
      const posted = await postComment(gh, token, entry, body);
      if (posted.error) { fail(posted.error); continue; }
      results.push({ repo: entry.repo, pr: entry.pr, status: 'posted', commentId: posted.commentId });
    } catch {
      fail('relay_error');
    }
  }

  logEvent('grant_relayed', { entries: entryList(grant), results: results.map(r => `${r.repo}#${r.pr}:${r.status}`) });
  return jsonResponse(failed ? 502 : 200, { ok: !failed, results }, cors);
}

// Request-scoped installation token for the private page's read-only GitHub proxy.
// Returns the token string or null; never logged, never placed in a response.
export function pageGithubToken(env, deps = {}) {
  return async (repo) => {
    let installations;
    try { installations = JSON.parse(env.INSTALLATIONS_JSON); } catch { return null; }
    const id = installations?.[repo];
    if (!Number.isSafeInteger(Number(id)) || Number(id) < 1) return null;
    const gh = ghClient(deps.fetch ?? globalThis.fetch, deps.githubTimeoutMs ?? GITHUB_TIMEOUT_MS);
    const result = await installationToken(gh, env.APP_ID, env.RELAY_APP_PRIVATE_KEY, id, deps.now?.() ?? Date.now());
    return result.token ?? null;
  };
}

import { PLAN_RECORD_PREFIX } from '../src/lib/contract-format.js';
import { relayPlanRecord } from './contract-grants.js';

export const PLAN_RECORD_PATH = '/api/plan-record';

// Machine-to-machine endpoint gated at the edge by a Cloudflare Access non_identity
// service-token policy (grant.jamesmiller.blog/api/plan-record). No browser CORS Origin
// is required or echoed. Verifies both the ES256 planner signature against
// rules/planner-credential.json on the trusted default branch AND an active passkey-signed
// plannerAmendments: true scope grant before posting as sdlc-grant-relay.
export async function handlePlanRecordRequest(request, env, deps = {}) {
  const startedAt = Date.now();
  const fetchFn = deps.fetch ?? ((u, i) => fetch(u, i));
  const gh = ghClient(fetchFn, deps.githubTimeoutMs ?? GITHUB_TIMEOUT_MS);
  const nowMs = deps.now ? deps.now() : Date.now();

  if (request.method !== 'POST') {
    return jsonResponse(405, { ok: false, error: 'method_not_allowed' }, null);
  }
  const contentType = request.headers.get('Content-Type') ?? '';
  if (!/^application\/json\b/.test(contentType)) {
    return jsonResponse(415, { ok: false, error: 'unsupported_media_type' }, null);
  }
  const declared = Number(request.headers.get('Content-Length'));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    return jsonResponse(413, { ok: false, error: 'body_too_large' }, null);
  }
  const bodyBuf = await request.arrayBuffer();
  if (bodyBuf.byteLength > MAX_BODY_BYTES) {
    return jsonResponse(413, { ok: false, error: 'body_too_large' }, null);
  }

  const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  if (rateLimited(ip, nowMs)) {
    logEvent('rate_limited', { ip: ip === 'unknown' ? null : 'present', route: PLAN_RECORD_PATH });
    return jsonResponse(429, { ok: false, error: 'rate_limited' }, null);
  }

  let payload;
  try {
    payload = JSON.parse(new TextDecoder().decode(bodyBuf));
  } catch {
    return jsonResponse(400, { ok: false, error: 'invalid_json' }, null);
  }
  const line = payload && typeof payload === 'object' && !Array.isArray(payload) && typeof payload.line === 'string'
    ? payload.line
    : null;
  if (!line || !line.startsWith(`${PLAN_RECORD_PREFIX} `)) {
    return jsonResponse(400, { ok: false, error: 'expected_plan_record_line' }, null);
  }

  let credential;
  try {
    credential = JSON.parse(env.CREDENTIAL_JSON);
  } catch {
    return jsonResponse(500, { ok: false, error: 'relay_misconfigured' }, null);
  }

  let token;
  let activeRepo;
  const api = async (repo, path, method = 'GET', body) => {
    if (activeRepo && activeRepo !== repo) throw new ContractStoreError('contract_repo_changed');
    if (!path.startsWith(`/repos/${repo}`)) throw new ContractStoreError('invalid_contract_ledger_path');
    if (!token) {
      let installations;
      try { installations = JSON.parse(env.INSTALLATIONS_JSON); } catch { throw new ContractStoreError('installation_token_failed'); }
      const id = installations[repo];
      if (!Number.isSafeInteger(Number(id)) || Number(id) < 1) throw new ContractStoreError('installation_token_failed');
      const result = await installationToken(gh, env.APP_ID, env.RELAY_APP_PRIVATE_KEY, id, nowMs);
      if (!result.token) throw new ContractStoreError('installation_token_failed');
      token = result.token;
      activeRepo = repo;
    }
    const result = await gh(`https://api.github.com${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (result.fail || !result.res.ok) throw classifyGithubError(result);
    try { return await result.res.json(); } catch { throw new ContractStoreError('github_invalid_response'); }
  };

  const result = await relayPlanRecord(
    line,
    credential,
    deps.contractStore || contractGrantStore(api),
    nowMs,
  );
  const confirmed =
    (result.status === 'posted' || result.status === 'skipped') &&
    Number.isSafeInteger(result.ledgerIssue) &&
    result.ledgerIssue >= 1 &&
    Number.isSafeInteger(result.commentId) &&
    result.commentId >= 1;
  const httpStatus = confirmed
    ? 200
    : result.status === 'refused'
      ? 422
      : result.reason === 'github_rate_limited'
        ? 429
        : 502;
  const errorCode = confirmed ? null : (result.reason || 'comment_not_confirmed');
  logEvent('plan_record_relayed', {
    outcome: result.status,
    posted: confirmed,
    reason: errorCode,
    repo: result.repo ?? null,
    ticket: result.ticket ?? null,
    prevHashPrefix: typeof result.prevHash === 'string' ? result.prevHash.slice(0, 12) : null,
    hashPrefix: typeof result.hash === 'string' ? result.hash.slice(0, 12) : null,
    ledgerIssue: confirmed ? result.ledgerIssue : null,
    commentId: confirmed ? result.commentId : null,
    httpStatus,
    durationMs: Math.max(0, Date.now() - startedAt),
  });
  return jsonResponse(
    httpStatus,
    confirmed
      ? {
          ok: true,
          status: result.status,
          repo: result.repo,
          ticket: result.ticket,
          prevHash: result.prevHash,
          hash: result.hash,
          ledgerIssue: result.ledgerIssue,
          commentId: result.commentId,
        }
      : {
          ok: false,
          error: errorCode,
          repo: result.repo ?? null,
          ticket: result.ticket ?? null,
          prevHash: result.prevHash ?? null,
          hash: result.hash ?? null,
          ...(result.retryAfter ? { retryAfter: result.retryAfter } : {}),
        },
    null,
  );
}

export default {
  fetch(request, env) {
    return serveRequest(request, env, {
      grant: handleRequest,
      planRecord: handlePlanRecordRequest,
      githubToken: pageGithubToken(env),
    });
  },
};
