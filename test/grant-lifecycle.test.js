import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { makeAuthenticator } from './fixtures/soft-authenticator.js';
import { encodeGrant } from '../src/lib/grant.js';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const PATCH_PATH = join(REPO_ROOT, 'patches/grant-lifecycle/bin-grant-valid.patch');
const REPO = 'JamesMillerBlog/agent-tools';
const OTHER_REPO = 'JamesMillerBlog/blog';
const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const NOW = Date.parse('2026-12-22T12:00:00.000Z');
const FUTURE = '2026-12-22T18:00:00.000Z';
const EXPIRED = '2026-12-22T11:00:00.000Z';

const cleanups = [];
let cachedModPromise = null;

afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

function loadGrantValid() {
  if (!cachedModPromise) {
    const livePath = join(REPO_ROOT, 'bin/grant-valid.mjs');
    const live = readFileSync(livePath, 'utf8');
    if (live.includes('export function findLegacyInProgressRuns')) {
      cachedModPromise = import(pathToFileURL(livePath).href);
      return cachedModPromise;
    }
    if (!existsSync(PATCH_PATH)) {
      throw new Error(`Missing required admin patch: ${PATCH_PATH}`);
    }
    const dir = mkdtempSync(join(tmpdir(), 'gvlc-'));
    cleanups.push(dir);
    for (const d of ['bin', 'src', 'rules']) {
      if (existsSync(join(REPO_ROOT, d))) {
        cpSync(join(REPO_ROOT, d), join(dir, d), { recursive: true });
      }
    }
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ type: 'module' }));
    execFileSync('git', ['init', '-q'], { cwd: dir });
    execFileSync('git', ['apply', PATCH_PATH], { cwd: dir });
    cachedModPromise = import(pathToFileURL(join(dir, 'bin/grant-valid.mjs')).href);
  }
  return cachedModPromise;
}

function makePr({ number = 7, sha = SHA_A, state = 'open', baseRef = 'main', repo = REPO } = {}) {
  return {
    number,
    state,
    base: { ref: baseRef, repo: { full_name: repo } },
    head: { sha, ref: 'feature/test', repo: { full_name: repo } },
    user: { login: 'octocat', type: 'User' },
  };
}

function makeApi({
  prNumber = 7,
  sha = SHA_A,
  comments = [],
  existing = [],
  openPrs = null,
  onPullRead = null,
  onCommentsRead = null,
} = {}) {
  const writes = [];
  const runs = existing.map(r => structuredClone(r));
  let nextId = Math.max(500, ...runs.map(r => Number(r.id) || 0));
  const pr = makePr({ number: prNumber, sha });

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
      return runs[idx] ?? { id, ...structuredClone(body) };
    }
    if (p.includes('/check-runs?check_name=sdlc')) {
      return { check_runs: runs.map(r => structuredClone(r)) };
    }
    if (p.includes('/check-runs?')) return { check_runs: [] };
    if (p.includes(`/issues/${prNumber}/comments`)) {
      if (onCommentsRead) return onCommentsRead(p);
      return comments;
    }
    if (p.includes(`/pulls/${prNumber}/files`)) return [];
    if (p.includes('/pulls?state=open')) return openPrs ?? [pr];
    if (p.endsWith(`/pulls/${prNumber}`)) {
      if (onPullRead) return onPullRead(pr);
      return pr;
    }
    if (p.includes('/reviews')) return [];
    return [];
  };

  return { api, writes, runs, pr };
}

function grantComment(auth, {
  id = 10,
  repo = REPO,
  pr = 7,
  sha = SHA_A,
  exp = FUTURE,
  user = { login: 'sdlc-grant-relay[bot]', type: 'Bot' },
  appId = 6317207,
} = {}) {
  const line = encodeGrant(auth.assert({ entries: [{ repo, pr, sha }], exp }));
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
  return {
    id,
    created_at: '2026-12-22T11:56:00.000Z',
    user: { login: 'someone', type: 'User' },
    body: `<!-- ${encodeGrant(g)} -->`,
  };
}

function legacyInProgressRun({ id = 123, pr = 7, sha = SHA_A } = {}) {
  return {
    id,
    name: 'sdlc / grant-valid',
    head_sha: sha,
    status: 'in_progress',
    conclusion: null,
    app: { id: 15368 },
    external_id: `grant-valid:${pr}:${sha}`,
    output: { title: 'Waiting for grant', summary: 'No passkey grant found' },
  };
}

