import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { generateKeyPairSync } from 'node:crypto';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { makeAuthenticator } from './fixtures/soft-authenticator.js';
import { makeDocument, GRANT_IDS } from './fixtures/fake-dom.js';
import { parseContract } from '../src/lib/proof-contract.js';
import { contractChallenge, encodeContractGrant } from '../src/lib/contract-grant.js';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const PATCH_PATH = join(REPO_ROOT, 'patches/approval-delivery/relay.patch');
const REPO = 'JamesMillerBlog/agent-tools';
const ORIGIN = 'https://grant.jamesmiller.blog';
const RPID = 'grant.jamesmiller.blog';
const LEDGER_ISSUE = 115;
const BASE_SHA = 'a'.repeat(40);
const NOW = Date.parse('2026-12-24T08:13:00.000Z');
const EXP = new Date(NOW + 23 * 3600 * 1000).toISOString();
const INSTALL_TOKEN_SENTINEL = 'ghs_FAKE_RELAY_TOKEN_DO_NOT_LEAK_991122';

const { privateKey: relayAppKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const APP_PEM = relayAppKey.export({ type: 'pkcs8', format: 'pem' });
const PEM_FRAGMENT = APP_PEM.split('\n')[1].slice(0, 40);
const APP_ID = 6317207;
const INSTALLATIONS = { [REPO]: 195383939 };

const cleanups = [];
let cachedModsPromise = null;

afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

afterEach(() => {
  vi.restoreAllMocks();
});

function loadPatchedRelay() {
  if (!cachedModsPromise) {
    cachedModsPromise = (async () => {
      const liveGrantsPath = join(REPO_ROOT, 'relay/contract-grants.js');
      const liveGrants = readFileSync(liveGrantsPath, 'utf8');
      let rootDir = REPO_ROOT;
      if (!liveGrants.includes('export const CONTRACT_DELIVERY_VERSION')) {
        if (!existsSync(PATCH_PATH)) {
          throw new Error(`Missing required admin patch: ${PATCH_PATH}`);
        }
        const dir = mkdtempSync(join(tmpdir(), 'appdel-'));
        cleanups.push(dir);
        for (const d of ['relay', 'src', 'grant-page-src', 'rules']) {
          if (existsSync(join(REPO_ROOT, d))) {
            cpSync(join(REPO_ROOT, d), join(dir, d), { recursive: true });
          }
        }
        writeFileSync(join(dir, 'package.json'), JSON.stringify({ type: 'module' }));
        execFileSync('git', ['init', '-q'], { cwd: dir });
        execFileSync('git', ['apply', PATCH_PATH], { cwd: dir });
        rootDir = dir;
      }
      const [worker, contractGrants, contractStore, contractPage] = await Promise.all([
        import(pathToFileURL(join(rootDir, 'relay/worker.js')).href),
        import(pathToFileURL(join(rootDir, 'relay/contract-grants.js')).href),
        import(pathToFileURL(join(rootDir, 'relay/contract-store.js')).href),
        import(pathToFileURL(join(rootDir, 'relay/contract-page.js')).href),
      ]);
      return { rootDir, worker, contractGrants, contractStore, contractPage };
    })();
  }
  return cachedModsPromise;
}

function makeContractFixture(auth, ticket = 'JAM-411', nowMs = NOW) {
  const description =
    '## Proof contract\n```json\n' +
    JSON.stringify({
      v: 1,
      requirements: [
        {
          id: 'REQ-APPDEL-1',
          claim: `Contract delivery requirement for ${ticket}.`,
          check: ['node', '-e', 'process.exit(0)'],
        },
      ],
      'allowed-files': ['test/approval-delivery.test.js'],
    }) +
    '\n```';
  const parsed = parseContract(ticket, description);
  const exp = new Date(nowMs + 23 * 3600 * 1000).toISOString();
  const approvedAt = new Date(nowMs - 500).toISOString();
  const request = {
    repo: REPO,
    ticket,
    title: `Title for ${ticket}`,
    hash: parsed.hash,
    contract: parsed.contract,
    exp,
  };
  const identity = {
    kind: 'contract',
    repo: REPO,
    ticket,
    hash: parsed.hash,
    approvedAt,
    exp,
  };
  const assertion = auth.assert({
    entries: [],
    exp,
    challenge: contractChallenge(identity),
  });
  delete assertion.entries;
  const line = encodeContractGrant({ ...assertion, ...identity });
  const fragment = '#' + Buffer.from(JSON.stringify(request)).toString('base64url');
  return { request, identity, line, fragment, signature: assertion.signature };
}

function makeEnv(auth) {
  return {
    ALLOWED_ORIGIN: ORIGIN,
    CREDENTIAL_JSON: JSON.stringify(auth.credential),
    APP_ID,
    INSTALLATIONS_JSON: JSON.stringify(INSTALLATIONS),
    RELAY_APP_PRIVATE_KEY: APP_PEM,
  };
}

function makeGrantPost(line, { ip = '203.0.113.10', origin = ORIGIN } = {}) {
  return new Request(`${ORIGIN}/grant`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: origin,
      'CF-Connecting-IP': ip,
    },
    body: JSON.stringify({ line }),
  });
}

