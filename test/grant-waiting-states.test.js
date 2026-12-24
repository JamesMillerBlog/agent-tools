import { execFileSync } from 'node:child_process';
import { createHash, sign } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { makeAuthenticator } from './fixtures/soft-authenticator.js';
import { encodeGrant } from '../src/lib/grant.js';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const PATCH_PATH = join(REPO_ROOT, 'patches/grant-waiting/agent-tools.patch');
const REPO = 'JamesMillerBlog/agent-tools';
const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const NOW = Date.parse('2026-12-22T12:00:00.000Z');
const FUTURE = '2026-12-22T18:00:00.000Z';

const cleanups = [];
afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

function loadGrantValid() {
  const live = readFileSync(join(REPO_ROOT, 'bin/grant-valid.mjs'), 'utf8');
  const alreadyLanded = live.includes('Waiting for grant') && live.includes('findLegacyInProgressRuns');
  if (alreadyLanded) {
    return import(pathToFileURL(join(REPO_ROOT, 'bin/grant-valid.mjs')).href);
  }
  const dir = mkdtempSync(join(tmpdir(), 'gw-states-'));
  cleanups.push(dir);
  for (const d of ['bin', 'src', 'rules']) {
    if (existsSync(join(REPO_ROOT, d))) cpSync(join(REPO_ROOT, d), join(dir, d), { recursive: true });
  }
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ type: 'module' }));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  if (process.env.GW_UNPATCHED !== '1') {
    execFileSync('git', ['apply', PATCH_PATH], { cwd: dir });
  }
  return import(pathToFileURL(join(dir, 'bin/grant-valid.mjs')).href);
}

function makeApi({ sha = SHA_A, comments = [], existing = [], openPrs = null } = {}) {
  const writes = [];
  let runs = existing.map(r => structuredClone(r));
  let nextId = 500;
  const pr = {
    number: 7,
    state: 'open',
    base: { ref: 'main', repo: { full_name: REPO } },
    head: { sha, ref: 'feature/test', repo: { full_name: REPO } },
    user: { login: 'octocat', type: 'User' },
  };
  const api = async (p, method = 'GET', body) => {
    if (method === 'POST' && p.endsWith('/check-runs')) {
      const created = { id: ++nextId, app: { id: 15368 }, ...structuredClone(body) };
      writes.push({ method, path: p, body: structuredClone(body), id: created.id });
      runs.push(created);
      return created;
    }
    if (method === 'PATCH' && /\/check-runs\/\d+$/.test(p)) {
      const id = Number(p.split('/').pop());
      writes.push({ method, path: p, body: structuredClone(body), id });
      const idx = runs.findIndex(r => r.id === id);
      if (idx >= 0) runs[idx] = { ...runs[idx], ...structuredClone(body) };
      return runs[idx] ?? { id, ...body };
    }
    if (p.includes('/check-runs?check_name=sdlc')) return { check_runs: runs };
    if (p.includes('/check-runs?')) return { check_runs: [] };
    if (p.includes('/issues/7/comments')) return comments;
    if (p.includes('/pulls/7/files')) return [];
    if (p.includes('/pulls?state=open')) return openPrs ?? [pr];
    if (p.endsWith('/pulls/7')) return pr;
    if (p.includes('/reviews')) return [];
    return [];
  };
  return { api, writes, runs };
}

function validComment(auth, { id = 10, sha = SHA_A, exp = FUTURE, user = { login: 'sdlc-grant-relay[bot]', type: 'Bot' }, appId = 6317207 } = {}) {
  const line = encodeGrant(auth.assert({ entries: [{ repo: REPO, pr: 7, sha }], exp }));
  return {
    id,
    created_at: '2026-12-22T11:55:00.000Z',
    user,
    ...(appId ? { performed_via_github_app: { id: appId } } : {}),
    body: `Grant from James (passkey)\n\n<!-- ${line} -->`,
  };
}