function completedRun({ id = 100, pr = 7, sha = SHA_A, conclusion = 'success', title = 'Human grant valid', summary = 'valid' } = {}) {
  return {
    id,
    name: 'sdlc / grant-valid',
    head_sha: sha,
    status: 'completed',
    conclusion,
    app: { id: 15368 },
    external_id: `grant-valid:${pr}:${sha}`,
    output: { title, summary },
  };
}

describe('REQ-GVLC-1: no in_progress check run while waiting', () => {
  it('REQ-GVLC-1 performs zero POST or PATCH calls when no grant comments exist', async () => {
    const mod = await loadGrantValid();
    const auth = makeAuthenticator();
    const f = makeApi({ sha: SHA_A, comments: [], existing: [] });
    const res = await mod.checkPullRequest(f.api, REPO, 7, {
      mode: 'passkey',
      now: () => NOW,
      credentialLoader: async () => ({ credential: auth.credential }),
    });
    expect(res.valid).toBe(false);
    expect(res.state).toBe('pending');
    expect(f.writes).toHaveLength(0);
  });

  it('REQ-GVLC-1 performs zero POST or PATCH calls when only an older-head grant exists', async () => {
    const mod = await loadGrantValid();
    const auth = makeAuthenticator();
    const f = makeApi({ sha: SHA_B, comments: [grantComment(auth, { sha: SHA_A })], existing: [] });
    const res = await mod.checkPullRequest(f.api, REPO, 7, {
      mode: 'passkey',
      now: () => NOW,
      credentialLoader: async () => ({ credential: auth.credential }),
    });
    expect(res.valid).toBe(false);
    expect(res.state).toBe('pending');
    expect(res.code).toBe('sha_mismatch');
    expect(f.writes).toHaveLength(0);
  });

  it('REQ-GVLC-1 never creates or PATCHes an in_progress run when a legacy in_progress run exists and still waiting', async () => {
    const mod = await loadGrantValid();
    const auth = makeAuthenticator();
    const f = makeApi({ sha: SHA_A, comments: [], existing: [legacyInProgressRun({ id: 123, sha: SHA_A })] });
    const res = await mod.checkPullRequest(f.api, REPO, 7, {
      mode: 'passkey',
      now: () => NOW,
      credentialLoader: async () => ({ credential: auth.credential }),
    });
    expect(res.valid).toBe(false);
    expect(res.state).toBe('pending');
    expect(f.writes).toHaveLength(0);
  });

  it('REQ-GVLC-1 performs zero writes when comment pagination is truncated without a valid grant', async () => {
    const mod = await loadGrantValid();
    const auth = makeAuthenticator();
    const pageOfJunk = Array.from({ length: 100 }, (_, i) => ({
      id: i + 1,
      user: { login: 'chatter', type: 'User' },
      body: 'just a regular comment',
    }));
    const f = makeApi({ sha: SHA_A, existing: [], onCommentsRead: () => pageOfJunk });
    const res = await mod.checkPullRequest(f.api, REPO, 7, {
      mode: 'passkey',
      now: () => NOW,
      credentialLoader: async () => ({ credential: auth.credential }),
    });
    expect(res.valid).toBe(false);
    expect(res.state).toBe('pending');
    expect(res.code).toBe('comment_limit');
    expect(f.writes).toHaveLength(0);
  });
});

