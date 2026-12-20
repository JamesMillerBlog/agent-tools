// S3.7 relay tests: Cloudflare Worker handler with mocked fetch and the S3.1 software
// authenticator. No network, no Cloudflare, no GitHub; every key here is a throwaway
// generated at runtime (never committed). Repo suite runs under vitest (npm test).
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateKeyPairSync, verify as cryptoVerify, createPublicKey } from 'node:crypto';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
import {
  handleRequest, buildAppJwt, pemToRsaPrivateJwk, grantCommentBody,
  resetRateLimits, MAX_BODY_BYTES, RATE_PER_IP,
} from '../relay/worker.js';
import { encodeGrant } from '../src/lib/grant.js';
import { extractGrantLine } from '../src/lib/grant-comment.js';
import { makeAuthenticator } from './fixtures/soft-authenticator.js';

const repoDir = fileURLToPath(new URL('..', import.meta.url));

const ORIGIN = 'https://james-miller-blog.github.io';
const RPID = 'james-miller-blog.github.io';
const NOW = new Date('2026-12-20T12:00:00Z');
const EXP = '2026-12-21T11:00:00Z'; // 23h ahead, inside the 24h cap
const TOOLS = 'JamesMillerBlog/agent-tools';
const BLOG = 'JamesMillerBlog/blog';
const A = 'a'.repeat(40);
const C = 'c'.repeat(40);
const INSTALL_TOKEN_SENTINEL = 'ghs_TESTINSTALLTOKENsentinel0000000000';

const auth = makeAuthenticator({ rpId: RPID, origin: ORIGIN, credentialId: 'relay-test-cred' });
const { privateKey: relayAppKey, publicKey: relayAppPub } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const APP_PEM = relayAppKey.export({ type: 'pkcs8', format: 'pem' });
const APP_ID = 999;
const INSTALLATIONS = { [TOOLS]: 111, [BLOG]: 222 };

const env = () => ({
  ALLOWED_ORIGIN: ORIGIN,
  CREDENTIAL_JSON: JSON.stringify(auth.credential),
  APP_ID,
  INSTALLATIONS_JSON: JSON.stringify(INSTALLATIONS),
  RELAY_APP_PRIVATE_KEY: APP_PEM,
});

const signed = (entries, over = {}) => encodeGrant(auth.assert({ entries, exp: EXP, ...over }));
const sortE = e => [...e].sort((x, y) => (x.repo < y.repo ? -1 : x.repo > y.repo ? 1 : x.pr - y.pr));

function post(line, over = {}) {
  const headers = { 'Content-Type': 'application/json', Origin: over.origin ?? ORIGIN, 'CF-Connecting-IP': over.ip ?? '203.0.113.9' };
  const method = over.method ?? 'POST';
  const body = JSON.stringify(over.body ?? { line });
  const init = { method, headers, ...(method === 'GET' || method === 'HEAD' ? {} : { body }) };
  return new Request(`https://relay.example${over.path ?? '/grant'}`, init);
}

function call(line, over = {}) {
  return handleRequest(post(line, over), over.env ?? env(), { fetch: over.fetch ?? github(), now: () => NOW.getTime() });
}

// Mocked GitHub API. Records every call; comment posts persist so replay is naturally idempotent.
function github({ prs = {}, comments = {}, fail = {} } = {}) {
  const state = { prs: { [`${TOOLS}#7`]: { state: 'open', head: A }, [`${BLOG}#3`]: { state: 'open', head: C }, ...prs }, comments, calls: [] };
  let nextId = 1;
  const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status });
  state.fetch = async (url, init = {}) => {
    const u = new URL(String(url));
    const method = init.method ?? 'GET';
    state.calls.push({ path: u.pathname, method, body: init.body ?? null, auth: init.headers?.Authorization ?? null });
    let m;
    if ((m = /^\/repos\/([^/]+\/[^/]+)\/pulls\/(\d+)$/.exec(u.pathname)) && method === 'GET') {
      const pr = state.prs[`${m[1]}#${m[2]}`];
      return pr ? json({ state: pr.state, head: { sha: pr.head }, number: Number(m[2]) }) : json({ message: 'Not Found' }, 404);
    }
    if ((m = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(u.pathname)) && method === 'POST') {
      if (fail.tokenMint) return json({ message: 'nope' }, 401);
      return json({ token: INSTALL_TOKEN_SENTINEL, expires_at: EXP });
    }
    if ((m = /^\/repos\/([^/]+\/[^/]+)\/issues\/(\d+)\/comments$/.exec(u.pathname))) {
      const key = `${m[1]}#${m[2]}`;
      if (method === 'GET') return json(state.comments[key] ?? []);
      if (method === 'POST') {
        if (fail.commentPost) return json({ message: 'nope' }, 500);
        const created = { id: nextId++, body: JSON.parse(init.body).body };
        (state.comments[key] ??= []).push(created);
        return json(created, 201);
      }
    }
    throw new Error(`unexpected GitHub call ${method} ${u.pathname}`);
  };
  return state;
}

