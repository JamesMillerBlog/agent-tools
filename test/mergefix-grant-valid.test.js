// patches/mergefix/*grant-valid-completed-only.patch: never an in_progress run; idempotent; fail closed. vitest.
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const repoDir = new URL('..', import.meta.url).pathname;
const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString();
const SHA = 'a'.repeat(40);
const NOW = Date.parse('2026-12-20T12:00:00Z');

// The blog verifier is still reconstructed from its fixture plus the patch; the agent-tools patch has landed (see the tools branch).
async function load(kind) {
  if (kind === 'tools') {
    // The completed-only patch landed on main in 59904e4 (PR 56 patch, JAM-358), and 24f9422
    // (one source per required context) then changed the same publish hunk inline with no patch
    // twin, so git apply can no longer reconstruct the tree in either direction. Assert the
    // landed state instead: the live verifier IS the patched verifier.
    return import(pathToFileURL(join(repoDir, 'bin/grant-valid.mjs')).href);
  }
  const dir = mkdtempSync(join(tmpdir(), `mergefix-${kind}-`));
  mkdirSync(join(dir, 'bin/lib'), { recursive: true });
  const patch = join(repoDir, 'patches/mergefix/blog.grant-valid-completed-only.patch');
  copyFileSync(join(repoDir, 'test/fixtures/blog-main/grant-valid.mjs'), join(dir, 'bin/grant-valid.mjs'));
  copyFileSync(join(repoDir, 'src/lib/grant.js'), join(dir, 'bin/lib/grant.mjs'));
  git(dir, 'apply', patch);
  return import(pathToFileURL(join(dir, 'bin/grant-valid.mjs')).href);
}

const pr = { number: 7, state: 'open', base: { ref: 'main' }, head: { sha: SHA }, user: { login: 'bot' } };
const review = { id: 1, state: 'APPROVED', body: `sdlc-grant:${SHA}`, commit_id: SHA, submitted_at: '2026-12-20T11:00:00Z', user: { login: 'JamesMillerBlog', type: 'User' } };

function fakeApi({ reviews = [], existing = [], failReviews = false } = {}) {
  const calls = [];
  const api = async (path, method = 'GET', body) => {
    calls.push({ path, method, body });
    if (method !== 'GET') return { id: 99 };
    if (/\/pulls\/7$/.test(path)) return pr;
    if (path.includes('/pulls/7/reviews')) { if (failReviews) throw new Error('boom'); return reviews; }
    if (path.includes('/check-runs?')) return { check_runs: existing };
    if (path.includes('/pulls?state=open')) return [pr];
    throw new Error(`unmocked ${path}`);
  };
  return { api, calls };
}
const writes = calls => calls.filter(c => c.method !== 'GET');

describe.each([['tools'], ['blog']])('grant-valid completed-only (%s)', kind => {
  it('valid grant: exactly one POST, already completed success, no PATCH, never in_progress', async () => {
    const m = await load(kind);
    const f = fakeApi({ reviews: [review] });
    const r = await m.checkPullRequest(f.api, `JamesMillerBlog/${kind === 'tools' ? 'agent-tools' : 'blog'}`, 7, { mode: 'either', now: () => NOW });
    expect(r.valid).toBe(true);
    const w = writes(f.calls);
    expect(w).toHaveLength(1);
    expect(w[0]).toMatchObject({ method: 'POST', body: { name: 'sdlc / grant-valid', head_sha: SHA, status: 'completed', conclusion: 'success' } });
    expect(JSON.stringify(f.calls)).not.toMatch(/in_progress|queued/);
  });

  it('changed result writes one completed run (failure -> success over an old failure run)', async () => {
    const m = await load(kind);
    const old = { id: 5, name: 'sdlc / grant-valid', status: 'completed', conclusion: 'failure', app: { id: 15368 }, output: { summary: 'No current-head human merge grant' } };
    const f = fakeApi({ reviews: [review], existing: [old] });
    await m.checkPullRequest(f.api, `JamesMillerBlog/${kind === 'tools' ? 'agent-tools' : 'blog'}`, 7, { mode: 'either', now: () => NOW });
    expect(writes(f.calls)).toHaveLength(1);
  });

  it('unchanged result writes nothing', async () => {
    const m = await load(kind);
    const same = { id: 5, name: 'sdlc / grant-valid', status: 'completed', conclusion: 'success', app: { id: 15368 }, output: { summary: 'Human grant recorded in review 1' } };
    const f = fakeApi({ reviews: [review], existing: [same] });
    const r = await m.checkPullRequest(f.api, `JamesMillerBlog/${kind === 'tools' ? 'agent-tools' : 'blog'}`, 7, { mode: 'either', now: () => NOW });
    expect(r.valid).toBe(true);
    expect(writes(f.calls)).toHaveLength(0);
  });

  it('a legacy in_progress run is replaced by a completed one; other apps are ignored', async () => {
    const m = await load(kind);
    const stuck = { id: 6, name: 'sdlc / grant-valid', status: 'in_progress', conclusion: null, app: { id: 15368 }, output: { summary: 'Human grant recorded in review 1' } };
    const spoof = { id: 7, name: 'sdlc / grant-valid', status: 'completed', conclusion: 'success', app: { id: 1 }, output: { summary: 'Human grant recorded in review 1' } };
    const f = fakeApi({ reviews: [review], existing: [stuck, spoof] });
    await m.checkPullRequest(f.api, `JamesMillerBlog/${kind === 'tools' ? 'agent-tools' : 'blog'}`, 7, { mode: 'either', now: () => NOW });
    expect(writes(f.calls)).toHaveLength(1);
    expect(writes(f.calls)[0].body.status).toBe('completed');
  });

  it('internal error: one completed failure run, original error rethrown, never in_progress', async () => {
    const m = await load(kind);
    const f = fakeApi({ failReviews: true });
    await expect(m.checkPullRequest(f.api, `JamesMillerBlog/${kind === 'tools' ? 'agent-tools' : 'blog'}`, 7, { mode: 'either', now: () => NOW })).rejects.toThrow('boom');
    const w = writes(f.calls);
    expect(w).toHaveLength(1);
    expect(w[0].body).toMatchObject({ status: 'completed', conclusion: 'failure' });
    expect(JSON.stringify(f.calls)).not.toMatch(/in_progress/);
  });
});