describe('REQ-GVLC-2: single POST completed/success on valid grant, never PATCH from in_progress', () => {
  it('REQ-GVLC-2 posts exactly one completed/success run with a single POST on valid head-bound grant', async () => {
    const mod = await loadGrantValid();
    const auth = makeAuthenticator();
    const f = makeApi({ sha: SHA_A, comments: [grantComment(auth, { sha: SHA_A })], existing: [] });
    const res = await mod.checkPullRequest(f.api, REPO, 7, {
      mode: 'passkey',
      now: () => NOW,
      credentialLoader: async () => ({ credential: auth.credential }),
      evalId: 'run-42',
    });
    expect(res.valid).toBe(true);
    expect(res.state).toBe('valid');
    expect(f.writes).toHaveLength(1);
    expect(f.writes[0].method).toBe('POST');
    expect(f.writes[0].path).toBe(`/repos/${REPO}/check-runs`);
    expect(f.writes[0].body).toMatchObject({
      name: 'sdlc / grant-valid',
      head_sha: SHA_A,
      status: 'completed',
      conclusion: 'success',
      external_id: `grant-valid:7:${SHA_A}`,
    });
    expect(f.writes[0].body.output.title).toBe('Human grant valid');
    expect(f.writes[0].body.output.summary).toContain('eval_id=run-42:');
    expect(f.writes.filter(w => w.method === 'PATCH')).toHaveLength(0);
  });

  it('REQ-GVLC-2 is idempotent across repeated sweeps when completed/success already exists', async () => {
    const mod = await loadGrantValid();
    const auth = makeAuthenticator();
    const f = makeApi({ sha: SHA_A, comments: [grantComment(auth, { sha: SHA_A })], existing: [] });
    const opts = {
      mode: 'passkey',
      now: () => NOW,
      credentialLoader: async () => ({ credential: auth.credential }),
    };
    const r1 = await mod.checkPullRequest(f.api, REPO, 7, opts);
    const r2 = await mod.checkPullRequest(f.api, REPO, 7, opts);
    expect(r1.valid).toBe(true);
    expect(r2.valid).toBe(true);
    expect(f.writes).toHaveLength(1);
    expect(f.writes[0].method).toBe('POST');
  });

  it('REQ-GVLC-2 posts a fresh completed/success run after a prior completed/failure run', async () => {
    const mod = await loadGrantValid();
    const auth = makeAuthenticator();
    const f = makeApi({
      sha: SHA_A,
      comments: [grantComment(auth, { id: 1, sha: SHA_A, exp: EXPIRED }), grantComment(auth, { id: 2, sha: SHA_A, exp: FUTURE })],
      existing: [completedRun({ id: 101, sha: SHA_A, conclusion: 'failure', title: 'Grant expired', summary: 'code=expired' })],
    });
    const res = await mod.checkPullRequest(f.api, REPO, 7, {
      mode: 'passkey',
      now: () => NOW,
      credentialLoader: async () => ({ credential: auth.credential }),
    });
    expect(res.valid).toBe(true);
    expect(f.writes).toHaveLength(1);
    expect(f.writes[0].method).toBe('POST');
    expect(f.writes[0].id).not.toBe(101);
    expect(f.writes[0].body.status).toBe('completed');
    expect(f.writes[0].body.conclusion).toBe('success');
  });
});