const postedBodies = g => g.calls.filter(c => c.method === 'POST' && c.path.endsWith('/comments')).map(c => JSON.parse(c.body).body);
const pullCalls = g => g.calls.filter(c => /^\/repos\//.test(c.path) && /\/pulls\/\d+$/.test(c.path));
const commentPosts = g => g.calls.filter(c => c.method === 'POST' && /\/issues\/\d+\/comments$/.test(c.path));
const tokenMints = g => g.calls.filter(c => c.path.includes('/access_tokens'));

beforeEach(() => resetRateLimits());

describe('request-level rejections', () => {
  it('rejects a non-POST method', async () => {
    const g = github();
    const res = await handleRequest(post(signed([{ repo: TOOLS, pr: 7, sha: A }]), { method: 'GET' }), env(), { fetch: g.fetch, now: () => NOW.getTime() });
    expect(res.status).toBe(405);
    expect(g.calls.length).toBe(0);
  });

  it('rejects a body over 16 KB', async () => {
    const g = github();
    const fat = { line: signed([{ repo: TOOLS, pr: 7, sha: A }]), pad: 'x'.repeat(MAX_BODY_BYTES) };
    const res = await handleRequest(post(fat.line, { body: fat }), env(), { fetch: g.fetch, now: () => NOW.getTime() });
    expect(res.status).toBe(413);
    expect(g.calls.length).toBe(0);
  });

  it('rejects a wrong content type', async () => {
    const g = github();
    const req = new Request('https://relay.example/grant', { method: 'POST', headers: { 'Content-Type': 'text/plain', Origin: ORIGIN }, body: 'hi' });
    const res = await handleRequest(req, env(), { fetch: g.fetch, now: () => NOW.getTime() });
    expect(res.status).toBe(415);
  });

  it('rejects a wrong origin with no CORS grant', async () => {
    const g = github();
    const res = await call(signed([{ repo: TOOLS, pr: 7, sha: A }]), { origin: 'https://evil.example', fetch: g.fetch });
    expect(res.status).toBe(403);
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
    expect(g.calls.length).toBe(0);
  });

  it('answers OPTIONS only for the allowed origin', async () => {
    const good = await handleRequest(post('', { method: 'OPTIONS' }), env(), { now: () => NOW.getTime() });
    expect(good.status).toBe(204);
    expect(good.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    expect(good.headers.get('access-control-allow-methods')).toBe('POST, OPTIONS');
    const bad = await handleRequest(post('', { method: 'OPTIONS', origin: 'https://evil.example' }), env(), { now: () => NOW.getTime() });
    expect(bad.status).toBe(204);
    expect(bad.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('404s off /grant', async () => {
    const res = await call(signed([{ repo: TOOLS, pr: 7, sha: A }]), { path: '/other' });
    expect(res.status).toBe(404);
  });
});

describe('grant-level rejections (no side effects)', () => {
  const g = () => github();
  const refused = async (line, want) => {
    const mock = g();
    const res = await call(line, { fetch: mock.fetch });
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.error).toBe(want);
    // Nothing reached GitHub: no PR reads, no token mint, no comment.
    expect(mock.calls.length).toBe(0);
    return body;
  };

  it('bad signature', async () => {
    const other = makeAuthenticator({ rpId: RPID, origin: ORIGIN, credentialId: 'relay-test-cred' });
    await refused(encodeGrant(other.assert({ entries: [{ repo: TOOLS, pr: 7, sha: A }], exp: EXP })), 'bad_signature');
  });

  it('other credential id', async () => {
    const line = signed([{ repo: TOOLS, pr: 7, sha: A }], { credId: 'someone-else' });
    await refused(line, 'credential_id_mismatch');
  });

  it('expired', async () => {
    await refused(signed([{ repo: TOOLS, pr: 7, sha: A }], { exp: '2026-12-20T11:59:59Z' }), 'expired');
  });

  it('exp more than 24 h ahead', async () => {
    await refused(signed([{ repo: TOOLS, pr: 7, sha: A }], { exp: '2026-12-21T12:00:01Z' }), 'exp_too_far');
  });

  it('11 entries', async () => {
    const eleven = sortE(Array.from({ length: 11 }, (_, i) => ({ repo: TOOLS, pr: i + 1, sha: A })));
    await refused(signed(eleven), 'too_many_entries');
  });

  it('duplicate entries', async () => {
    await refused(signed([{ repo: TOOLS, pr: 7, sha: A }, { repo: TOOLS, pr: 7, sha: A }]), 'duplicate_entries');
  });

  it('repo outside the allowlist', async () => {
    // The signer would have to produce this; the format itself forbids other repos.
    const grant = auth.assert({ entries: [{ repo: TOOLS, pr: 7, sha: A }], exp: EXP });
    const raw = JSON.parse(Buffer.from(grant && Buffer.from(encodeGrant(grant).split(' ')[1], 'base64url')).toString());
    raw.entries = [{ repo: 'JamesMillerBlog/other', pr: 1, sha: A }];
    const forged = `sdlc-grant-v2 ${Buffer.from(JSON.stringify(raw)).toString('base64url')}`;
    await refused(forged, 'malformed');
  });

  it('garbage that is not a grant line', async () => {
    const res = await call('hello world', { fetch: g().fetch });
    expect(res.status).toBe(400);
  });
});

describe('entry-level all-or-nothing', () => {
  it('stale head on one of two entries: NO comment posted anywhere', async () => {
    const mock = github({ prs: { [`${TOOLS}#7`]: { state: 'open', head: 'f'.repeat(40) } } });
    const res = await call(signed([{ repo: TOOLS, pr: 7, sha: A }, { repo: BLOG, pr: 3, sha: C }]), { fetch: mock.fetch });
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.error).toBe('entry_refused');
    expect(body.results).toEqual([
      { repo: TOOLS, pr: 7, status: 'refused', reason: 'stale_head' },
      { repo: BLOG, pr: 3, status: 'refused' },
    ]);
    // Both PRs were checked, but nothing was ever posted and no token was minted.
    expect(pullCalls(mock).length).toBe(2);
    expect(commentPosts(mock).length).toBe(0);
    expect(tokenMints(mock).length).toBe(0);
  });

  it('closed PR refuses the whole batch', async () => {
    const mock = github({ prs: { [`${TOOLS}#7`]: { state: 'closed', head: A } } });
    const res = await call(signed([{ repo: TOOLS, pr: 7, sha: A }]), { fetch: mock.fetch });
    expect(res.status).toBe(422);
    expect((await res.json()).results[0].reason).toBe('closed_pr');
    expect(commentPosts(mock).length).toBe(0);
  });

  it('unknown PR refuses with pr_not_found', async () => {
    const mock = github({ prs: { [`${TOOLS}#7`]: undefined } });
    const res = await call(signed([{ repo: TOOLS, pr: 7, sha: A }]), { fetch: mock.fetch });
    expect(res.status).toBe(422);
    expect((await res.json()).results[0].reason).toBe('pr_not_found');
  });
});

describe('happy path and posting', () => {
  it('posts one fixed-template comment per entry with per-entry results', async () => {
    const mock = github();
    const line = signed([{ repo: TOOLS, pr: 7, sha: A }, { repo: BLOG, pr: 3, sha: C }]);
    const res = await call(line, { fetch: mock.fetch });
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    const body = await res.json();
    expect(body).toEqual({
      ok: true,
      results: [
        { repo: TOOLS, pr: 7, status: 'posted', commentId: 1 },
        { repo: BLOG, pr: 3, status: 'posted', commentId: 2 },
      ],
    });
    // Fixed template only: visible text from the verified entries/exp, signed line hidden.
    const bodies = postedBodies(mock);
    const entries = [{ repo: TOOLS, pr: 7, sha: A }, { repo: BLOG, pr: 3, sha: C }];
    expect(bodies).toEqual([grantCommentBody(line, entries, EXP), grantCommentBody(line, entries, EXP)]);
    expect(bodies[0]).toBe(`Grant from James (passkey) for 2 PRs, expires Mon 21 Dec 2026 11:00 UTC:\n- ${TOOLS}#7 @ aaaaaaa\n- ${BLOG}#3 @ ccccccc\n\n<!-- ${line} -->`);
    expect(extractGrantLine(bodies[0])).toBe(line);
    // Per-repo installation used, authenticated with the minted token.
    expect(tokenMints(mock).map(c => c.path)).toEqual(['/app/installations/111/access_tokens', '/app/installations/222/access_tokens']);
    for (const c of commentPosts(mock)) expect(c.auth).toBe(`Bearer ${INSTALL_TOKEN_SENTINEL}`);
  });

  it('ignores user-supplied template/body fields: never posts anything but the verified line', async () => {
    const mock = github();
    const line = signed([{ repo: TOOLS, pr: 7, sha: A }]);
    const res = await call(line, { fetch: mock.fetch, body: { line, template: 'PWNED {{body}}', body: 'attacker text', repo: BLOG } });
    expect(res.status).toBe(200);
    expect(postedBodies(mock)).toEqual([grantCommentBody(line, [{ repo: TOOLS, pr: 7, sha: A }], EXP)]);
    expect(postedBodies(mock)[0]).toBe(`Grant from James (passkey) for ${TOOLS}#7 @ aaaaaaa, expires Mon 21 Dec 2026 11:00 UTC\n\n<!-- ${line} -->`);
    expect(postedBodies(mock)[0]).not.toMatch(/PWNED|attacker/);
  });

  it('replay is idempotent: identical comment already there means skip', async () => {
    const mock = github();
    const line = signed([{ repo: TOOLS, pr: 7, sha: A }]);
    const first = await call(line, { fetch: mock.fetch });
    expect((await first.json()).results[0].status).toBe('posted');
    const second = await call(line, { fetch: mock.fetch });
    expect(second.status).toBe(200);
    expect((await second.json()).results).toEqual([{ repo: TOOLS, pr: 7, status: 'skipped' }]);
    expect(commentPosts(mock).length).toBe(1);
  });

  it('idempotent by the hidden line: an old-format or differently worded comment with the same line skips', async () => {
    const line = signed([{ repo: TOOLS, pr: 7, sha: A }]);
    for (const existing of [line, `anything at all\n<!-- ${line} -->`]) {
      const mock = github({ comments: { [`${TOOLS}#7`]: [{ id: 5, body: existing }] } });
      const res = await call(line, { fetch: mock.fetch });
      expect((await res.json()).results).toEqual([{ repo: TOOLS, pr: 7, status: 'skipped' }]);
      expect(commentPosts(mock).length).toBe(0);
    }
  });

  it('a comment POST failure is reported per entry without failing the other entries', async () => {
    const mock = github({ fail: { commentPost: true } });
    const res = await call(signed([{ repo: TOOLS, pr: 7, sha: A }, { repo: BLOG, pr: 3, sha: C }]), { fetch: mock.fetch });
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.results.every(r => r.status === 'failed' && r.reason === 'comment_post_failed')).toBe(true);
  });
});

describe('rate limiting', () => {
  it('per-IP: allows RATE_PER_IP per minute then 429', async () => {
    const mock = github();
    let last;
    for (let i = 0; i < RATE_PER_IP + 1; i++) {
      last = await call('garbage', { fetch: mock.fetch });
    }
    expect(last.status).toBe(429);
    expect((await last.json()).error).toBe('rate_limited');
  });

  it('a different IP is not affected', async () => {
    const mock = github();
    for (let i = 0; i < RATE_PER_IP; i++) await call('garbage', { fetch: mock.fetch, ip: '198.51.100.4' });
    const other = await call('garbage', { fetch: mock.fetch, ip: '198.51.100.5' });
    expect(other.status).toBe(400); // past the limiter, rejected for being garbage
  });
});

describe('secrets never leak', () => {
  afterEach(() => vi.restoreAllMocks());

  it('success and error responses and logs contain no key or token', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const pemFragment = APP_PEM.split('\n')[1].slice(0, 48);
    const good = github();
    const line = signed([{ repo: TOOLS, pr: 7, sha: A }, { repo: BLOG, pr: 3, sha: C }]);
    const okRes = await call(line, { fetch: good.fetch });
    const okText = await okRes.text();
    const badRes = await call(signed([{ repo: TOOLS, pr: 7, sha: A }], { exp: '2026-12-20T11:59:59Z' }), { fetch: good.fetch });
    const badText = await badRes.text();
    const refusedRes = await call(line, { fetch: github({ prs: { [`${TOOLS}#7`]: { state: 'open', head: 'f'.repeat(40) } } }).fetch });
    const refusedText = await refusedRes.text();
    for (const text of [okText, badText, refusedText]) {
      expect(text).not.toContain(INSTALL_TOKEN_SENTINEL);
      expect(text).not.toContain(pemFragment);
      expect(text).not.toContain('PRIVATE KEY');
    }
    for (const callArgs of spy.mock.calls) {
      const logged = JSON.stringify(callArgs);
      expect(logged).not.toContain(INSTALL_TOKEN_SENTINEL);
      expect(logged).not.toContain(pemFragment);
      expect(logged).not.toContain(line); // the grant line itself is never logged
      expect(logged).not.toContain('PRIVATE KEY');
    }
    // The JWT sent to GitHub is not the installation token and not the app key.
    const jwtAuth = tokenMints(good).map(c => c.auth).join(' ');
    expect(jwtAuth).not.toContain(INSTALL_TOKEN_SENTINEL);
    expect(jwtAuth).not.toContain(pemFragment);
  });
});

describe('GitHub App JWT (throwaway key)', () => {
  it('mints a valid RS256 JWT that verifies against the public key', async () => {
    const jwk = pemToRsaPrivateJwk(APP_PEM);
    expect(jwk.kty).toBe('RSA');
    const jwt = await buildAppJwt(APP_ID, jwk, NOW.getTime());
    const [h, p, s] = jwt.split('.');
    const pub = createPublicKey(relayAppPub.export({ type: 'spki', format: 'pem' }));
    const sig = Buffer.from(s, 'base64url');
    const verified = cryptoVerify('sha256', Buffer.from(`${h}.${p}`), pub, sig);
    expect(verified).toBe(true);
    const payload = JSON.parse(Buffer.from(p, 'base64url').toString('utf8'));
    expect(payload.iss).toBe(String(APP_ID));
    expect(payload.exp - payload.iat).toBeLessThanOrEqual(600); // short-lived
    expect(payload.exp).toBeGreaterThan(Math.floor(NOW.getTime() / 1000));
  });

  it('rejects a non-PEM private key', () => {
    expect(() => pemToRsaPrivateJwk('not a pem')).toThrow();
  });
});

describe('bundling and config drift', () => {
  it('imports src/lib/grant.js rather than copying verification logic', () => {
    const src = readFileSync(join(repoDir, 'relay/worker.js'), 'utf8');
    const spec = /from\s+'(\.\.\/src\/lib\/grant\.js)'/.exec(src);
    expect(spec).not.toBeNull();
    expect(existsSync(resolve(join(repoDir, 'relay'), spec[1]))).toBe(true);
    // No reimplemented verification: those primitives would have to appear here.
    expect(src).not.toMatch(/createVerify|createPublicKey|createSign/);
    expect(src).not.toMatch(/buildChallenge/);
    expect(src).not.toContain('sdlc-grant-v2\\n'); // no hand-rolled challenge string
  });

  it('wrangler.toml CREDENTIAL_JSON equals rules/grant-credential.json', () => {
    const toml = readFileSync(join(repoDir, 'relay/wrangler.toml'), 'utf8');
    const m = /CREDENTIAL_JSON = '(.*)'/.exec(toml);
    expect(m).not.toBeNull();
    const registered = JSON.parse(readFileSync(join(repoDir, 'rules/grant-credential.json'), 'utf8'));
    expect(JSON.parse(m[1])).toEqual(registered);
  });

  it('the page-relay patch applies cleanly to the untouched grant page source', () => {
    const { execFileSync } = require('node:child_process');
    execFileSync('git', ['apply', '--check', join(repoDir, 'patches/s3c/page-relay.patch')], { cwd: repoDir });
  });
});
