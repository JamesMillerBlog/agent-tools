// JAM-358 go-live: the grant page posts the signed line to config.relayUrl.
// DOM faked, WebAuthn faked with the software authenticator, fetch mocked. No network.
import { describe, it, expect } from 'vitest';
import { createApp } from '../grant-page-src/grant.js';
import { makeAuthenticator, b64u } from './fixtures/soft-authenticator.js';
import { makeDocument, GRANT_IDS } from './fixtures/fake-dom.js';

const TOOLS = 'JamesMillerBlog/agent-tools';
const BLOG = 'JamesMillerBlog/blog';
const ORIGIN = 'https://grants.example';
const RELAY = 'https://grant.jamesmiller.blog';
const sha = c => c.repeat(40);
const NOW = Date.parse('2026-12-20T12:00:00Z');
const auth = makeAuthenticator({ rpId: 'grants.example', origin: ORIGIN, credentialId: b64u(new TextEncoder().encode('cred-1')) });
const cfg = { origin: ORIGIN, rpId: 'grants.example', credentialId: auth.credential.credentialId, allowedRepos: [TOOLS, BLOG], apiBase: 'https://api.test.example', relayUrl: RELAY };
const PRS = { [`${TOOLS}#45`]: sha('a'), [`${BLOG}#143`]: sha('c') };

function githubFetch(relay) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    if (url.startsWith(RELAY)) return relay(url, init);
    if (/\/pulls\/\d+\/files(?:\?|$)/.test(url)) return { ok: true, status: 200, json: async () => [] };
    if (/\/contents\/\.sdlc\/protected-paths(?:\?|$)/.test(url)) {
      return { ok: true, status: 200, json: async () => ({ encoding: 'base64', content: Buffer.from('.github/workflows/**\n.sdlc/**\nbin/grant-valid.mjs\n', 'utf8').toString('base64') }) };
    }
    const m = /\/repos\/([^/]+\/[^/]+)\/(?:pulls\/(\d+)|commits\/[0-9a-f]{40}\/check-runs)/.exec(url);
    if (m?.[2]) return { ok: true, status: 200, json: async () => ({ title: 't', state: 'open', draft: false, head: { sha: PRS[`${m[1]}#${m[2]}`] } }) };
    return { ok: true, status: 200, json: async () => ({ check_runs: [] }) };
  };
  return { fetch, calls };
}
const reply = (status, body) => async () => ({ ok: status >= 200 && status < 300, status, json: async () => body });

async function run({ relay, config = cfg, clip, search: forced, navigate } = {}) {
  const doc = makeDocument(GRANT_IDS);
  const f = githubFetch(relay);
  const credentials = { get: async opts => {
    const g = auth.assert({ entries: [], exp: '', challenge: b64u(opts.publicKey.challenge), clientOrigin: ORIGIN });
    const buf = s => Buffer.from(s, 'base64url');
    return { rawId: new TextEncoder().encode('cred-1'), response: { authenticatorData: buf(g.authenticatorData), clientDataJSON: buf(g.clientDataJSON), signature: buf(g.signature) } };
  } };
  const win = { navigator: { clipboard: { writeText: async t => { clip?.push(t); } } } };
  const search = forced ?? `?pr=${encodeURIComponent(`${TOOLS}#45`)}&pr=${encodeURIComponent(`${BLOG}#143`)}`;
  const app = createApp({ document: doc, fetch: f.fetch, credentials, config, now: () => NOW, location: { origin: ORIGIN, search }, win, ...(navigate ? { navigate } : {}) });
  await app.start();
  await doc.byId.sign.click();
  return { doc, ...f, relayCalls: f.calls.filter(c => c.url.startsWith(RELAY)) };
}
const okResults = [{ repo: TOOLS, pr: 45, status: 'posted', commentId: 1 }, { repo: BLOG, pr: 143, status: 'posted', commentId: 2 }];