describe('REQ-GVLC-3: legacy in_progress runs retired neutral (superseded), fresh success posted', () => {
  it('REQ-GVLC-3 posts a fresh completed/success run first and retires stranded legacy in_progress run as completed/neutral', async () => {
    const mod = await loadGrantValid();
    const auth = makeAuthenticator();
    const f = makeApi({
      sha: SHA_A,
      comments: [grantComment(auth, { sha: SHA_A })],
      existing: [legacyInProgressRun({ id: 123, sha: SHA_A })],
    });
    const res = await mod.checkPullRequest(f.api, REPO, 7, {
      mode: 'passkey',
      now: () => NOW,
      credentialLoader: async () => ({ credential: auth.credential }),
    });
    expect(res.valid).toBe(true);
    expect(res.state).toBe('valid');
    expect(f.writes).toHaveLength(2);

    // Write 0 MUST be the fresh POST completed/success (fail-closed ordering before retiring neutral).
    expect(f.writes[0].method).toBe('POST');
    expect(f.writes[0].path).toBe(`/repos/${REPO}/check-runs`);
    expect(f.writes[0].id).not.toBe(123);
    expect(f.writes[0].body).toMatchObject({
      name: 'sdlc / grant-valid',
      head_sha: SHA_A,
      status: 'completed',
      conclusion: 'success',
      external_id: `grant-valid:7:${SHA_A}`,
    });

    // Write 1 retires the legacy in_progress run as completed/neutral with a superseded note.
    expect(f.writes[1].method).toBe('PATCH');
    expect(f.writes[1].path).toBe(`/repos/${REPO}/check-runs/123`);
    expect(f.writes[1].body.status).toBe('completed');
    expect(f.writes[1].body.conclusion).toBe('neutral');
    expect(f.writes[1].body.external_id).toBe(`grant-valid:7:${SHA_A}`);
    const note = `${f.writes[1].body.output?.title ?? ''} ${f.writes[1].body.output?.summary ?? ''}`;
    expect(note).toMatch(/superseded/i);

    // Never PATCH any run to success.
    expect(f.writes.some(w => w.method === 'PATCH' && w.body.conclusion === 'success')).toBe(false);
  });

  it('REQ-GVLC-3 retires multiple stranded legacy in_progress runs while posting only one fresh completed/success', async () => {
    const mod = await loadGrantValid();
    const auth = makeAuthenticator();
    const f = makeApi({
      sha: SHA_A,
      comments: [grantComment(auth, { sha: SHA_A })],
      existing: [legacyInProgressRun({ id: 123, sha: SHA_A }), legacyInProgressRun({ id: 124, sha: SHA_A })],
    });
    const res = await mod.checkPullRequest(f.api, REPO, 7, {
      mode: 'passkey',
      now: () => NOW,
      credentialLoader: async () => ({ credential: auth.credential }),
    });
    expect(res.valid).toBe(true);
    const posts = f.writes.filter(w => w.method === 'POST');
    const patches = f.writes.filter(w => w.method === 'PATCH');
    expect(posts).toHaveLength(1);
    expect(posts[0].body.status).toBe('completed');
    expect(posts[0].body.conclusion).toBe('success');
    expect(patches).toHaveLength(2);
    expect(patches.map(p => p.id).sort()).toEqual([123, 124]);
    for (const p of patches) {
      expect(p.body.status).toBe('completed');
      expect(p.body.conclusion).toBe('neutral');
      expect(`${p.body.output?.title ?? ''} ${p.body.output?.summary ?? ''}`).toMatch(/superseded/i);
    }
  });

  it('REQ-GVLC-3 heals an unretired legacy in_progress run on a later sweep without posting a duplicate success', async () => {
    const mod = await loadGrantValid();
    const auth = makeAuthenticator();
    const f = makeApi({
      sha: SHA_A,
      comments: [grantComment(auth, { sha: SHA_A })],
      existing: [
        legacyInProgressRun({ id: 123, sha: SHA_A }),
        completedRun({ id: 501, sha: SHA_A, conclusion: 'success' }),
      ],
    });
    const res = await mod.checkPullRequest(f.api, REPO, 7, {
      mode: 'passkey',
      now: () => NOW,
      credentialLoader: async () => ({ credential: auth.credential }),
    });
    expect(res.valid).toBe(true);
    expect(f.writes.filter(w => w.method === 'POST')).toHaveLength(0);
    const patches = f.writes.filter(w => w.method === 'PATCH');
    expect(patches).toHaveLength(1);
    expect(patches[0].id).toBe(123);
    expect(patches[0].body.status).toBe('completed');
    expect(patches[0].body.conclusion).toBe('neutral');
    expect(`${patches[0].body.output?.title ?? ''} ${patches[0].body.output?.summary ?? ''}`).toMatch(/superseded/i);
  });
});