function makeFakeGithub({ initialComments = [], onPostComment = null } = {}) {
  const comments = initialComments.map((c) => structuredClone(c));
  const calls = [];
  let nextId = Math.max(1000, ...comments.map((c) => Number(c.id) || 0));
  const ledgerCfgB64 = Buffer.from(
    JSON.stringify({ v: 1, ledgerIssue: LEDGER_ISSUE }),
  ).toString('base64');

  const json = (obj, status = 200, headers = {}) =>
    new Response(JSON.stringify(obj), {
      status,
      headers: { 'Content-Type': 'application/json', ...headers },
    });

  const fetch = async (url, init = {}) => {
    const u = new URL(String(url));
    const method = init.method ?? 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ method, path: u.pathname, search: u.search, body });

    if (method === 'POST' && /^\/app\/installations\/\d+\/access_tokens$/.test(u.pathname)) {
      return json({ token: INSTALL_TOKEN_SENTINEL, expires_at: EXP }, 201);
    }
    if (method === 'GET' && u.pathname === `/repos/${REPO}`) {
      return json({ full_name: REPO, default_branch: 'main' });
    }
    if (method === 'GET' && u.pathname === `/repos/${REPO}/commits/main`) {
      return json({ sha: BASE_SHA });
    }
    if (method === 'GET' && u.pathname === `/repos/${REPO}/contents/rules/contract-grants.json`) {
      return json({ type: 'file', encoding: 'base64', content: ledgerCfgB64 });
    }
    if (method === 'GET' && u.pathname === `/repos/${REPO}/issues/${LEDGER_ISSUE}`) {
      return json({ number: LEDGER_ISSUE });
    }
    if (method === 'GET' && u.pathname === `/repos/${REPO}/issues/${LEDGER_ISSUE}/comments`) {
      const page = Number(u.searchParams.get('page') ?? '1');
      return json(page === 1 ? comments.map((c) => structuredClone(c)) : []);
    }
    if (method === 'POST' && u.pathname === `/repos/${REPO}/issues/${LEDGER_ISSUE}/comments`) {
      if (onPostComment) {
        const override = await onPostComment({ body, comments, nextId: () => ++nextId });
        if (override) return override;
      }
      const created = { id: ++nextId, body: body.body };
      comments.push(created);
      return json(created, 201);
    }
    throw new Error(`Unexpected GitHub call: ${method} ${u.pathname}${u.search}`);
  };

  return { fetch, comments, calls };
}

function makeFakeCredentials(auth) {
  return {
    get: vi.fn(async ({ publicKey }) => {
      const assertion = auth.assert({
        entries: [],
        exp: EXP,
        challenge: Buffer.from(publicKey.challenge).toString('base64url'),
      });
      return {
        rawId: Buffer.from(auth.credential.credentialId, 'base64url'),
        response: {
          authenticatorData: Buffer.from(assertion.authenticatorData, 'base64url'),
          clientDataJSON: Buffer.from(assertion.clientDataJSON, 'base64url'),
          signature: Buffer.from(assertion.signature, 'base64url'),
        },
      };
    }),
  };
}

function makePageDocument() {
  const doc = makeDocument({
    ...GRANT_IDS,
    'page-title': 'h1',
    'wordmark-label': 'span',
    intro: 'p',
    'page-footer': 'footer',
  });
  doc.title = '';
  doc.allElements = () =>
    Object.values(doc.byId).flatMap((e) => [e, ...e.descendants()]);
  return doc;
}

