// S3.4 local one-approval flow: receiver, grant-request, page request mode, grant-post. vitest (repo runner).
import { describe, it, expect, afterEach } from 'vitest';
import { request as httpRequest } from 'node:http';
import { mkdtempSync, statSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import vm from 'node:vm';
import { createReceiver } from '../bin/lib/grant-receiver.mjs';
import { main as requestMain, saveGrant } from '../bin/grant-request.mjs';
import { main as postMain } from '../bin/grant-post.mjs';
import { withContainer, cleanEnv } from '../bin/lib/container.mjs';
import { checkGrantForRequest, isValidReturn, newNonce, newReturnUrl, parseEntryArgs, parseExpHours, resolveEntry, blockingReasons, RETURN_RE } from '../src/lib/grant-flow.js';
import { encodeGrant, buildChallenge } from '../src/lib/grant.js';
import { createApp, validReturn, parseRequest, RETURN_RE as PAGE_RETURN_RE } from '../grant-page-src/grant.js';
import { makeAuthenticator, b64u } from './fixtures/soft-authenticator.js';
import { makeDocument, GRANT_IDS } from './fixtures/fake-dom.js';

const TOOLS = 'JamesMillerBlog/agent-tools';
const BLOG = 'JamesMillerBlog/blog';
const ORIGIN = 'https://grants.example';
const sha = c => c.repeat(40);
const NOW = Date.parse('2026-12-20T12:00:00Z');
const EXP = '2026-12-20T14:00:00Z';
const auth = makeAuthenticator({ rpId: 'grants.example', origin: ORIGIN, credentialId: b64u(Buffer.from('cred-1')) });
const tmp = () => mkdtempSync(join(tmpdir(), 's34-'));
const entriesA = [{ repo: TOOLS, pr: 5, sha: sha('a') }, { repo: BLOG, pr: 7, sha: sha('b') }];
const lineFor = (entries = entriesA, exp = EXP, over = {}) => encodeGrant(auth.assert({ entries, exp, ...over }));
const creds = () => new Map([[TOOLS, auth.credential], [BLOG, auth.credential]]);
const heads = (e = entriesA) => new Map(e.map(x => [`${x.repo}#${x.pr}`, x.sha]));

// ---- low-level HTTP client so Host and Origin can be forged ----
function http(port, { method = 'GET', path, headers = {}, body }) {
  return new Promise(resolve => {
    const req = httpRequest({ host: '127.0.0.1', port, method, path, headers }, res => {
      let text = ''; res.on('data', c => { text += c; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on('error', e => resolve({ error: e.code ?? String(e) }));
    if (body !== undefined) req.write(body);
    req.end();
  });
}

const open = [];
afterEach(() => { while (open.length) open.pop().close(); });
async function startReceiver({ check, dir = join(tmp(), 'grants'), timeoutMs } = {}) {
  const r = createReceiver({ check: check ?? (async line => checkGrantForRequest({ line, request: { entries: entriesA, exp: EXP }, heads: heads(), credentials: creds(), now: NOW })), save: line => saveGrant(line, dir), timeoutMs });
  open.push(r);
  const info = await r.start();
  const post = (over = {}) => http(info.port, { method: 'POST', path: `/r/${info.nonce}/post`, headers: { Origin: `http://127.0.0.1:${info.port}`, 'Content-Type': 'text/plain', ...over.headers }, body: over.body ?? lineFor(), ...(over.path ? { path: over.path } : {}) });
  return { r, info, dir, post };
}

describe('receiver', () => {
  it('accepts a valid grant, writes it mode 0600 in a 0700 dir, then closes', async () => {
    const t = await startReceiver();
    const line = lineFor();
    const res = await t.post({ body: line });
    expect(res.status).toBe(200);
    const out = await t.r.result;
    expect(out.ok).toBe(true);
    expect(statSync(out.path).mode & 0o777).toBe(0o600);
    expect(statSync(t.dir).mode & 0o777).toBe(0o700);
    expect(readFileSync(out.path, 'utf8').trim()).toBe(line);
    const again = await t.post();
    expect(Boolean(again.error) || again.status === 410).toBe(true);
    expect(readdirSync(t.dir)).toHaveLength(1);
  });
  it('rejects a bad nonce without spending the shot', async () => {
    const t = await startReceiver();
    const bad = await t.post({ path: `/r/${newNonce()}/post` });
    expect(bad.status).toBe(404);
    expect((await t.post()).status).toBe(200);
  });
  it('rejects wrong Host on GET and POST', async () => {
    const t = await startReceiver();
    expect((await http(t.info.port, { path: `/r/${t.info.nonce}`, headers: { Host: 'evil.example' } })).status).toBe(403);
    expect((await t.post({ headers: { Host: `localhost:${t.info.port}` } })).status).toBe(403);
    expect((await t.post({ headers: { Host: `127.0.0.1.evil.example:${t.info.port}` } })).status).toBe(403);
    expect((await t.post()).status).toBe(200);
  });
  it('rejects wrong or missing Origin', async () => {
    const t = await startReceiver();
    expect((await t.post({ headers: { Origin: 'https://grants.example' } })).status).toBe(403);
    expect((await http(t.info.port, { method: 'POST', path: `/r/${t.info.nonce}/post`, body: lineFor() })).status).toBe(403);
    expect(existsSync(t.dir)).toBe(false);
  });
  it('rejects oversize bodies (declared and streamed) and writes nothing', async () => {
    const big = 'x'.repeat(16 * 1024 + 1);
    const t = await startReceiver();
    expect((await t.post({ body: big })).status).toBe(413);
    expect((await t.r.result).ok).toBe(false);
    expect(existsSync(t.dir)).toBe(false);
    const t2 = await startReceiver();
    const res = await http(t2.info.port, { method: 'POST', path: `/r/${t2.info.nonce}/post`, headers: { Origin: `http://127.0.0.1:${t2.info.port}`, 'Transfer-Encoding': 'chunked' }, body: big });
    expect(res.status ?? res.error).toBeTruthy();
    expect((await t2.r.result).ok).toBe(false);
    expect(existsSync(t2.dir)).toBe(false);
  });
  it('a second POST finds the receiver spent', async () => {
    const t = await startReceiver();
    await t.post({ body: 'garbage' });
    const second = await t.post();
    expect(Boolean(second.error) || second.status === 410).toBe(true);
    expect(existsSync(t.dir)).toBe(false);
  });
  it.each([
    ['other entries', () => lineFor([{ repo: TOOLS, pr: 99, sha: sha('a') }])],
    ['a superset of the entries', () => lineFor([...entriesA, { repo: TOOLS, pr: 6, sha: sha('c') }].sort((a, b) => (a.repo < b.repo ? -1 : a.repo > b.repo ? 1 : a.pr - b.pr)))],
    ['a stale head', () => lineFor([{ repo: TOOLS, pr: 5, sha: sha('f') }, entriesA[1]])],
    ['another exp', () => lineFor(entriesA, '2026-12-20T13:00:00Z')],
    ['a bad signature', () => lineFor(entriesA, EXP, { key: makeAuthenticator().privateKey })],
    ['an expired exp', () => lineFor(entriesA, '2026-12-20T11:00:00Z')],
  ])('rejects a grant with %s and writes nothing', async (_n, make) => {
    const t = await startReceiver();
    const res = await t.post({ body: make() });
    expect(res.status).toBe(422);
    expect((await t.r.result).ok).toBe(false);
    expect(existsSync(t.dir)).toBe(false);
  });
  it('rejects when the live head moved since the request', async () => {
    const moved = heads(); moved.set(`${BLOG}#7`, sha('9'));
    const t = await startReceiver({ check: async line => checkGrantForRequest({ line, request: { entries: entriesA, exp: EXP }, heads: moved, credentials: creds(), now: NOW }) });
    const res = await t.post();
    expect(res.status).toBe(422);
    expect(res.text).toMatch(/stale_head/);
  });
  it('rejects an expired request (clock past exp)', () => {
    const r = checkGrantForRequest({ line: lineFor(), request: { entries: entriesA, exp: EXP }, heads: heads(), credentials: creds(), now: Date.parse('2026-12-20T15:00:00Z') });
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/expired/);
  });
  it('times out', async () => {
    const t = await startReceiver({ timeoutMs: 30 });
    expect((await t.r.result).reason).toMatch(/timed out/);
  });
  it('serves only its own page and script with a strict CSP', async () => {
    const t = await startReceiver();
    const page = await http(t.info.port, { path: `/r/${t.info.nonce}` });
    expect(page.status).toBe(200);
    expect(page.headers['content-security-policy']).toContain("script-src 'self'");
    expect(page.headers['cache-control']).toBe('no-store');
    expect(page.text).not.toMatch(/https?:\/\//);
    const js = await http(t.info.port, { path: `/r/${t.info.nonce}/receive.js` });
    expect(js.status).toBe(200);
    expect(js.text).not.toMatch(/https?:\/\/|innerHTML/);
    expect((await http(t.info.port, { path: '/favicon.ico' })).status).toBe(404);
  });
});

describe('receiver page as a browser runs it', () => {
  it('page script src resolves to the served script, and the script posts the fragment grant to its own /post', async () => {
    const t = await startReceiver();
    const pageUrl = t.info.returnUrl;
    const page = await http(t.info.port, { path: new URL(pageUrl).pathname });
    const src = /<script src="([^"]+)"/.exec(page.text)[1];
    const scriptUrl = new URL(src, pageUrl);
    expect(scriptUrl.origin).toBe(`http://127.0.0.1:${t.info.port}`);
    const js = await http(t.info.port, { path: scriptUrl.pathname });
    expect(js.status).toBe(200);
    const line = lineFor();
    const status = { textContent: '' };
    const location = { href: `${pageUrl}#${encodeURIComponent(line)}`, hash: `#${encodeURIComponent(line)}`, pathname: new URL(pageUrl).pathname };
    let replaced;
    const sandbox = {
      location, document: { getElementById: () => status }, history: { replaceState: (...a) => { replaced = a; } },
      fetch: async (u, init) => {
        const target = new URL(u, pageUrl);
        const r = await http(t.info.port, { method: init.method, path: target.pathname, headers: { Origin: `http://127.0.0.1:${t.info.port}`, ...init.headers }, body: init.body });
        return { ok: r.status === 200, text: async () => r.text };
      },
      decodeURIComponent, URL,
    };
    vm.createContext(sandbox);
    await vm.runInContext(js.text, sandbox);
    expect(status.textContent).toMatch(/accepted/);
    expect(replaced[2]).toBe(location.pathname); // fragment cleared from the address bar
    const out = await t.r.result;
    expect(out.ok).toBe(true);
    expect(statSync(out.path).mode & 0o777).toBe(0o600);
    expect(readFileSync(out.path, 'utf8').trim()).toBe(line);
  });
});

describe('flow helpers', () => {
  it('parses entries, caps and refuses other repos', () => {
    expect(parseEntryArgs([`${TOOLS}#5`, `${BLOG}#7@${'AB'.repeat(4)}`])).toEqual([{ repo: TOOLS, pr: 5, sha: null }, { repo: BLOG, pr: 7, sha: 'abababab' }]);
    expect(() => parseEntryArgs([])).toThrow();
    expect(() => parseEntryArgs(Array.from({ length: 11 }, (_, i) => `${TOOLS}#${i + 1}`))).toThrow();
    expect(() => parseEntryArgs(['evil/repo#1'])).toThrow(/not allowed/);
    expect(() => parseEntryArgs([`${TOOLS}#1`, `${TOOLS}#1`])).toThrow(/duplicate/);
    expect(() => parseEntryArgs(['nonsense'])).toThrow();
  });
  it('exp hours default 2, max 24', () => {
    expect(parseExpHours(undefined)).toBe(2);
    expect(parseExpHours('24')).toBe(24);
    expect(() => parseExpHours('25')).toThrow();
    expect(() => parseExpHours('0')).toThrow();
  });
  it('@sha must equal the current head', () => {
    expect(resolveEntry({ repo: TOOLS, pr: 1, sha: 'aaaaaaa' }, sha('a')).sha).toBe(sha('a'));
    expect(() => resolveEntry({ repo: TOOLS, pr: 1, sha: 'bbbbbbb' }, sha('a'))).toThrow(/not the current head/);
  });
  it('only grant-valid reasons are ignored', () => {
    expect(blockingReasons(['check pending: sdlc / grant-valid', 'required check missing: sdlc / grant-valid'])).toEqual([]);
    expect(blockingReasons(['check failed: test', '1 unresolved review thread(s)', 'check failed: sdlc / grant-valid'])).toEqual(['check failed: test', '1 unresolved review thread(s)']);
  });
});

// ---- grant-request end to end with a fake browser that signs and POSTs to the receiver ----
function fakeApi({ db, credential = auth.credential } = {}) {
  return async (path, accept) => {
    const pr = /^\/repos\/([^/]+\/[^/]+)\/pulls\/(\d+)$/.exec(path);
    if (pr) { const p = db[`${pr[1]}#${pr[2]}`]; if (!p) throw new Error('HTTP 404'); return p; }
    if (/^\/repos\/[^/]+\/[^/]+\/compare\/.+/.test(path)) return { status: 'ahead', behind_by: 0 };
    if (/\/contents\/rules\/grant-credential\.json\?ref=main$/.test(path)) { expect(accept).toContain('raw'); return JSON.stringify(credential); }
    throw new Error(`unexpected path ${path}`);
  };
}
const dbA = () => ({ [`${TOOLS}#5`]: { state: 'open', head: { sha: sha('a') } }, [`${BLOG}#7`]: { state: 'open', head: { sha: sha('b') } } });
const ready = { reasons: [] };
function capture() { const o = []; const e = []; return { o, e, stdout: s => o.push(s), stderr: s => e.push(s) }; }

describe('grant-request', () => {
  it('end to end: page URL carries entries, exp and loopback return; grant saved 0600', async () => {
    const dir = join(tmp(), 'g'); const c = capture(); let pageUrl;
    const code = await requestMain([`${TOOLS}#5`, `${BLOG}#7`, '--exp-hours', '2'], {
      api: fakeApi({ db: dbA() }), now: () => NOW, grantsDir: dir, ...c,
      readiness: async (repo, prs) => new Map(prs.map(p => [p, { reasons: ['check pending: sdlc / grant-valid'] }])),
      open: async url => {
        pageUrl = url;
        const u = new URL(url);
        expect(u.origin).toBe(ORIGIN);
        const entries = u.searchParams.get('entries').split(',').map(x => { const m = /^(.+)#(\d+)@(.+)$/.exec(x); return { repo: m[1], pr: Number(m[2]), sha: m[3] }; });
        const exp = u.searchParams.get('exp');
        expect(exp).toBe(EXP);
        const ret = u.searchParams.get('return');
        expect(isValidReturn(ret)).toBe(true);
        const port = Number(new URL(ret).port);
        const res = await http(port, { method: 'POST', path: `${new URL(ret).pathname}/post`, headers: { Origin: `http://127.0.0.1:${port}` }, body: encodeGrant(auth.assert({ entries, exp })) });
        expect(res.status).toBe(200);
      },
    });
    expect(code, c.e.join('\n')).toBe(0);
    const saved = readdirSync(dir);
    expect(saved).toHaveLength(1);
    expect(statSync(join(dir, saved[0])).mode & 0o777).toBe(0o600);
    expect(c.o.join('\n')).toContain(join(dir, saved[0]));
    expect(pageUrl).toBeTruthy();
  });
  it('refuses a requested @sha that is not the current head, before anything else', async () => {
    const c = capture(); let started = false;
    const code = await requestMain([`${TOOLS}#5@${sha('c')}`], { api: fakeApi({ db: dbA() }), now: () => NOW, grantsDir: tmp(), ...c, readiness: async () => { started = true; return new Map(); } });
    expect(code).toBe(1);
    expect(started).toBe(false);
    expect(c.e.join('\n')).toMatch(/not the current head/);
  });
  it('prints which PR blocks and starts no receiver', async () => {
    const c = capture(); let opened = false;
    const code = await requestMain([`${TOOLS}#5`, `${BLOG}#7`], {
      api: fakeApi({ db: dbA() }), now: () => NOW, grantsDir: tmp(), ...c, open: async () => { opened = true; },
      readiness: async (repo, prs) => new Map(prs.map(p => [p, { reasons: repo === BLOG ? ['1 unresolved review thread(s)'] : [] }])),
    });
    expect(code).toBe(1);
    expect(opened).toBe(false);
    expect(c.e.join('\n')).toContain(`BLOCKED ${BLOG}#7: 1 unresolved review thread(s)`);
    expect(c.e.join('\n')).not.toContain(`BLOCKED ${TOOLS}#5`);
  });
  it('refuses when no credential is registered on main', async () => {
    const c = capture();
    const api = async (path, accept) => { if (path.includes('/contents/')) throw new Error('HTTP 404'); return fakeApi({ db: dbA() })(path, accept); };
    const code = await requestMain([`${TOOLS}#5`], { api, now: () => NOW, grantsDir: tmp(), ...c, readiness: async (r, prs) => new Map(prs.map(p => [p, ready])) });
    expect(code).toBe(1);
    expect(c.e.join('\n')).toMatch(/grant-credential\.json/);
  });
  it('usage errors exit 2', async () => {
    for (const argv of [[], ['x'], [`${TOOLS}#1`, '--exp-hours', '30'], ['evil/x#1'], ['--bogus']]) expect(await requestMain(argv, capture())).toBe(2);
  });
});

// ---- page request mode ----
function pageSetup({ search, db, navigate = [] } = {}) {
  const doc = makeDocument(GRANT_IDS);
  const pulls = db ?? { [`${TOOLS}#5`]: { title: 'One', state: 'open', draft: false, head: { sha: sha('a') } }, [`${BLOG}#7`]: { title: 'Two', state: 'open', draft: false, head: { sha: sha('b') } } };
  const fetch = async url => {
    if (/\/pulls\/\d+\/files(?:\?|$)/.test(url)) return { ok: true, status: 200, json: async () => [] };
    if (/\/contents\/\.sdlc\/protected-paths(?:\?|$)/.test(url)) {
      return { ok: true, status: 200, json: async () => ({ encoding: 'base64', content: Buffer.from('.github/workflows/**\n.sdlc/**\nbin/grant-valid.mjs\n', 'utf8').toString('base64') }) };
    }
    const m = /\/repos\/([^/]+\/[^/]+)\/(?:pulls\/(\d+)|commits\/[0-9a-f]{40}\/check-runs)/.exec(url);
    const body = m[2] ? pulls[`${m[1]}#${m[2]}`] : { check_runs: [] };
    return { ok: true, status: 200, json: async () => body };
  };
  const credentials = { calls: [], get: async opts => {
    credentials.calls.push(opts);
    const g = auth.assert({ entries: [], exp: '', challenge: b64u(opts.publicKey.challenge) });
    const buf = s => Buffer.from(s, 'base64url');
    return { rawId: Buffer.from('cred-1'), response: { authenticatorData: buf(g.authenticatorData), clientDataJSON: buf(g.clientDataJSON), signature: buf(g.signature) } };
  } };
  const cfg = { origin: ORIGIN, rpId: 'grants.example', credentialId: null, allowedRepos: [TOOLS, BLOG], apiBase: 'https://api.test.example', relayUrl: null };
  const win = {};
  const app = createApp({ document: doc, fetch, credentials, config: cfg, now: () => NOW, location: { origin: ORIGIN, search }, win, navigate: u => navigate.push(u) });
  return { doc, app, credentials, navigate, pulls };
}
const RET = `http://127.0.0.1:51234/r/${'A'.repeat(43)}`;
const qsReq = ({ entries = entriesA, exp = EXP, ret = RET } = {}) => '?' + new URLSearchParams({ entries: entries.map(e => `${e.repo}#${e.pr}@${e.sha}`).join(','), exp, ...(ret === null ? {} : { return: ret }) }).toString();

describe('page request mode', () => {
  it('shows every entry and exp before approve, signs exactly that, navigates to the loopback return with the line in the fragment', async () => {
    const t = pageSetup({ search: qsReq() });
    await t.app.start();
    const text = t.doc.byId.list.textContent;
    for (const s of [TOOLS, '#5', sha('a'), BLOG, '#7', sha('b')]) expect(text).toContain(s);
    expect(t.doc.byId.exp.textContent).toContain(EXP);
    expect(t.doc.byId.sign.hidden).toBe(false);
    await t.doc.byId.sign.click();
    expect(b64u(t.credentials.calls[0].publicKey.challenge)).toBe(buildChallenge([entriesA[0], entriesA[1]], EXP));
    expect(t.navigate).toHaveLength(1);
    const [base, frag] = t.navigate[0].split('#');
    expect(base).toBe(RET);
    const line = decodeURIComponent(frag);
    expect(line.startsWith('sdlc-grant-v2 ')).toBe(true);
    const r = checkGrantForRequest({ line, request: { entries: entriesA, exp: EXP }, heads: heads(), credentials: creds(), now: NOW });
    expect(r.ok, r.reason).toBe(true);
    expect(t.doc.byId.out.value).toBe(line); // copy fallback stays available
  });
  it.each([
    ['https://127.0.0.1:51234/r/' + 'A'.repeat(43)],
    [`http://localhost:51234/r/${'A'.repeat(43)}`],
    [`http://127.0.0.1.evil.example:51234/r/${'A'.repeat(43)}`],
    [`http://evil.example:51234/r/${'A'.repeat(43)}`],
    [`http://127.1:51234/r/${'A'.repeat(43)}`],
    [`http://[::1]:51234/r/${'A'.repeat(43)}`],
    [`http://127.0.0.1:80@evil.example/r/${'A'.repeat(43)}`],
    [`http://127.0.0.1@evil.example:51234/r/${'A'.repeat(43)}`],
    [`http://127.0.0.1:51234/r/${'A'.repeat(43)}/`],
    [`http://127.0.0.1:51234/r/${'A'.repeat(43)}?x=1`],
    [`http://127.0.0.1:51234/r/${'A'.repeat(43)}#x`],
    [`http://127.0.0.1:51234/r/${'A'.repeat(42)}`],
    [`http://127.0.0.1:51234/x/${'A'.repeat(43)}`],
    [`http://127.0.0.1:99999/r/${'A'.repeat(43)}`],
    [`http://127.0.0.1:51234/r/${'A'.repeat(43)}\n`],
    ['javascript:alert(1)'],
    ['//evil.example'],
  ])('ignores return %s and falls back to copy', async ret => {
    expect(validReturn(ret)).toBeNull();
    expect(isValidReturn(ret)).toBe(false);
    const t = pageSetup({ search: qsReq({ ret }) });
    await t.app.start();
    expect(t.doc.byId.exp.textContent).toContain('ignored');
    await t.doc.byId.sign.click();
    expect(t.navigate).toHaveLength(0);
    expect(t.doc.byId.output.hidden).toBe(false);
    expect(t.doc.byId.out.value.startsWith('sdlc-grant-v2 ')).toBe(true);
  });
  it('page and node return validators agree', () => {
    expect(PAGE_RETURN_RE.source).toBe(RETURN_RE.source);
    for (const p of [1024, 51234, 65535, 65536, 99999, 80, 0]) {
      const u = `http://127.0.0.1:${p}/r/${newNonce()}`;
      expect(validReturn(u) !== null).toBe(isValidReturn(u));
    }
    expect(validReturn(newReturnUrl(45678, newNonce()))).not.toBeNull();
  });
  it('a head that differs from the request blocks signing', async () => {
    const db = { [`${TOOLS}#5`]: { title: 'One', state: 'open', draft: false, head: { sha: sha('e') } }, [`${BLOG}#7`]: { title: 'Two', state: 'open', draft: false, head: { sha: sha('b') } } };
    const t = pageSetup({ search: qsReq(), db });
    await t.app.start();
    expect(t.doc.byId.sign.hidden).toBe(true);
    expect(t.doc.byId.list.textContent).toContain('REFUSED');
    await t.app.sign();
    expect(t.credentials.calls).toHaveLength(0);
  });
  it.each([['missing exp', { exp: '' }], ['expired', { exp: '2026-12-20T11:00:00Z' }], ['over 24h', { exp: '2026-12-21T12:00:01Z' }], ['not ISO', { exp: 'tomorrow' }]])('bad exp (%s) disables signing', async (_n, over) => {
    const t = pageSetup({ search: qsReq(over) });
    await t.app.start();
    expect(t.doc.byId.sign.hidden).toBe(true);
    expect(t.credentials.calls).toHaveLength(0);
  });
  it('rejects bad entries', () => {
    expect(parseRequest('?entries=x&exp=' + EXP, NOW).error).toBeTruthy();
    expect(parseRequest(`?entries=${TOOLS}%235@abc&exp=${EXP}`, NOW).error).toBeTruthy();
    expect(parseRequest('?pr=a/b%231', NOW)).toBeNull();
  });
});

// ---- grant-post ----
describe('grant-post', () => {
  const dir = tmp();
  const write = (line, name = 'g.txt') => { const p = join(dir, name); spawnSync('sh', ['-c', 'printf %s "$1" > "$2"', 'x', line, p]); return p; };
  const api = db => async (path, accept) => fakeApi({ db })(path, accept);
  function fakeContainer(log, results = {}) {
    return async (repo, fn) => fn({
      stage: async files => log.push({ repo, stage: files }),
      inside: async (argv, input) => {
        log.push({ repo, argv, input });
        const body = JSON.parse(input);
        return { code: 0, stdout: body.prs.map(pr => JSON.stringify(results[`${repo}#${pr}`] ?? { pr, status: 201, ok: true })).join('\n') };
      },
    });
  }
  it('posts the exact line once per entry, one container per repo, as the app', async () => {
    const line = lineFor(); const log = []; const c = capture();
    const code = await postMain([write(line)], { api: api(dbA()), now: () => NOW, withContainer: fakeContainer(log), ...c });
    expect(code, c.e.join('\n')).toBe(0);
    const posts = log.filter(l => l.input).map(l => ({ repo: l.repo, ...JSON.parse(l.input) }));
    expect(posts.map(p => p.repo).sort()).toEqual([TOOLS, BLOG]);
    for (const p of posts) expect(p.body).toBe(line);
    expect(c.o.join('\n')).toContain(`posted ${TOOLS}#5 as the app`);
  });
  it('refuses a stale head and never starts a container', async () => {
    const db = dbA(); db[`${BLOG}#7`].head.sha = sha('9');
    const log = []; const c = capture();
    const code = await postMain([write(lineFor())], { api: api(db), now: () => NOW, withContainer: fakeContainer(log), ...c });
    expect(code).toBe(1);
    expect(log).toHaveLength(0);
    expect(c.e.join('\n')).toMatch(/stale_head/);
  });
  it('refuses a forged or expired grant', async () => {
    const log = [];
    for (const l of [lineFor(entriesA, EXP, { key: makeAuthenticator().privateKey }), lineFor(entriesA, '2026-12-20T11:00:00Z'), 'sdlc-grant-v2 junk', 'hello']) {
      expect(await postMain([write(l)], { api: api(dbA()), now: () => NOW, withContainer: fakeContainer(log), ...capture() })).toBe(1);
    }
    expect(log).toHaveLength(0);
  });
  it('reports the exact missing permission from a 403', async () => {
    const c = capture(); const log = [];
    const code = await postMain([write(lineFor())], { api: api(dbA()), now: () => NOW, ...c,
      withContainer: fakeContainer(log, { [`${TOOLS}#5`]: { pr: 5, status: 403, ok: false, acceptedPermissions: 'issues=write, pull_requests=write' } }) });
    expect(code).toBe(1);
    expect(c.e.join('\n')).toContain('issues=write, pull_requests=write');
  });
  it('usage and oversize', async () => {
    expect(await postMain([], capture())).toBe(2);
    const big = join(dir, 'big.txt'); spawnSync('sh', ['-c', 'head -c 9000 /dev/zero | tr "\\0" x > "$1"', 'x', big]);
    expect(await postMain([big], capture())).toBe(2);
  });
  it('never touches host credentials: GH_TOKEN sentinel and no gh in any subprocess', async () => {
    const sentinel = 'ghp_SENTINEL_NEVER_USED';
    const prev = process.env.GH_TOKEN; process.env.GH_TOKEN = sentinel;
    try {
      const calls = [];
      const run = async (command, args, { input } = {}) => {
        calls.push({ command, args, input: input ? String(input) : '' });
        if (args.includes('create')) return { code: 0, stdout: JSON.stringify({ userData: { containerId: 'a'.repeat(64) }, connection: { projectRoot: '/work/blog' } }) };
        if (command === 'tar') return { code: 0, stdout: '', raw: Buffer.from('tar') };
        if (command === 'docker' && input) return { code: 0, stdout: JSON.stringify({ pr: 7, status: 201, ok: true }) };
        return { code: 0, stdout: '{}' };
      };
      const log = [];
      const code = await postMain([write(lineFor([entriesA[1]]), 'one.txt')], { api: api(dbA()), now: () => NOW, ...capture(),
        withContainer: (repo, fn) => withContainer(repo, async ctx => { log.push(1); return fn(ctx); }, { env: process.env, run }) });
      expect(code).toBe(0);
      expect(log).toHaveLength(1);
      expect(calls.some(c => c.command === 'gh' || c.command.endsWith('/gh'))).toBe(false);
      expect(JSON.stringify(calls)).not.toContain(sentinel);
      expect(calls.some(c => c.command === 'docker' && c.args.includes('rm'))).toBe(false);
      expect(cleanEnv({ GH_TOKEN: sentinel, GITHUB_TOKEN: sentinel, PATH: 'x' })).toEqual({ PATH: 'x' });
    } finally { if (prev === undefined) delete process.env.GH_TOKEN; else process.env.GH_TOKEN = prev; }
  });
  it('sources never read credentials or spawn gh', () => {
    for (const f of ['bin/grant-post.mjs', 'bin/grant-request.mjs', 'bin/lib/grant-receiver.mjs', 'bin/lib/grant-post-remote.mjs']) {
      const s = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
      expect(s, f).not.toMatch(/process\.env\.(GH_TOKEN|GITHUB_TOKEN)/);
      expect(s, f).not.toMatch(/['"`]gh['"`]/);
      expect(s, f).not.toMatch(/security find-generic-password|keychain/i);
    }
    // host-side files never build an Authorization header; only the in-container poster does.
    for (const f of ['bin/grant-post.mjs', 'bin/grant-request.mjs', 'bin/lib/grant-receiver.mjs', 'bin/lib/container.mjs']) {
      expect(readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'), f).not.toMatch(/Authorization/);
    }
  });
  it('in-container poster rejects bad input before touching the token', () => {
    for (const input of ['{}', JSON.stringify({ repo: TOOLS, prs: [1], body: 'not a grant' }), JSON.stringify({ repo: 'a b', prs: [1], body: 'sdlc-grant-v2 x' }), JSON.stringify({ repo: TOOLS, prs: [1], body: 'sdlc-grant-v2 x\nmore' })]) {
      const r = spawnSync(process.execPath, ['bin/lib/grant-post-remote.mjs'], { input, encoding: 'utf8', cwd: new URL('..', import.meta.url).pathname });
      expect(r.status).toBe(2);
    }
  });
  it('encodes base ref containing # or / when building compare URL in checkUpToDateWithBase', async () => {
    const { checkUpToDateWithBase } = await import('../bin/grant-request.mjs');
    const seen = [];
    await checkUpToDateWithBase(
      async (path) => {
        seen.push(path);
        return { status: 'ahead', behind_by: 0 };
      },
      TOOLS,
      210,
      { base: { ref: 'release/#v1' }, mergeable_state: 'clean' },
      sha('a'),
    );
    expect(seen).toEqual([`/repos/${TOOLS}/compare/release%2F%23v1...${sha('a')}`]);
  });
});