function tamperedComment(auth, { id = 11, sha = SHA_A } = {}) {
  const g = auth.assert({ entries: [{ repo: REPO, pr: 7, sha }], exp: FUTURE });
  const sig = Buffer.from(g.signature, 'base64url');
  sig[0] ^= 0xff;
  g.signature = sig.toString('base64url');
  const line = encodeGrant(g);
  return {
    id,
    created_at: '2026-12-22T11:56:00.000Z',
    user: { login: 'someone', type: 'User' },
    body: `<!-- ${line} -->`,
  };
}

function junkComment(id, login = 'spammer', lines = 5) {
  const body = Array.from({ length: lines }, (_, i) => `sdlc-grant-v2 ${Buffer.from(`junk-${id}-${i}`).toString('base64url')}`).join('\n');
  return { id, created_at: '2026-12-22T11:57:00.000Z', user: { login, id: login.length * 100 + 1, type: 'User' }, body };
}

describe('REQ-GVS-1: grant-valid waiting/success/failure/stale states', () => {
  it('posts a fresh completed/success run and retires a legacy in_progress run as neutral on a valid current-head grant', async () => {
    const mod = await loadGrantValid();
    const auth = makeAuthenticator();
    const existing = [{
      id: 123,
      name: 'sdlc / grant-valid',
      head_sha: SHA_A,
      status: 'in_progress',
      app: { id: 15368 },
      external_id: `grant-valid:7:${SHA_A}`,
      output: { title: 'Waiting for grant', summary: 'No passkey grant found' },
    }];
    const f = makeApi({ sha: SHA_A, comments: [validComment(auth, { sha: SHA_A })], existing });
    const res = await mod.checkPullRequest(f.api, REPO, 7, {
      mode: 'passkey',
      now: () => NOW,
      credentialLoader: async () => ({ credential: auth.credential }),
    });
    expect(res.valid).toBe(true);
    expect(res.state).toBe('valid');
    expect(f.writes).toHaveLength(2);
    expect(f.writes[0].method).toBe('POST');
    expect(f.writes[0].id).not.toBe(123);
    expect(f.writes[0].body.status).toBe('completed');
    expect(f.writes[0].body.conclusion).toBe('success');
    expect(f.writes[0].body.output.title).toBe('Human grant valid');
    expect(f.writes[0].body.output.summary).toContain('eval_id=');
    expect(f.writes[1].method).toBe('PATCH');
    expect(f.writes[1].id).toBe(123);
    expect(f.writes[1].body.status).toBe('completed');
    expect(f.writes[1].body.conclusion).toBe('neutral');
    expect(f.writes[1].body.output.title).toBe('Superseded');
  });

  it('produces completed/failure with code bad_signature on tampered signature', async () => {
    const mod = await loadGrantValid();
    const auth = makeAuthenticator();
    const f = makeApi({ sha: SHA_A, comments: [tamperedComment(auth, { sha: SHA_A })] });
    const res = await mod.checkPullRequest(f.api, REPO, 7, {
      mode: 'passkey',
      now: () => NOW,
      credentialLoader: async () => ({ credential: auth.credential }),
    });
    expect(res.valid).toBe(false);
    expect(res.state).toBe('invalid');
    expect(res.code).toBe('bad_signature');
    expect(f.writes).toHaveLength(1);
    expect(f.writes[0].body.status).toBe('completed');
    expect(f.writes[0].body.conclusion).toBe('failure');
    expect(f.writes[0].body.output.summary).toContain('bad_signature');
  });

  it('stays pending with no check-run write for an older-head grant', async () => {
    const mod = await loadGrantValid();
    const auth = makeAuthenticator();
    const f = makeApi({ sha: SHA_B, comments: [validComment(auth, { sha: SHA_A })] });
    const res = await mod.checkPullRequest(f.api, REPO, 7, {
      mode: 'passkey',
      now: () => NOW,
      credentialLoader: async () => ({ credential: auth.credential }),
    });
    expect(res.valid).toBe(false);
    expect(res.state).toBe('pending');
    expect(res.code).toBe('sha_mismatch');
    expect(res.reason).toContain('PR changed since grant');
    expect(res.reason).toContain(SHA_A.slice(0, 7));
    expect(f.writes).toHaveLength(0);
  });

  it('survives junk-comment flood matrix (before, after, non-owner, owner) and fails closed on pagination bound', async () => {
    const mod = await loadGrantValid();
    const auth = makeAuthenticator();
    const grantRelay = validComment(auth, { id: 50, sha: SHA_A });
    const grantPost = validComment(auth, { id: 50, sha: SHA_A, user: { login: 'agent-sdlc-tools[bot]', type: 'Bot' }, appId: null });

    const before = [...Array.from({ length: 12 }, (_, i) => junkComment(1 + i, 'nonowner')), grantPost];
    expect(mod.evaluatePasskeyGrant({ number: 7, state: 'open', base: { ref: 'main' }, head: { sha: SHA_A } }, before, auth.credential, REPO, NOW).state).toBe('valid');

    const afterRelay = [grantRelay, ...Array.from({ length: 12 }, (_, i) => junkComment(100 + i, 'nonowner'))];
    expect(mod.evaluatePasskeyGrant({ number: 7, state: 'open', base: { ref: 'main' }, head: { sha: SHA_A } }, afterRelay, auth.credential, REPO, NOW).state).toBe('valid');

    const afterOwner = [grantPost, ...Array.from({ length: 12 }, (_, i) => junkComment(100 + i, 'JamesMillerBlog'))];
    expect(mod.evaluatePasskeyGrant({ number: 7, state: 'open', base: { ref: 'main' }, head: { sha: SHA_A } }, afterOwner, auth.credential, REPO, NOW).state).toBe('valid');

    const truncated = mod.evaluatePasskeyGrant(
      { number: 7, state: 'open', base: { ref: 'main' }, head: { sha: SHA_A } },
      [junkComment(1, 'nobody', 1)],
      auth.credential,
      REPO,
      NOW,
      { commentsTruncated: true },
    );
    expect(truncated.valid).toBe(false);
    expect(truncated.state).toBe('pending');
  });

  it('aborts stale write and refuses to post success when newestRun id changes during evaluation', async () => {
    const mod = await loadGrantValid();
    const auth = makeAuthenticator();
    const exp = new Date(NOW + 5000).toISOString();
    let reads = 0;
    const writes = [];
    const pr = {
      number: 7,
      state: 'open',
      base: { ref: 'main', repo: { full_name: REPO } },
      head: { sha: SHA_A, ref: 'feature/test', repo: { full_name: REPO } },
      user: { login: 'octocat', type: 'User' },
    };
    const api = async (p, method = 'GET', body) => {
      if (method === 'POST' && p.endsWith('/check-runs')) {
        writes.push(body);
        return { id: 900, ...body };
      }
      if (p.includes('/check-runs?check_name=sdlc')) {
        reads++;
        if (reads === 1) return { check_runs: [] };
        return {
          check_runs: [{
            id: 777,
            name: 'sdlc / grant-valid',
            head_sha: SHA_A,
            status: 'completed',
            conclusion: 'failure',
            app: { id: 15368 },
            external_id: `grant-valid:7:${SHA_A}`,
            output: { title: 'Grant expired', summary: 'code=expired eval_id=sweep:2099-01-01T00:00:00.000Z' },
          }],
        };
      }
      if (p.includes('/check-runs?')) return { check_runs: [] };
      if (p.includes('/issues/7/comments')) return [validComment(auth, { sha: SHA_A, exp })];
      if (p.includes('/pulls/7/files')) return [];
      if (p.includes('/pulls?state=open')) return [pr];
      if (p.endsWith('/pulls/7')) return pr;
      return [];
    };
    const res = await mod.checkPullRequest(api, REPO, 7, {
      mode: 'passkey',
      now: () => NOW,
      credentialLoader: async () => ({ credential: auth.credential }),
    });
    expect(res.valid).toBe(false);
    expect(writes.every(w => w.conclusion !== 'success')).toBe(true);
  });

  it('ignores unsigned sha_mismatch line when reporting staleHead (Finding #7)', async () => {
    const mod = await loadGrantValid();
    const auth = makeAuthenticator();
    const otherAuth = makeAuthenticator();
    const fakeLine = encodeGrant(otherAuth.assert({ entries: [{ repo: REPO, pr: 7, sha: 'deadbeef'.repeat(5) }], exp: FUTURE }));
    const f = makeApi({ sha: SHA_B, comments: [{ id: 20, body: `<!-- ${fakeLine} -->`, user: { login: 'attacker', type: 'User' } }] });
    const res = await mod.checkPullRequest(f.api, REPO, 7, {
      mode: 'passkey',
      now: () => NOW,
      credentialLoader: async () => ({ credential: auth.credential }),
    });
    expect(res.valid).toBe(false);
    expect(res.state).toBe('pending');
    expect(f.writes).toHaveLength(0);
    expect(res.reason).not.toContain('deadbee');
  });

  it('re-checks expiry immediately before writing success (mid-evaluation expiry race, Finding #5)', async () => {
    const mod = await loadGrantValid();
    const auth = makeAuthenticator();
    const exp = new Date(NOW + 2000).toISOString();
    let clock = NOW;
    const f = makeApi({ sha: SHA_A, comments: [validComment(auth, { sha: SHA_A, exp })] });
    const origApi = f.api;
    const racingApi = async (p, method = 'GET', body) => {
      if (p.includes('/pulls?state=open')) clock = NOW + 5000;
      return origApi(p, method, body);
    };
    const res = await mod.checkPullRequest(racingApi, REPO, 7, {
      mode: 'passkey',
      now: () => clock,
      credentialLoader: async () => ({ credential: auth.credential }),
    });
    expect(res.valid).toBe(false);
    expect(res.code).toBe('expired');
    expect(f.writes.every(w => w.body.conclusion !== 'success')).toBe(true);
  });

  it('aborts write when newestRun id changes to a different in_progress run (Finding #5)', async () => {
    const mod = await loadGrantValid();
    const auth = makeAuthenticator();
    let reads = 0;
    const writes = [];
    const pr = {
      number: 7,
      state: 'open',
      base: { ref: 'main', repo: { full_name: REPO } },
      head: { sha: SHA_A, ref: 'feature/test', repo: { full_name: REPO } },
      user: { login: 'octocat', type: 'User' },
    };
    const api = async (p, method = 'GET', body) => {
      if (method === 'POST' || method === 'PATCH') { writes.push({ method, body }); return { id: 901, ...body }; }
      if (p.includes('/check-runs?check_name=sdlc')) {
        reads++;
        if (reads === 1) return { check_runs: [] };
        return {
          check_runs: [{
            id: 778,
            name: 'sdlc / grant-valid',
            head_sha: SHA_A,
            status: 'in_progress',
            app: { id: 15368 },
            external_id: `grant-valid:7:${SHA_A}`,
            output: { title: 'Waiting for grant', summary: 'Waiting' },
          }],
        };
      }
      if (p.includes('/check-runs?')) return { check_runs: [] };
      if (p.includes('/issues/7/comments')) return [validComment(auth, { sha: SHA_A })];
      if (p.includes('/pulls/7/files')) return [];
      if (p.includes('/pulls?state=open')) return [pr];
      if (p.endsWith('/pulls/7')) return pr;
      return [];
    };
    const res = await mod.checkPullRequest(api, REPO, 7, {
      mode: 'passkey',
      now: () => NOW,
      credentialLoader: async () => ({ credential: auth.credential }),
    });
    expect(res.code).toBe('race_aborted');
    expect(writes).toHaveLength(0);
  });
});