describe('REQ-GVLC-4: expiry, head change, revocation POST new completed/failure (never PATCH)', () => {
  it('REQ-GVLC-4 posts a new completed/failure run on grant expiry and never PATCHes existing completed/success', async () => {
    const mod = await loadGrantValid();
    const auth = makeAuthenticator();
    const f = makeApi({
      sha: SHA_A,
      comments: [grantComment(auth, { sha: SHA_A, exp: EXPIRED })],
      existing: [completedRun({ id: 100, sha: SHA_A, conclusion: 'success' })],
    });
    const res = await mod.checkPullRequest(f.api, REPO, 7, {
      mode: 'passkey',
      now: () => NOW,
      credentialLoader: async () => ({ credential: auth.credential }),
    });
    expect(res.valid).toBe(false);
    expect(res.state).toBe('invalid');
    expect(res.code).toBe('expired');
    expect(f.writes).toHaveLength(1);
    expect(f.writes[0].method).toBe('POST');
    expect(f.writes[0].body.status).toBe('completed');
    expect(f.writes[0].body.conclusion).toBe('failure');
    expect(f.writes[0].body.output.summary).toContain('expired');
    expect(f.writes.filter(w => w.method === 'PATCH')).toHaveLength(0);
  });

  it('REQ-GVLC-4 posts a new completed/failure run on mid-evaluation head change and never PATCHes existing success', async () => {
    const mod = await loadGrantValid();
    const auth = makeAuthenticator();
    let pullReads = 0;
    const f = makeApi({
      sha: SHA_A,
      comments: [grantComment(auth, { sha: SHA_A })],
      existing: [completedRun({ id: 100, sha: SHA_A, conclusion: 'success' })],
      onPullRead: pr => (++pullReads === 1 ? pr : { ...pr, head: { ...pr.head, sha: SHA_B } }),
    });
    const res = await mod.checkPullRequest(f.api, REPO, 7, {
      mode: 'passkey',
      now: () => NOW,
      credentialLoader: async () => ({ credential: auth.credential }),
    });
    expect(res.valid).toBe(false);
    expect(res.state).toBe('invalid');
    expect(res.code).toBe('pr_changed');
    expect(f.writes).toHaveLength(1);
    expect(f.writes[0].method).toBe('POST');
    expect(f.writes[0].body.status).toBe('completed');
    expect(f.writes[0].body.conclusion).toBe('failure');
    expect(f.writes.filter(w => w.method === 'PATCH')).toHaveLength(0);
  });

  it('REQ-GVLC-4 posts a new completed/failure run on grant revocation when completed/success already exists', async () => {
    const mod = await loadGrantValid();
    const auth = makeAuthenticator();
    const f = makeApi({
      sha: SHA_A,
      comments: [],
      existing: [completedRun({ id: 100, sha: SHA_A, conclusion: 'success' })],
    });
    const res = await mod.checkPullRequest(f.api, REPO, 7, {
      mode: 'passkey',
      now: () => NOW,
      credentialLoader: async () => ({ credential: auth.credential }),
    });
    expect(res.valid).toBe(false);
    expect(res.state).toBe('invalid');
    expect(res.code).toBe('revoked');
    expect(f.writes).toHaveLength(1);
    expect(f.writes[0].method).toBe('POST');
    expect(f.writes[0].body.status).toBe('completed');
    expect(f.writes[0].body.conclusion).toBe('failure');
    expect(f.writes.filter(w => w.method === 'PATCH')).toHaveLength(0);
  });

  it('REQ-GVLC-4 posts a new completed/failure run and never PATCHes a legacy in_progress run on bad_signature', async () => {
    const mod = await loadGrantValid();
    const auth = makeAuthenticator();
    const f = makeApi({
      sha: SHA_A,
      comments: [tamperedComment(auth, { sha: SHA_A })],
      existing: [legacyInProgressRun({ id: 123, sha: SHA_A })],
    });
    const res = await mod.checkPullRequest(f.api, REPO, 7, {
      mode: 'passkey',
      now: () => NOW,
      credentialLoader: async () => ({ credential: auth.credential }),
    });
    expect(res.valid).toBe(false);
    expect(res.state).toBe('invalid');
    expect(res.code).toBe('bad_signature');
    expect(f.writes).toHaveLength(1);
    expect(f.writes[0].method).toBe('POST');
    expect(f.writes[0].id).not.toBe(123);
    expect(f.writes[0].body.status).toBe('completed');
    expect(f.writes[0].body.conclusion).toBe('failure');
    expect(f.writes.filter(w => w.method === 'PATCH')).toHaveLength(0);
  });

  it('REQ-GVLC-4 is idempotent across repeated sweeps when identical completed/failure already exists', async () => {
    const mod = await loadGrantValid();
    const auth = makeAuthenticator();
    const f = makeApi({
      sha: SHA_A,
      comments: [grantComment(auth, { sha: SHA_A, exp: EXPIRED })],
      existing: [],
    });
    const opts = {
      mode: 'passkey',
      now: () => NOW,
      credentialLoader: async () => ({ credential: auth.credential }),
    };
    const r1 = await mod.checkPullRequest(f.api, REPO, 7, opts);
    const r2 = await mod.checkPullRequest(f.api, REPO, 7, opts);
    expect(r1.code).toBe('expired');
    expect(r2.code).toBe('expired');
    expect(f.writes).toHaveLength(1);
    expect(f.writes[0].method).toBe('POST');
    expect(f.writes[0].body.conclusion).toBe('failure');
  });
});