describe('relay submit', () => {
  it('POSTs {line} as JSON to relayUrl/grant and ticks every PR on success', async () => {
    const t = await run({ relay: reply(200, { ok: true, results: okResults }) });
    expect(t.relayCalls).toHaveLength(1);
    const { url, init } = t.relayCalls[0];
    expect(url).toBe(`${RELAY}/grant`);
    expect(init.method).toBe('POST');
    expect(init.headers['Content-Type']).toBe('application/json');
    expect(init.credentials).toBe('omit');
    expect(JSON.parse(init.body)).toEqual({ line: t.doc.byId.out.value });
    expect(t.doc.byId.out.value.startsWith('sdlc-grant-v2 ')).toBe(true);
    const signed = t.doc.byId.signed.textContent;
    expect(signed).toContain(`✓ ${TOOLS}#45 @ ${sha('a').slice(0, 7)}`);
    expect(signed).toContain(`✓ ${BLOG}#143 @ ${sha('c').slice(0, 7)}`);
    expect(signed).not.toContain('✗');
    expect(signed).toContain('expires 2026-12-21T11:00:00Z');
    expect(t.doc.byId.status.textContent).toContain('Granted');
    expect(t.doc.byId.status.className).toBe('');
    expect(t.doc.byId.output.hidden).toBe(false); // line stays available
  });

  it('treats skipped (already posted) as a tick', async () => {
    const t = await run({ relay: reply(200, { ok: true, results: [{ ...okResults[0], status: 'skipped' }, okResults[1]] }) });
    expect(t.doc.byId.signed.textContent).not.toContain('✗');
  });

  it('partial failure: ticks the posted PR, marks the failed one with its reason, keeps copy fallback', async () => {
    const t = await run({ relay: reply(502, { ok: false, results: [okResults[0], { repo: BLOG, pr: 143, status: 'failed', reason: 'comment_post_failed' }] }) });
    const signed = t.doc.byId.signed.textContent;
    expect(signed).toContain(`✓ ${TOOLS}#45`);
    expect(signed).toContain(`✗ ${BLOG}#143 @ ${sha('c').slice(0, 7)} (comment_post_failed)`);
    expect(t.doc.byId.status.className).toBe('error');
    expect(t.doc.byId.status.textContent).toContain('copy the grant line');
    expect(t.doc.byId.out.value.startsWith('sdlc-grant-v2 ')).toBe(true);
  });

  it('whole-batch refusal (entry_refused) shows crosses, not ticks', async () => {
    const t = await run({ relay: reply(422, { ok: false, error: 'entry_refused', results: [{ repo: TOOLS, pr: 45, status: 'refused', reason: 'stale_head' }, { repo: BLOG, pr: 143, status: 'refused' }] }) });
    const signed = t.doc.byId.signed.textContent;
    expect(signed).not.toContain('✓');
    expect(signed).toContain('(stale_head)');
    expect(t.doc.byId.status.className).toBe('error');
  });

  it('error without per-entry results shows the relay error and the copy fallback', async () => {
    const t = await run({ relay: reply(422, { ok: false, error: 'malformed' }) });
    expect(t.doc.byId.status.textContent).toContain('relay refused (malformed)');
    expect(t.doc.byId.status.textContent).toContain('Copy the grant line');
    expect(t.doc.byId.status.className).toBe('error');
    expect(t.doc.byId.signed.textContent).not.toContain('✓');
  });

  it('non-JSON error body (e.g. 502 page) still falls back to copy', async () => {
    const t = await run({ relay: async () => ({ ok: false, status: 502, json: async () => { throw new Error('not json'); } }) });
    expect(t.doc.byId.status.textContent).toContain('HTTP 502');
    expect(t.doc.byId.out.value.startsWith('sdlc-grant-v2 ')).toBe(true);
  });

  it('ok:true with a missing result for a PR is not a full success', async () => {
    const t = await run({ relay: reply(200, { ok: true, results: [okResults[0]] }) });
    expect(t.doc.byId.status.className).toBe('error');
    expect(t.doc.byId.signed.textContent).toContain(`✗ ${BLOG}#143`);
  });

  it('network failure falls back to copy-to-clipboard', async () => {
    const clip = [];
    const t = await run({ relay: async () => { throw new TypeError('Failed to fetch'); }, clip });
    expect(t.doc.byId.status.textContent).toContain('could not be reached');
    expect(t.doc.byId.status.className).toBe('error');
    expect(t.doc.byId.output.hidden).toBe(false);
    await t.doc.byId.copy.click();
    expect(clip).toEqual([t.doc.byId.out.value]);
    expect(clip[0].startsWith('sdlc-grant-v2 ')).toBe(true);
  });

  it('relayUrl null: no relay call, copy flow unchanged', async () => {
    const t = await run({ relay: reply(200, {}), config: { ...cfg, relayUrl: null } });
    expect(t.relayCalls).toHaveLength(0);
    expect(t.doc.byId.status.textContent).toBe('Signed. Copy the grant line below.');
  });

  it('trailing slash on relayUrl does not double up', async () => {
    const t = await run({ relay: reply(200, { ok: true, results: okResults }), config: { ...cfg, relayUrl: `${RELAY}/` } });
    expect(t.relayCalls[0].url).toBe(`${RELAY}/grant`);
  });

  it('nothing is sent to the relay when signing is cancelled or origin is wrong', async () => {
    const wrongOrigin = await (async () => {
      const doc = makeDocument(GRANT_IDS);
      const f = githubFetch(reply(200, {}));
      const app = createApp({ document: doc, fetch: f.fetch, credentials: { get: async () => { throw new Error('unreachable'); } }, config: cfg, now: () => NOW, location: { origin: 'https://evil.example', search: `?pr=${encodeURIComponent(`${TOOLS}#45`)}` }, win: {} });
      await app.start();
      await doc.byId.sign.click();
      return f.calls.filter(c => c.url.startsWith(RELAY));
    })();
    expect(wrongOrigin).toHaveLength(0);
  });

  it('request mode with a return URL: the relay POST finishes before the page navigates', async () => {
    const events = [];
    const RET = `http://127.0.0.1:51234/r/${'A'.repeat(43)}`;
    const exp = '2026-12-21T11:00:00Z';
    const search = '?' + new URLSearchParams({ entries: `${BLOG}#143@${sha('c')},${TOOLS}#45@${sha('a')}`, exp, return: RET });
    const t = await run({
      search,
      relay: async () => { await new Promise(r => setTimeout(r, 20)); events.push('relay-done'); return { ok: true, status: 200, json: async () => ({ ok: true, results: okResults }) }; },
      navigate: u => events.push(`navigate:${u.split('#')[0]}`),
    });
    expect(events).toEqual(['relay-done', `navigate:${RET}`]);
    expect(t.relayCalls).toHaveLength(1);
  });
});
