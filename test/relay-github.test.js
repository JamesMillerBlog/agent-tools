// Relay GitHub client behaviour (JAM-358): User-Agent on every call, token-authenticated PR
// read, status codes in reasons, timeouts. Mocked fetch only; throwaway keys; no network.
import { describe, it, expect, beforeEach } from 'vitest';
import { generateKeyPairSync } from 'node:crypto';
import { handleRequest, resetRateLimits, USER_AGENT, GITHUB_TIMEOUT_MS } from '../relay/worker.js';
import { encodeGrant } from '../src/lib/grant.js';
import { makeAuthenticator } from './fixtures/soft-authenticator.js';

const ORIGIN = 'https://james-miller-blog.github.io';
const NOW = new Date('2026-12-20T12:00:00Z');
const TOOLS = 'JamesMillerBlog/agent-tools';
const SHA = 'a'.repeat(40);
const TOKEN = 'ghs_TESTTOKENsentinel0000000000000000';
const auth = makeAuthenticator({ rpId: 'james-miller-blog.github.io', origin: ORIGIN, credentialId: 'gh-cred' });
const PEM = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
const KEY_BODY = PEM.split('\n')[1];
const env = () => ({ ALLOWED_ORIGIN: ORIGIN, CREDENTIAL_JSON: JSON.stringify(auth.credential), APP_ID: '6317207', INSTALLATIONS_JSON: JSON.stringify({ [TOOLS]: 195383939 }), RELAY_APP_PRIVATE_KEY: PEM });
const line = () => encodeGrant(auth.assert({ entries: [{ repo: TOOLS, pr: 7, sha: SHA }], exp: '2026-12-21T11:00:00Z' }));

function mock({ pull = () => ({ status: 200, body: { state: 'open', head: { sha: SHA } } }), mint = () => ({ status: 201, body: { token: TOKEN } }), comments = () => ({ status: 200, body: [] }), post = () => ({ status: 201, body: { id: 5 } }) } = {}) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const u = new URL(String(url));
    const method = init.method ?? 'GET';
    calls.push({ path: u.pathname, method, headers: init.headers ?? {}, signal: init.signal });
    let r;
    if (/\/access_tokens$/.test(u.pathname)) r = mint();
    else if (/\/pulls\/\d+$/.test(u.pathname)) r = pull();
    else if (method === 'POST') r = post();
    else r = comments();
    if (r.throws) throw r.throws;
    if (r.hang) return new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(init.signal.reason)));
    return new Response(JSON.stringify(r.body), { status: r.status });
  };
  return { fetch, calls };
}
const go = (m, extra = {}) => handleRequest(
  new Request('https://grant.jamesmiller.blog/grant', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN, 'CF-Connecting-IP': '203.0.113.5' }, body: JSON.stringify({ line: line() }) }),
  env(), { fetch: m.fetch, now: () => NOW.getTime(), ...extra });

beforeEach(() => resetRateLimits());

describe('every GitHub call', () => {
  it('sends User-Agent sdlc-grant-relay on token mint, PR read, comment list and post', async () => {
    const m = mock();
    const res = await go(m);
    expect(res.status).toBe(200);
    expect(m.calls.map(c => `${c.method} ${c.path.replace(/\d{3,}/, 'N')}`)).toEqual([
      'POST /app/installations/N/access_tokens', 'GET /repos/JamesMillerBlog/agent-tools/pulls/7',
      'GET /repos/JamesMillerBlog/agent-tools/issues/7/comments', 'POST /repos/JamesMillerBlog/agent-tools/issues/7/comments',
    ]);
    for (const c of m.calls) expect(c.headers['User-Agent']).toBe(USER_AGENT);
    expect(USER_AGENT).toBe('sdlc-grant-relay');
  });
  it('mints the installation token first and reads the PR with it', async () => {
    const m = mock();
    await go(m);
    expect(m.calls[0].path).toMatch(/access_tokens$/);
    expect(m.calls[0].headers.Authorization).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/); // app JWT
    const pr = m.calls.find(c => /\/pulls\/7$/.test(c.path));
    expect(pr.headers.Authorization).toBe(`Bearer ${TOKEN}`);
  });
  it('every call carries an abort signal (timeout)', async () => {
    const m = mock();
    await go(m);
    for (const c of m.calls) expect(c.signal).toBeInstanceOf(AbortSignal);
    expect(GITHUB_TIMEOUT_MS).toBe(8000);
  });
});

describe('status codes in reasons', () => {
  it.each([403, 429, 500, 502, 503])('PR read %i -> github_unavailable:%i', async code => {
    const res = await go(mock({ pull: () => ({ status: code, body: { message: 'SECRETISH body' } }) }));
    const body = await res.json();
    expect(res.status).toBe(422);
    expect(body.error).toBe('entry_refused');
    expect(body.results[0].reason).toBe(`github_unavailable:${code}`);
    expect(JSON.stringify(body)).not.toContain('SECRETISH');
  });
  it('PR read 404 stays pr_not_found', async () => {
    const body = await (await go(mock({ pull: () => ({ status: 404, body: {} }) }))).json();
    expect(body.results[0].reason).toBe('pr_not_found');
  });
  it('token mint failure surfaces the status and never reads the PR', async () => {
    const m = mock({ mint: () => ({ status: 401, body: { message: 'Bad credentials' } }) });
    const body = await (await go(m)).json();
    expect(body.results[0].reason).toBe('token_failed:401');
    expect(m.calls.some(c => /\/pulls\//.test(c.path))).toBe(false);
  });
  it('comment list and post failures carry their status', async () => {
    expect((await (await go(mock({ comments: () => ({ status: 403, body: {} }) }))).json()).results[0].reason).toBe('comment_scan_failed:403');
    resetRateLimits();
    expect((await (await go(mock({ post: () => ({ status: 422, body: {} }) }))).json()).results[0].reason).toBe('comment_post_failed:422');
  });
  it('network error is distinguished from a status', async () => {
    const body = await (await go(mock({ pull: () => ({ throws: new TypeError('fetch failed') }) }))).json();
    expect(body.results[0].reason).toBe('github_unavailable:network');
  });
});

describe('timeout', () => {
  it('a hanging PR read is aborted and reported as timeout', async () => {
    const res = await go(mock({ pull: () => ({ hang: true }) }), { githubTimeoutMs: 30 });
    const body = await res.json();
    expect(body.results[0].reason).toBe('github_unavailable:timeout');
  });
  it('a hanging token mint is aborted and reported as timeout', async () => {
    const body = await (await go(mock({ mint: () => ({ hang: true }) }), { githubTimeoutMs: 30 })).json();
    expect(body.results[0].reason).toBe('token_failed:timeout');
  });
});

describe('no secrets in reasons or logs', () => {
  it('responses never contain the token, the key or upstream bodies', async () => {
    for (const m of [mock(), mock({ pull: () => ({ status: 403, body: { message: TOKEN + KEY_BODY } }) }), mock({ mint: () => ({ status: 500, body: { token: TOKEN } }) })]) {
      resetRateLimits();
      const text = await (await go(m)).text();
      expect(text).not.toContain(TOKEN);
      expect(text).not.toContain(KEY_BODY);
      for (const r of JSON.parse(text).results ?? []) if (r.reason) expect(r.reason).toMatch(/^[a-z_]+(:(\d{3}|timeout|network|invalid))?$/);
    }
  });
});