describe('REQ-GVLC-5: forgery guards, competing producer, concurrent sweeps, no token leakage', () => {
  it('REQ-GVLC-5 rejects grants bound to another head SHA, PR number, or repo (never yields success)', async () => {
    const mod = await loadGrantValid();
    const auth = makeAuthenticator();
    const opts = {
      mode: 'passkey',
      now: () => NOW,
      credentialLoader: async () => ({ credential: auth.credential }),
    };

    const otherHead = makeApi({ sha: SHA_A, comments: [grantComment(auth, { sha: SHA_B })] });
    const rHead = await mod.checkPullRequest(otherHead.api, REPO, 7, opts);
    expect(rHead.valid).toBe(false);
    expect(otherHead.writes.some(w => w.body.conclusion === 'success')).toBe(false);

    const otherPr = makeApi({ sha: SHA_A, comments: [grantComment(auth, { pr: 99, sha: SHA_A })] });
    const rPr = await mod.checkPullRequest(otherPr.api, REPO, 7, opts);
    expect(rPr.valid).toBe(false);
    expect(otherPr.writes.some(w => w.body.conclusion === 'success')).toBe(false);

    const otherRepo = makeApi({ sha: SHA_A, comments: [grantComment(auth, { repo: OTHER_REPO, sha: SHA_A })] });
    const rRepo = await mod.checkPullRequest(otherRepo.api, REPO, 7, opts);
    expect(rRepo.valid).toBe(false);
    expect(otherRepo.writes.some(w => w.body.conclusion === 'success')).toBe(false);
  });

  it('REQ-GVLC-5 fails closed on a competing run from another producer and never retires it', async () => {
    const mod = await loadGrantValid();
    const auth = makeAuthenticator();
    const competingRun = {
      id: 55,
      name: 'sdlc / grant-valid',
      head_sha: SHA_A,
      status: 'in_progress',
      conclusion: null,
      app: { id: 15368 },
      external_id: 'spoofed-external-id',
      output: { title: 'Spoofed', summary: 'spoofed' },
    };
    const f = makeApi({
      sha: SHA_A,
      comments: [grantComment(auth, { sha: SHA_A })],
      existing: [competingRun],
    });
    const res = await mod.checkPullRequest(f.api, REPO, 7, {
      mode: 'passkey',
      now: () => NOW,
      credentialLoader: async () => ({ credential: auth.credential }),
    });
    expect(res.valid).toBe(false);
    expect(res.state).toBe('invalid');
    expect(res.code).toBe('competing_run');
    expect(f.writes).toHaveLength(1);
    expect(f.writes[0].method).toBe('POST');
    expect(f.writes[0].body.status).toBe('completed');
    expect(f.writes[0].body.conclusion).toBe('failure');
    expect(f.writes.filter(w => w.method === 'PATCH')).toHaveLength(0);
  });

  it('REQ-GVLC-5 yields at most one completed/success run across two concurrent overlapping sweeps', async () => {
    const mod = await loadGrantValid();
    const auth = makeAuthenticator();
    const comment = grantComment(auth, { sha: SHA_A });

    // Shared mutable state for both concurrent sweeps.
    const writes = [];
    const runs = [];
    let nextId = 500;
    const pr = makePr({ number: 7, sha: SHA_A });

    // Barrier: both sweeps read initialRuns = [] concurrently, then Sweep 1 finishes POST before Sweep 2 enters publish().
    let initialReads = 0;
    let releaseBothInitialReads;
    const bothReadInitial = new Promise(r => { releaseBothInitialReads = r; });
    let releaseSweep2;
    const sweep1Posted = new Promise(r => { releaseSweep2 = r; });

    const makeSweepApi = isSweep2 => async (p, method = 'GET', body) => {
      if (method === 'POST' && p.endsWith('/check-runs')) {
        const created = { id: ++nextId, app: { id: 15368 }, ...structuredClone(body) };
        writes.push({ method, path: p, body: structuredClone(body), id: created.id });
        runs.push(created);
        releaseSweep2();
        return created;
      }
      if (method === 'PATCH' && /\/check-runs\/\d+$/.test(p)) {
        const id = Number(p.split('/').pop());
        writes.push({ method, path: p, body: structuredClone(body), id });
        return { id, ...structuredClone(body) };
      }
      if (p.includes('/check-runs?check_name=sdlc')) {
        if (initialReads < 2) {
          initialReads++;
          if (initialReads === 2) releaseBothInitialReads();
          await bothReadInitial;
        }
        return { check_runs: runs.map(r => structuredClone(r)) };
      }
      if (p.includes('/check-runs?')) return { check_runs: [] };
      if (p.includes('/issues/7/comments')) {
        if (isSweep2) await sweep1Posted;
        return [comment];
      }
      if (p.includes('/pulls/7/files')) return [];
      if (p.includes('/pulls?state=open')) return [pr];
      if (p.endsWith('/pulls/7')) return pr;
      return [];
    };

    const opts = {
      mode: 'passkey',
      now: () => NOW,
      credentialLoader: async () => ({ credential: auth.credential }),
    };
    const [r1, r2] = await Promise.all([
      mod.checkPullRequest(makeSweepApi(false), REPO, 7, { ...opts, evalId: 'sweep-1' }),
      mod.checkPullRequest(makeSweepApi(true), REPO, 7, { ...opts, evalId: 'sweep-2' }),
    ]);

    const successPosts = writes.filter(w => w.method === 'POST' && w.body.conclusion === 'success');
    expect(successPosts).toHaveLength(1);
    expect([r1.valid, r2.valid].sort()).toEqual([false, true]);
    expect([r1.code, r2.code]).toContain('race_aborted');
  });

  it('REQ-GVLC-5 aborts stale success when grant expires mid-evaluation', async () => {
    const mod = await loadGrantValid();
    const auth = makeAuthenticator();
    const exp = new Date(NOW + 2000).toISOString();
    let clock = NOW;
    const f = makeApi({ sha: SHA_A, comments: [grantComment(auth, { sha: SHA_A, exp })] });
    const racingApi = async (p, method = 'GET', body) => {
      if (p.includes('/pulls?state=open')) clock = NOW + 5000;
      return f.api(p, method, body);
    };
    const res = await mod.checkPullRequest(racingApi, REPO, 7, {
      mode: 'passkey',
      now: () => clock,
      credentialLoader: async () => ({ credential: auth.credential }),
    });
    expect(res.valid).toBe(false);
    expect(res.code).toBe('expired');
    expect(f.writes.some(w => w.body.conclusion === 'success')).toBe(false);
    expect(f.writes).toHaveLength(1);
    expect(f.writes[0].method).toBe('POST');
    expect(f.writes[0].body.conclusion).toBe('failure');
  });

  it('REQ-GVLC-5 never leaks GitHub token in API errors, return values, or check-run outputs', async () => {
    const mod = await loadGrantValid();
    const auth = makeAuthenticator();
    const SENTINEL_TOKEN = 'ghs_FAKE_SENTINEL_TOKEN_DO_NOT_LEAK_98765';

    // 1. Failed HTTP response must not leak token in thrown error.
    const failingClient = mod.githubClient(SENTINEL_TOKEN, async () => ({
      ok: false,
      status: 401,
      json: async () => ({ message: 'Bad credentials' }),
    }));
    let caught = '';
    try {
      await failingClient(`/repos/${REPO}/pulls/7`);
    } catch (err) {
      caught = String(err?.message ?? err);
    }
    expect(caught).toContain('HTTP 401');
    expect(caught).not.toContain(SENTINEL_TOKEN);

    // 2. Full checkPullRequest via githubClient must not leak token in outputs or result.
    const f = makeApi({ sha: SHA_A, comments: [grantComment(auth, { sha: SHA_A })] });
    const fakeFetch = async (url, init = {}) => {
      const path = new URL(url).pathname + new URL(url).search;
      const body = init.body ? JSON.parse(init.body) : undefined;
      const data = await f.api(path, init.method ?? 'GET', body);
      return { ok: true, status: 200, json: async () => data };
    };
    const client = mod.githubClient(SENTINEL_TOKEN, fakeFetch);
    const res = await mod.checkPullRequest(client, REPO, 7, {
      mode: 'passkey',
      now: () => NOW,
      credentialLoader: async () => ({ credential: auth.credential }),
    });
    expect(res.valid).toBe(true);
    const serialized = JSON.stringify({ res, writes: f.writes });
    expect(serialized).not.toContain(SENTINEL_TOKEN);
  });
});