describe('REQ-APPDEL-1: relay confirms commentId before ok, returns distinct errors, and keeps rate limiter untouched', () => {
  it('REQ-APPDEL-1 leaves RATE_PER_IP and RATE_WINDOW_MS untouched and fails closed when GitHub POST returns no valid commentId', async () => {
    const { worker } = await loadPatchedRelay();
    expect(worker.RATE_PER_IP).toBe(5);
    expect(worker.RATE_WINDOW_MS).toBe(60_000);
    worker.resetRateLimits();

    const auth = makeAuthenticator({ rpId: RPID, origin: ORIGIN, credentialId: 'Y3JlZC0x' });
    const f = makeContractFixture(auth, 'JAM-411');
    const gh = makeFakeGithub({
      onPostComment: async () => new Response(JSON.stringify({ id: null }), { status: 201 }),
    });

    const res = await worker.handleRequest(makeGrantPost(f.line), makeEnv(auth), {
      fetch: gh.fetch,
      now: () => NOW,
    });
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.approved).toBe(false);
    expect(body.error).toBe('comment_not_confirmed');
  });

  it('REQ-APPDEL-1 returns distinct error codes for GitHub 403 rate limit, 422, 500, timeout, and network errors', async () => {
    const { worker } = await loadPatchedRelay();
    const auth = makeAuthenticator({ rpId: RPID, origin: ORIGIN, credentialId: 'Y3JlZC0x' });
    const env = makeEnv(auth);

    const cases = [
      {
        name: 'github 403 secondary rate limit',
        onPostComment: async () =>
          new Response(JSON.stringify({ message: 'secondary rate limit' }), {
            status: 403,
            headers: { 'retry-after': '15' },
          }),
        wantStatus: 429,
        wantError: 'github_rate_limited',
      },
      {
        name: 'github 422 validation error',
        onPostComment: async () =>
          new Response(JSON.stringify({ message: 'Validation Failed' }), { status: 422 }),
        wantStatus: 502,
        wantError: 'github_validation_failed',
      },
      {
        name: 'github 500 server error',
        onPostComment: async () =>
          new Response(JSON.stringify({ message: 'Internal Error' }), { status: 500 }),
        wantStatus: 502,
        wantError: 'github_server_error',
      },
      {
        name: 'github timeout',
        onPostComment: async () => {
          const e = new Error('timed out');
          e.name = 'TimeoutError';
          throw e;
        },
        wantStatus: 502,
        wantError: 'github_timeout',
      },
      {
        name: 'github network error',
        onPostComment: async () => {
          throw new TypeError('fetch failed');
        },
        wantStatus: 502,
        wantError: 'github_network_error',
      },
    ];

    for (const tc of cases) {
      worker.resetRateLimits();
      const f = makeContractFixture(auth, 'JAM-411');
      const gh = makeFakeGithub({ onPostComment: tc.onPostComment });
      const res = await worker.handleRequest(makeGrantPost(f.line), env, {
        fetch: gh.fetch,
        now: () => NOW,
      });
      expect(res.status, tc.name).toBe(tc.wantStatus);
      const body = await res.json();
      expect(body.ok, tc.name).toBe(false);
      expect(body.approved, tc.name).toBe(false);
      expect(body.error, tc.name).toBe(tc.wantError);
    }
  });
});

