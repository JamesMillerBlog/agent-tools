// S3.3 acceptance tests for grant-page-src (static page). DOM faked, WebAuthn faked with the soft authenticator.
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, writeFileSync, mkdtempSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { webcrypto } from 'node:crypto';
import { buildChallenge as nodeChallenge } from '../src/lib/grant.js';
import { buildChallenge as pageChallenge } from '../grant-page-src/challenge.js';
import { createApp, parseRefs, canonicalEntries, EXP_MS } from '../grant-page-src/grant.js';
import { createRegister, parseAttestation, coseToJwk, decodeCbor } from '../grant-page-src/register.js';
import { makeAuthenticator, b64u } from './fixtures/soft-authenticator.js';
import { makeDocument, GRANT_IDS, REGISTER_IDS } from './fixtures/fake-dom.js';

const SRC = new URL('../grant-page-src/', import.meta.url);
const read = f => readFileSync(new URL(f, SRC), 'utf8');
const TOOLS = 'JamesMillerBlog/agent-tools';
const BLOG = 'JamesMillerBlog/blog';
const ORIGIN = 'https://grants.example';
const sha = c => c.repeat(40);
const NOW = Date.parse('2026-12-20T12:00:00Z');
const cfg = { origin: ORIGIN, rpId: 'grants.example', credentialId: 'cred-1', allowedRepos: [TOOLS, BLOG], apiBase: 'https://api.test.example', relayUrl: null };

function pulls() {
  return {
    [`${TOOLS}#45`]: { title: 'Passkey verifier', state: 'open', draft: false, head: { sha: sha('a') }, checks: [{ name: 'sdlc / pr', conclusion: 'success' }, { name: 'test', conclusion: 'failure' }] },
    [`${TOOLS}#46`]: { title: 'Second', state: 'open', draft: false, head: { sha: sha('b') }, checks: [{ name: 'lint', status: 'in_progress', conclusion: null }] },
    [`${BLOG}#143`]: { title: 'Blog post', state: 'open', draft: false, head: { sha: sha('c') }, checks: [] },
    [`${BLOG}#9`]: { title: 'Old', state: 'closed', draft: false, head: { sha: sha('d') }, checks: [] },
    [`${BLOG}#10`]: { title: 'WIP', state: 'open', draft: true, head: { sha: sha('e') }, checks: [] },
  };
}
const MOCK_PROTECTED_PATHS = '.github/workflows/**\n.sdlc/**\nbin/grant-valid.mjs\n';
const MOCK_PROTECTED_PATHS_B64 = {
  encoding: 'base64',
  content: Buffer.from(MOCK_PROTECTED_PATHS, 'utf8').toString('base64'),
};
function makeFetch(db) {
  const urls = [];
  const fetch = async url => {
    urls.push(url);
    const json = body => ({ ok: true, status: 200, json: async () => body });
    const mf = /^https:\/\/api\.test\.example\/repos\/([^/]+\/[^/]+)\/pulls\/(\d+)\/files(?:\?|$)/.exec(url);
    if (mf) {
      const p = db[`${mf[1]}#${mf[2]}`];
      return p ? json(p.files ?? []) : { ok: false, status: 404, json: async () => ({}) };
    }
    if (/^https:\/\/api\.test\.example\/repos\/([^/]+\/[^/]+)\/contents\/\.sdlc\/protected-paths(?:\?|$)/.test(url)) {
      return json(MOCK_PROTECTED_PATHS_B64);
    }
    const m = /^https:\/\/api\.test\.example\/repos\/([^/]+\/[^/]+)\/(pulls\/(\d+)|commits\/([0-9a-f]{40})\/check-runs)/.exec(url);
    if (!m) return { ok: false, status: 404, json: async () => ({}) };
    if (m[3]) { const p = db[`${m[1]}#${m[3]}`]; return p ? json({ title: p.title, state: p.state, draft: p.draft, head: p.head }) : { ok: false, status: 404, json: async () => ({}) }; }
    const p = Object.entries(db).find(([k, v]) => k.startsWith(m[1] + '#') && v.head.sha === m[4])?.[1];
    return json({ check_runs: p?.checks ?? [] });
  };
  return { fetch, urls };
}
// Fake navigator.credentials.get backed by the soft authenticator. Records calls.
function fakeCredentials(auth, over = {}) {
  const calls = [];
  return { calls, get: async opts => {
    calls.push(opts);
    const challenge = b64u(opts.publicKey.challenge);
    const g = auth.assert({ entries: [], exp: '', challenge, clientOrigin: ORIGIN, ...over });
    const buf = s => Buffer.from(s, 'base64url');
    return { rawId: buf(g.credId).buffer.slice(0, 0) && new TextEncoder().encode('cred-1'), response: { authenticatorData: buf(g.authenticatorData), clientDataJSON: buf(g.clientDataJSON), signature: buf(g.signature) } };
  } };
}
const auth = makeAuthenticator({ rpId: 'grants.example', origin: ORIGIN, credentialId: b64u(new TextEncoder().encode('cred-1')) });
const cfgWithCred = { ...cfg, credentialId: auth.credential.credentialId };