describe('REQ-APPDEL-2: idempotent retry (sequential and concurrent)', () => {
  it('REQ-APPDEL-2 posts at most one comment on sequential retry and returns existing commentId as approved', async () => {
    const { worker } = await loadPatchedRelay();
    worker.resetRateLimits();
    const auth = makeAuthenticator({ rpId: RPID, origin: ORIGIN, credentialId: 'Y3JlZC0x' });
    const env = makeEnv(auth);
    const f = makeContractFixture(auth, 'JAM-411');
    const gh = makeFakeGithub();

    const first = await worker.handleRequest(makeGrantPost(f.line), env, {
      fetch: gh.fetch,
      now: () => NOW,
    });
    expect(first.status).toBe(200);
    const firstBody = await first.json();
    expect(firstBody.ok).toBe(true);
    expect(firstBody.approved).toBe(true);
    expect(firstBody.status).toBe('posted');
    expect(firstBody.commentId).toBe(1001);

    const second = await worker.handleRequest(makeGrantPost(f.line), env, {
      fetch: gh.fetch,
      now: () => NOW,
    });
    expect(second.status).toBe(200);
    const secondBody = await second.json();
    expect(secondBody.ok).toBe(true);
    expect(secondBody.approved).toBe(true);
    expect(secondBody.status).toBe('skipped');
    expect(secondBody.commentId).toBe(1001);
    expect(gh.comments).toHaveLength(1);
  });

  it('REQ-APPDEL-2 coalesces concurrent identical retries so only one comment is posted', async () => {
    const { worker } = await loadPatchedRelay();
    worker.resetRateLimits();
    const auth = makeAuthenticator({ rpId: RPID, origin: ORIGIN, credentialId: 'Y3JlZC0x' });
    const env = makeEnv(auth);
    const f = makeContractFixture(auth, 'JAM-411');

    const gh = makeFakeGithub({
      onPostComment: async ({ body, comments, nextId }) => {
        await new Promise((r) => setTimeout(r, 30));
        const created = { id: nextId(), body: body.body };
        comments.push(created);
        return new Response(JSON.stringify(created), { status: 201 });
      },
    });

    const [r1, r2, r3] = await Promise.all([
      worker.handleRequest(makeGrantPost(f.line), env, { fetch: gh.fetch, now: () => NOW }),
      worker.handleRequest(makeGrantPost(f.line), env, { fetch: gh.fetch, now: () => NOW }),
      worker.handleRequest(makeGrantPost(f.line), env, { fetch: gh.fetch, now: () => NOW }),
    ]);

    const bodies = await Promise.all([r1.json(), r2.json(), r3.json()]);
    for (const b of bodies) {
      expect(b.ok).toBe(true);
      expect(b.approved).toBe(true);
      expect(b.commentId).toBe(1001);
    }
    expect(gh.comments).toHaveLength(1);
  });
});

describe('REQ-APPDEL-3: contract page never says Signed/approved unless ledger comment exists; plain error with Retry', () => {
  it('REQ-APPDEL-3 never says Signed or approved on failure and retries the exact same signed line when Retry is clicked', async () => {
    const { contractPage } = await loadPatchedRelay();
    const auth = makeAuthenticator({ rpId: RPID, origin: ORIGIN, credentialId: 'Y3JlZC0x' });
    const f = makeContractFixture(auth, 'JAM-411');
    const cfg = {
      origin: ORIGIN,
      rpId: RPID,
      credentialId: auth.credential.credentialId,
      allowedRepos: [REPO],
      relayUrl: ORIGIN,
    };

    const failureModes = [
      async () => new Response(JSON.stringify({ ok: false, approved: false, error: 'rate_limited' }), { status: 429 }),
      async () => new Response(JSON.stringify({ ok: false, approved: false, error: 'github_server_error' }), { status: 502 }),
      async () => new Response('<html>Bad Gateway</html>', { status: 502, headers: { 'Content-Type': 'text/html' } }),
      async () => new Response(JSON.stringify({ ok: true, approved: true }), { status: 200 }), // missing commentId
      async () => { throw new TypeError('offline'); },
    ];

    for (const failFirst of failureModes) {
      const doc = makePageDocument();
      const credentials = makeFakeCredentials(auth);
      const postedLines = [];
      let postAttempt = 0;

      const fetchFn = async (url, init = {}) => {
        if (String(url).endsWith('/grant')) {
          postAttempt += 1;
          postedLines.push(JSON.parse(init.body).line);
          if (postAttempt === 1) return failFirst();
          return new Response(
            JSON.stringify({
              ok: true,
              approved: true,
              status: 'posted',
              repo: REPO,
              ticket: f.request.ticket,
              hash: f.request.hash,
              commentId: 2026,
              results: [{ status: 'posted', repo: REPO, ticket: f.request.ticket, commentId: 2026 }],
            }),
            { status: 200 },
          );
        }
        throw new Error(`Unexpected fetch: ${url}`);
      };

      const app = contractPage.createContractApp({
        document: doc,
        credentials,
        fetch: fetchFn,
        config: cfg,
        location: { origin: ORIGIN, search: '?kind=contract', hash: f.fragment },
        now: () => NOW,
      });

      await app.start();
      await app.sign();

      // Must NOT say Signed or approved; must show error class, ticket, hash, and a Retry button
      expect(doc.byId.status.className).toContain('error');
      expect(doc.byId.status.textContent).not.toMatch(/\bsigned\b|approved and recorded|stored in the designated ledger/i);

      const allEls = doc.allElements();
      const errorBox = allEls.find((e) => e.className.split(/\s+/).includes('approval-error'));
      expect(errorBox).toBeDefined();
      expect(errorBox.textContent).toContain(f.request.ticket);
      expect(errorBox.textContent).toContain(f.request.hash);

      const retryBtn = allEls.find((e) => e.tag === 'button' && e.className.split(/\s+/).includes('retry-btn'));
      expect(retryBtn).toBeDefined();

      // Clicking Retry must resend the EXACT same signed line without re-prompting passkey
      await retryBtn.click();
      expect(credentials.get).toHaveBeenCalledTimes(1);
      expect(postedLines).toHaveLength(2);
      expect(postedLines[1]).toBe(postedLines[0]);
      expect(doc.byId.status.className).toContain('ok');
      expect(doc.byId.status.textContent).toContain('2026');
    }
  });
});

describe('REQ-APPDEL-4: structured logging for every outcome with zero secrets or signatures', () => {
  it('REQ-APPDEL-4 logs structured JSON for posted, skipped, refused, and failed without secrets or signatures', async () => {
    const { worker } = await loadPatchedRelay();
    worker.resetRateLimits();
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const auth = makeAuthenticator({ rpId: RPID, origin: ORIGIN, credentialId: 'Y3JlZC0x' });
    const env = makeEnv(auth);
    const f = makeContractFixture(auth, 'JAM-411');
    const gh = makeFakeGithub();

    // 1. posted
    await worker.handleRequest(makeGrantPost(f.line), env, { fetch: gh.fetch, now: () => NOW });
    // 2. skipped
    await worker.handleRequest(makeGrantPost(f.line), env, { fetch: gh.fetch, now: () => NOW });
    // 3. refused (tampered line)
    const badLine = f.line.slice(0, -4) + 'AAAA';
    await worker.handleRequest(makeGrantPost(badLine), env, { fetch: gh.fetch, now: () => NOW });
    // 4. failed (GitHub 500)
    const f2 = makeContractFixture(auth, 'JAM-412');
    const failGh = makeFakeGithub({
      onPostComment: async () => new Response('boom', { status: 500 }),
    });
    await worker.handleRequest(makeGrantPost(f2.line), env, { fetch: failGh.fetch, now: () => NOW });

    const records = spy.mock.calls.map(([raw]) => JSON.parse(raw));
    const approvalLogs = records.filter((r) => r.event === 'contract_approval');
    expect(approvalLogs.map((r) => r.outcome)).toEqual(['posted', 'skipped', 'refused', 'failed']);
    expect(approvalLogs[0]).toMatchObject({
      repo: REPO,
      ticket: 'JAM-411',
      hashPrefix: f.request.hash.slice(0, 12),
      commentId: 1001,
    });
    expect(approvalLogs[3]).toMatchObject({
      repo: REPO,
      ticket: 'JAM-412',
      reason: 'github_server_error',
    });

    const allLogged = JSON.stringify(spy.mock.calls);
    expect(allLogged).not.toContain(INSTALL_TOKEN_SENTINEL);
    expect(allLogged).not.toContain(PEM_FRAGMENT);
    expect(allLogged).not.toContain('PRIVATE KEY');
    expect(allLogged).not.toContain(f.line);
    expect(allLogged).not.toContain(f.signature);
    expect(allLogged).not.toContain(f2.line);
    expect(allLogged).not.toContain(f2.signature);
  });
});