function setup({ search, db = pulls(), config = cfgWithCred, credOver, fetchWrap } = {}) {
  const doc = makeDocument(GRANT_IDS);
  const f = makeFetch(db);
  const creds = fakeCredentials(auth, credOver);
  const win = {};
  const app = createApp({ document: doc, fetch: fetchWrap ? fetchWrap(f.fetch) : f.fetch, credentials: creds, config, now: () => NOW, location: { origin: ORIGIN, search }, win });
  return { doc, app, creds, win, ...f, db };
}
const qs = refs => '?' + refs.map(r => 'pr=' + encodeURIComponent(r)).join('&');
const listText = doc => doc.byId.list.textContent;

describe('AC1 render', () => {
  it('shows title, repo, pr, full sha, checks for 3 PRs', async () => {
    const t = setup({ search: qs([`${TOOLS}#45`, `${TOOLS}#46`, `${BLOG}#143`]) });
    await t.app.start();
    const text = listText(t.doc);
    for (const s of ['Passkey verifier', 'Second', 'Blog post', `${TOOLS} #45`, `${BLOG} #143`, sha('a'), sha('b'), sha('c'), 'sdlc / pr: success', 'test: failure', 'lint: in_progress', 'No checks reported']) expect(text).toContain(s);
    expect(t.doc.byId.sign.hidden).toBe(false);
  });
  it('accepts the documented URL form with %23', async () => {
    expect(parseRefs('?pr=JamesMillerBlog/blog%23143&pr=JamesMillerBlog/agent-tools%2345').refs).toEqual([{ repo: BLOG, pr: 143 }, { repo: TOOLS, pr: 45 }]);
  });
  it('rejects 0 and 11 entries and malformed refs, dedupes', () => {
    expect(parseRefs('').error).toBeTruthy();
    expect(parseRefs('?' + Array.from({ length: 11 }, (_, i) => `pr=a/b%23${i + 1}`).join('&')).error).toBeTruthy();
    expect(parseRefs('?pr=nonsense').error).toBeTruthy();
    expect(parseRefs('?pr=a/b%230').error).toBeTruthy();
    expect(parseRefs('?pr=a/b%231&pr=a/b%231').refs).toHaveLength(1);
  });
});

describe('AC2 refusals', () => {
  it('closed, draft and unsupported repo refused and excluded; unsupported repo never fetched', async () => {
    const t = setup({ search: qs([`${TOOLS}#45`, `${BLOG}#9`, `${BLOG}#10`, 'evil/repo#1']) });
    await t.app.start();
    expect(t.app.state.items.filter(i => !i.refused).map(i => `${i.repo}#${i.pr}`)).toEqual([`${TOOLS}#45`]);
    expect(listText(t.doc)).toContain('Unsupported repository');
    expect(listText(t.doc)).toContain('closed');
    expect(t.urls.some(u => u.includes('evil/repo'))).toBe(false);
    await t.doc.byId.sign.click();
    const payload = JSON.parse(Buffer.from(t.doc.byId.out.value.split(' ')[1], 'base64url').toString());
    expect(payload.entries).toEqual([{ repo: TOOLS, pr: 45, sha: sha('a') }]);
  });
  it('nothing grantable -> no sign button', async () => {
    const t = setup({ search: qs([`${BLOG}#9`, 'evil/repo#1']) });
    await t.app.start();
    expect(t.doc.byId.sign.hidden).toBe(true);
    await t.app.sign();
    expect(t.creds.calls).toHaveLength(0);
  });
  it('placeholder or mismatched origin disables signing', async () => {
    const t = setup({ search: qs([`${TOOLS}#45`]), config: { ...cfgWithCred, origin: 'https://example.invalid' } });
    await t.app.start();
    expect(t.doc.byId.sign.hidden).toBe(true);
    const t2 = setup({ search: qs([`${TOOLS}#45`]), config: { ...cfgWithCred, origin: 'https://other.example' } });
    await t2.app.start();
    expect(t2.doc.byId.sign.hidden).toBe(true);
  });
});

describe('AC3 hostile strings are inert', () => {
  it('title and check names with markup render as text only', async () => {
    const evil = '<img src=x onerror="alert(1)"><script>alert(2)</script>';
    const db = pulls();
    db[`${TOOLS}#45`].title = evil;
    db[`${TOOLS}#45`].checks = [{ name: evil, conclusion: evil }];
    const t = setup({ search: qs([`${TOOLS}#45`]), db });
    await t.app.start();
    expect(listText(t.doc)).toContain(evil);
    const tags = t.doc.allTags();
    expect(tags).not.toContain('img');
    expect(tags).not.toContain('script');
  });
  it('source never uses innerHTML, eval, localStorage, document.write or inline handlers', () => {
    for (const f of ['grant.js', 'register.js', 'challenge.js']) {
      const s = read(f);
      for (const bad of [/innerHTML/, /outerHTML/, /insertAdjacentHTML/, /\beval\s*\(/, /new Function/, /localStorage/, /sessionStorage/, /document\.write/]) expect(`${f} ${bad}: ${bad.test(s)}`).toBe(`${f} ${bad}: false`);
    }
  });
});

describe('AC4 challenge', () => {
  it('vendored challenge.js is byte-identical to src/lib/grant-challenge.js', () => {
    expect(readFileSync(new URL('../src/lib/grant-challenge.js', import.meta.url)).equals(readFileSync(new URL('challenge.js', SRC)))).toBe(true);
  });
  it('page challenge equals buildChallenge of src/lib/grant.js (fuzz)', async () => {
    for (let i = 0; i < 25; i++) {
      const n = 1 + (i % 10);
      const entries = Array.from({ length: n }, (_, j) => ({ repo: j % 2 ? BLOG : TOOLS, pr: 1 + j + i * 3, sha: Buffer.from(webcrypto.getRandomValues(new Uint8Array(20))).toString('hex') }));
      const exp = new Date(NOW + i * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
      expect(await pageChallenge(entries, exp)).toBe(nodeChallenge(entries, exp));
    }
  });
  it('the signed challenge bytes passed to the authenticator are the digest of the displayed shas', async () => {
    const t = setup({ search: qs([`${BLOG}#143`, `${TOOLS}#46`, `${TOOLS}#45`]) });
    await t.app.start();
    await t.doc.byId.sign.click();
    const opts = t.creds.calls[0].publicKey;
    const entries = [{ repo: BLOG, pr: 143, sha: sha('c') }, { repo: TOOLS, pr: 45, sha: sha('a') }, { repo: TOOLS, pr: 46, sha: sha('b') }].sort((x, y) => (x.repo < y.repo ? -1 : x.repo > y.repo ? 1 : x.pr - y.pr));
    const exp = new Date(NOW + EXP_MS).toISOString().replace(/\.\d{3}Z$/, 'Z');
    expect(b64u(opts.challenge)).toBe(nodeChallenge(entries, exp));
    expect(opts.userVerification).toBe('required');
    expect(opts.rpId).toBe('grants.example');
    expect(opts.allowCredentials).toHaveLength(1);
  });
  it('canonicalEntries sorts by repo then numeric pr', () => {
    expect(canonicalEntries([{ repo: TOOLS, pr: 10, sha: 'x' }, { repo: TOOLS, pr: 9, sha: 'y' }, { repo: BLOG, pr: 50, sha: 'z' }]).map(e => `${e.repo}#${e.pr}`)).toEqual([`${TOOLS}#9`, `${TOOLS}#10`, `${BLOG}#50`]);
  });
});

describe('AC5 head changed before signing', () => {
  it('aborts, signs nothing, refreshes list', async () => {
    const t = setup({ search: qs([`${TOOLS}#45`, `${BLOG}#143`]) });
    await t.app.start();
    t.db[`${BLOG}#143`].head.sha = sha('f');
    await t.doc.byId.sign.click();
    expect(t.creds.calls).toHaveLength(0);
    expect(t.doc.byId.out.value).toBe('');
    expect(t.doc.byId.status.textContent).toContain('Nothing was signed');
    expect(listText(t.doc)).toContain(sha('f'));
  });
  it('aborts when a PR was closed or the re-fetch fails', async () => {
    const t = setup({ search: qs([`${TOOLS}#45`]) });
    await t.app.start();
    t.db[`${TOOLS}#45`].state = 'closed';
    await t.doc.byId.sign.click();
    expect(t.creds.calls).toHaveLength(0);
  });
});

describe('AC6 produced grant passes bin/grant-verify.mjs', () => {
  it('each entry verifies; GRANT_SUBMIT hook called when set', async () => {
    const t = setup({ search: qs([`${TOOLS}#45`, `${TOOLS}#46`, `${BLOG}#143`]) });
    const got = [];
    t.win.GRANT_SUBMIT = (line, entries) => got.push([line, entries]);
    await t.app.start();
    await t.doc.byId.sign.click();
    const line = t.doc.byId.out.value;
    expect(line.startsWith('sdlc-grant-v2 ')).toBe(true);
    expect(got).toHaveLength(1);
    expect(t.doc.byId.output.hidden).toBe(false);
    expect(t.doc.byId.signed.textContent).toContain(`${TOOLS}#45 @ ${sha('a').slice(0, 7)}`);
    const dir = mkdtempSync(join(tmpdir(), 'grant-page-'));
    writeFileSync(join(dir, 'cred.json'), JSON.stringify(auth.credential));
    writeFileSync(join(dir, 'grant.txt'), line);
    const now = new Date(NOW).toISOString();
    for (const [repo, pr, head] of [[TOOLS, 45, sha('a')], [TOOLS, 46, sha('b')], [BLOG, 143, sha('c')]]) {
      const r = spawnSync('node', ['bin/grant-verify.mjs', join(dir, 'cred.json'), join(dir, 'grant.txt'), '--repo', repo, '--pr', String(pr), '--head', head, '--now', now], { cwd: new URL('..', import.meta.url).pathname, encoding: 'utf8' });
      expect(r.status, r.stderr).toBe(0);
    }
    const bad = spawnSync('node', ['bin/grant-verify.mjs', join(dir, 'cred.json'), join(dir, 'grant.txt'), '--repo', TOOLS, '--pr', '45', '--head', sha('9'), '--now', now], { cwd: new URL('..', import.meta.url).pathname, encoding: 'utf8' });
    expect(bad.status).toBe(1);
  });
  it('GRANT_SUBMIT is unset by default and page never defines it', () => {
    expect(read('grant.js')).not.toMatch(/GRANT_SUBMIT\s*=(?!=)/);
  });
  it('refuses output if the assertion does not match the request', async () => {
    const t = setup({ search: qs([`${TOOLS}#45`]), credOver: { challenge: b64u('x'.repeat(32)) } });
    await t.app.start();
    await t.doc.byId.sign.click();
    expect(t.doc.byId.out.value).toBe('');
  });
  it('user cancel shows message, no output', async () => {
    const t = setup({ search: qs([`${TOOLS}#45`]) });
    t.creds.get = async () => { throw Object.assign(new Error('x'), { name: 'NotAllowedError' }); };
    await t.app.start();
    await t.doc.byId.sign.click();
    expect(t.doc.byId.out.value).toBe('');
    expect(t.doc.byId.status.textContent).toContain('cancelled');
  });
});

describe('AC7 exp', () => {
  it('is at most 24h, shown on the page, and inside the signed line', async () => {
    expect(EXP_MS).toBeLessThanOrEqual(24 * 3600 * 1000);
    const t = setup({ search: qs([`${TOOLS}#45`]) });
    await t.app.start();
    const exp = new Date(NOW + EXP_MS).toISOString().replace(/\.\d{3}Z$/, 'Z');
    expect(t.doc.byId.exp.textContent).toContain(exp);
    await t.doc.byId.sign.click();
    const payload = JSON.parse(Buffer.from(t.doc.byId.out.value.split(' ')[1], 'base64url').toString());
    expect(payload.exp).toBe(exp);
    expect(Date.parse(payload.exp) - NOW).toBeLessThanOrEqual(24 * 3600 * 1000);
  });
});

describe('AC8 CSP and network', () => {
  const csp = hosts => `default-src 'none'; script-src 'self'; style-src 'self'; connect-src ${hosts}; base-uri 'none'; form-action 'none'`;
  // index.html also talks to the relay; register.html never does.
  const CSPS = { 'index.html': csp('https://api.github.com https://grant.jamesmiller.blog'), 'register.html': csp('https://api.github.com') };
  it.each(['index.html', 'register.html'])('%s has CSP meta, viewport, no inline script/style/handlers, no third-party URLs', f => {
    const h = read(f);
    expect(h).toContain(`<meta http-equiv="Content-Security-Policy" content="${CSPS[f]}">`);
    expect(h).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">');
    for (const m of h.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) { expect(m[1]).toMatch(/\bsrc="[\w.-]+\.js"/); expect(m[2].trim()).toBe(''); }
    expect(h).not.toMatch(/<style\b/i);
    expect(h).not.toMatch(/\son[a-z]+\s*=/i);
    expect(h).not.toMatch(/\sstyle\s*=/i);
    expect(h).not.toMatch(/(src|href)="(https?:)?\/\//);
  });
  it('config.js keeps placeholders and the api base matches the CSP', async () => {
    const c = (await import('../grant-page-src/config.js')).default;
    expect(new URL(c.origin).hostname.endsWith('.invalid')).toBe(true);
    expect(c.apiBase).toBe('https://api.github.com');
    expect(CSPS['index.html']).toContain(`connect-src ${c.apiBase} ${c.relayUrl};`);
    expect(c.relayUrl).toBe('https://grant.jamesmiller.blog');
  });
  it('every fetch during load and sign goes to apiBase', async () => {
    const t = setup({ search: qs([`${TOOLS}#45`, `${BLOG}#143`, 'evil/repo#1']) });
    await t.app.start();
    await t.doc.byId.sign.click();
    expect(t.urls.length).toBeGreaterThan(0);
    for (const u of t.urls) expect(u.startsWith(cfg.apiBase + '/')).toBe(true);
  });
  it('page source references no hosts but the API base', () => {
    for (const f of ['grant.js', 'register.js', 'challenge.js']) expect(read(f)).not.toMatch(/https?:\/\/(?!api\.github\.com)/);
  });
  it('no third-party files shipped', () => {
    expect(readdirSync(SRC).sort()).toEqual(['README.md', 'challenge.js', 'config.js', 'grant.js', 'index.html', 'register.html', 'register.js', 'style.css']);
  });
});

// --- register ---
function cborEnc(v) {
  const head = (major, n) => (n < 24 ? [major << 5 | n] : n < 256 ? [major << 5 | 24, n] : [major << 5 | 25, n >> 8, n & 255]);
  if (typeof v === 'number') return Buffer.from(v >= 0 ? head(0, v) : head(1, -1 - v));
  if (typeof v === 'string') return Buffer.concat([Buffer.from(head(3, Buffer.byteLength(v))), Buffer.from(v)]);
  if (Buffer.isBuffer(v)) return Buffer.concat([Buffer.from(head(2, v.length)), v]);
  if (v instanceof Map) return Buffer.concat([Buffer.from(head(5, v.size)), ...[...v].flatMap(([k, x]) => [cborEnc(k), cborEnc(x)])]);
  throw new Error('enc');
}
const sha256 = d => webcrypto.subtle.digest('SHA-256', d).then(b => Buffer.from(b));
async function fakeAttestation({ rpId, jwk, credId, flags = 0x45, alg = -7 }) {
  const cose = new Map([[1, 2], [3, alg], [-1, 1], [-2, Buffer.from(jwk.x, 'base64url')], [-3, Buffer.from(jwk.y, 'base64url')]]);
  const idLen = Buffer.from([credId.length >> 8, credId.length & 255]);
  const authData = Buffer.concat([await sha256(Buffer.from(rpId)), Buffer.from([flags]), Buffer.alloc(4), Buffer.alloc(16), idLen, credId, cborEnc(cose)]);
  return cborEnc(new Map([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]]));
}
function registerSetup(over = {}) {
  const doc = makeDocument(REGISTER_IDS);
  const credId = Buffer.from('registered-credential-id');
  const creds = { calls: [], create: async opts => {
    creds.calls.push(opts);
    const att = await fakeAttestation({ rpId: 'grants.example', jwk: auth.credential.publicKeyJwk, credId, ...over.att });
    const cd = Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge: b64u(opts.publicKey.challenge), origin: ORIGIN, ...over.cd }));
    return { rawId: credId, response: { clientDataJSON: cd, attestationObject: att } };
  } };
  const reg = createRegister({ document: doc, credentials: creds, config: cfg, now: () => NOW, location: { origin: ORIGIN }, win: {} });
  return { doc, creds, reg, credId };
}
describe('AC9 register', () => {
  it('requests ES256 only, UV required, resident key preferred, no attestation', async () => {
    const t = registerSetup();
    await t.reg.register();
    const pk = t.creds.calls[0].publicKey;
    expect(pk.pubKeyCredParams).toEqual([{ type: 'public-key', alg: -7 }]);
    expect(pk.authenticatorSelection).toEqual({ residentKey: 'preferred', userVerification: 'required' });
    expect(pk.rp.id).toBe('grants.example');
    expect(pk.attestation).toBe('none');
  });
  it('output has the grant-credential fields and is accepted by the S3.1 verifier', async () => {
    const t = registerSetup();
    await t.reg.register();
    const out = JSON.parse(t.doc.byId.out.value);
    expect(Object.keys(out).sort()).toEqual(['credentialId', 'origin', 'publicKeyJwk', 'registeredAt', 'rpId']);
    expect(out.credentialId).toBe(b64u(t.credId));
    expect(out.publicKeyJwk).toEqual(auth.credential.publicKeyJwk);
    // A grant signed by that key verifies against the registered output.
    const { verify, encodeGrant } = await import('../src/lib/grant.js');
    const entries = [{ repo: TOOLS, pr: 1, sha: sha('a') }];
    const exp = '2026-12-21T08:00:00Z';
    const g = auth.assert({ entries, exp, credId: out.credentialId });
    const r = verify(encodeGrant(g), out, { repo: TOOLS, pr: 1, head: sha('a'), now: NOW });
    expect(r.valid, JSON.stringify(r)).toBe(true);
  });
  it('rejects non-ES256, missing UV, wrong rpId hash, mismatched challenge', async () => {
    for (const over of [{ att: { alg: -257 } }, { att: { flags: 0x41 } }, { att: { rpId: 'other.example' } }, { cd: { challenge: 'AAAA' } }, { cd: { origin: 'https://evil.example' } }]) {
      const t = registerSetup(over);
      await t.reg.register();
      expect(t.doc.byId.out.value).toBe('');
      expect(t.doc.byId.output.hidden).toBe(true);
    }
  });
  it('CBOR/COSE parsing helpers', () => {
    expect(decodeCbor(cborEnc(new Map([[1, 2], [-1, 1]]))).value.get(-1)).toBe(1);
    expect(() => decodeCbor(Buffer.from([0x5f]))).toThrow();
    expect(() => coseToJwk(new Map([[1, 3]]))).toThrow();
  });
});

describe('AC10 mobile', () => {
  it('viewport meta present on both pages (covered in AC8); css has no fixed widths wider than a phone', () => {
    expect(read('style.css')).not.toMatch(/width:\s*\d{3,}px/);
  });
});