describe('REQ-APPDEL-5: Workers Observability enabled in relay/wrangler.toml and no secret or signature in any log line', () => {
  it('REQ-APPDEL-5 enables [observability] enabled = true in patched relay/wrangler.toml and emits no secrets or signatures in any log line', async () => {
    const { rootDir, worker } = await loadPatchedRelay();
    const toml = readFileSync(join(rootDir, 'relay/wrangler.toml'), 'utf8');

    const lines = toml.split(/\r?\n/);
    let inObservability = false;
    let observabilityEnabled = false;
    for (const raw of lines) {
      const line = raw.replace(/#.*$/, '').trim();
      if (!line) continue;
      if (/^\[/.test(line)) {
        inObservability = line === '[observability]';
        continue;
      }
      if (inObservability && /^enabled\s*=\s*true$/.test(line)) {
        observabilityEnabled = true;
      }
    }
    expect(observabilityEnabled).toBe(true);
    expect(toml).toMatch(/^workers_dev\s*=\s*false$/m);
    expect(toml).toMatch(/^preview_urls\s*=\s*false$/m);
    expect(toml).toMatch(/^run_worker_first\s*=\s*true$/m);

    worker.resetRateLimits();
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const auth = makeAuthenticator({ rpId: RPID, origin: ORIGIN, credentialId: 'Y3JlZC0x' });
    const env = makeEnv(auth);
    const f = makeContractFixture(auth, 'JAM-411');
    const gh = makeFakeGithub();

    await worker.handleRequest(makeGrantPost(f.line), env, { fetch: gh.fetch, now: () => NOW });
    expect(spy.mock.calls.length).toBeGreaterThanOrEqual(1);
    for (const args of spy.mock.calls) {
      const serialized = JSON.stringify(args);
      expect(serialized).not.toContain(INSTALL_TOKEN_SENTINEL);
      expect(serialized).not.toContain(PEM_FRAGMENT);
      expect(serialized).not.toContain('PRIVATE KEY');
      expect(serialized).not.toContain(f.line);
      expect(serialized).not.toContain(f.signature);
    }
  });
});

describe('REQ-APPDEL-6: concurrency — multiple approvals in flight at once, none silently vanishes', () => {
  it('REQ-APPDEL-6 accounts for all 5 concurrent approvals: 3 land with distinct commentIds, 2 upstream failures return distinct errors', async () => {
    const { worker } = await loadPatchedRelay();
    worker.resetRateLimits();
    const auth = makeAuthenticator({ rpId: RPID, origin: ORIGIN, credentialId: 'Y3JlZC0x' });
    const env = makeEnv(auth);

    const fixtures = Array.from({ length: 5 }, (_, i) =>
      makeContractFixture(auth, `JAM-${600 + i}`, NOW + i * 10),
    );

    const gh = makeFakeGithub({
      onPostComment: async ({ body, comments, nextId }) => {
        const match = /Contract (JAM-\d+):/.exec(body.body);
        const ticket = match?.[1] ?? '';
        const idx = Number(ticket.split('-')[1]) - 600;
        await new Promise((r) => setTimeout(r, (5 - idx) * 8));

        if (ticket === 'JAM-601') {
          return new Response(JSON.stringify({ message: 'secondary rate limit' }), {
            status: 403,
            headers: { 'retry-after': '10' },
          });
        }
        if (ticket === 'JAM-603') {
          return new Response(JSON.stringify({ message: 'upstream 503' }), { status: 503 });
        }
        const created = { id: nextId(), body: body.body };
        comments.push(created);
        return new Response(JSON.stringify(created), { status: 201 });
      },
    });

    const responses = await Promise.all(
      fixtures.map((f, i) =>
        worker.handleRequest(makeGrantPost(f.line), env, {
          fetch: gh.fetch,
          now: () => NOW + i * 10,
        }),
      ),
    );

    const parsed = await Promise.all(
      responses.map(async (res, i) => ({
        ticket: fixtures[i].request.ticket,
        status: res.status,
        body: await res.json(),
      })),
    );

    const landed = parsed.filter((p) => p.body.ok === true && p.body.approved === true);
    const failed = parsed.filter((p) => p.body.ok === false && p.body.approved === false);

    expect(landed).toHaveLength(3);
    expect(failed).toHaveLength(2);
    expect(gh.comments).toHaveLength(3);

    const ledgerIds = new Set(gh.comments.map((c) => c.id));
    const landedIds = new Set(landed.map((p) => p.body.commentId));
    expect(landedIds.size).toBe(3);
    for (const id of landedIds) {
      expect(ledgerIds.has(id)).toBe(true);
    }

    const failByTicket = Object.fromEntries(failed.map((f) => [f.ticket, f]));
    expect(failByTicket['JAM-601'].status).toBe(429);
    expect(failByTicket['JAM-601'].body.error).toBe('github_rate_limited');
    expect(failByTicket['JAM-603'].status).toBe(502);
    expect(failByTicket['JAM-603'].body.error).toBe('github_server_error');
  });
});
