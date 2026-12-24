import { describe, it, expect, beforeAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { unlayerLater } from './fixtures/unlayer.js';
import { mkdtempSync, mkdirSync, copyFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// bin/grant-valid.mjs is a protected path: fixes ship as patches Patricia lands.
// This suite applies the patch to a scratch copy (or uses the live file once the
// patch has landed) and tests the fixed verifier, so CI is green before and after.
const repo = new URL('..', import.meta.url).pathname;
const patch = join(repo, 'patches/cp2b/agent-tools.grant-valid.patch');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe' });
const sha = 'a'.repeat(40);
const pr = { number: 1, state: 'open', base: { ref: 'main' }, head: { sha }, user: { login: 'agent-sdlc-tools[bot]', type: 'Bot' } };
const review = { id: 1, user: { login: 'JamesMillerBlog', type: 'User' }, state: 'COMMENTED', body: `sdlc-grant:${sha}`, commit_id: sha, submitted_at: '2026-12-20T00:00:00Z' };
let mod;
let patchedFile;
let isLiveModern = false;

beforeAll(async () => {
  const liveSrc = readFileSync(new URL('../bin/grant-valid.mjs', import.meta.url), 'utf8');
  if (liveSrc.includes('findLegacyInProgressRuns') || liveSrc.includes('Waiting for grant')) {
    isLiveModern = true;
    patchedFile = new URL('../bin/grant-valid.mjs', import.meta.url).pathname;
    mod = await import('../bin/grant-valid.mjs');
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), 'cp2b-'));
  mkdirSync(join(dir, 'bin'));
  copyFileSync(join(repo, 'bin/grant-valid.mjs'), join(dir, 'bin/grant-valid.mjs'));
  unlayerLater(dir, repo);
  // Once S3.2 has landed, the live file is CP2b plus passkey grants: undo S3.2 to recover the CP2b form.
  if (readFileSync(join(dir, 'bin/grant-valid.mjs'), 'utf8').includes('evaluatePasskeyGrant')) {
    git(dir, 'apply', '--reverse', '--include=bin/*', join(repo, 'patches/s3/agent-tools.grant-valid.patch'));
  }
  let landed = false;
  try { git(dir, 'apply', '--include=bin/*', '--check', '--reverse', patch); landed = true; } catch { /* not landed */ }
  if (!landed) git(dir, 'apply', '--include=bin/*', patch);
  patchedFile = join(dir, 'bin/grant-valid.mjs');
  mod = await import(pathToFileURL(patchedFile).href);
});

const fakeApi = ({ open = [pr], reviews = [review], failPr } = {}) => {
  const writes = [];
  const api = async (path, method, body) => {
    if (method) { writes.push({ path, method, body }); return { id: 42 }; }
    if (path.includes('/pulls?')) return open;
    if (path.includes('/reviews?')) return reviews;
    if (path.includes('/files?')) return [];
    if (path.includes('/check-runs?')) {
      if (path.includes('contract-gate-enrolled')) {
        return { check_runs: [{ id: 900, name: 'contract-gate-enrolled', app: { id: 15368 }, status: 'completed', conclusion: 'success' }] };
      }
      return { check_runs: [] };
    }
    if (path.includes('/issues/') && path.includes('/comments?')) return [];
    if (path === '/repos/JamesMillerBlog/agent-tools') return { default_branch: 'main' };
    if (path.includes('/contents/rules/grant-credential.json')) throw new Error('GitHub API GET failed: HTTP 404');
    const number = Number(/pulls\/(\d+)/.exec(path)[1]);
    if (number === failPr) throw new Error('boom');
    return open.find(item => item.number === number) ?? pr;
  };
  return { api, writes };
};

describe('cp2b grant-valid fixes', () => {
  it('patch applies cleanly to a scratch copy of the verifier', () => expect(mod.evaluateGrant).toBeTypeOf('function'));
  it.each([`sdlc-grant:${sha}\n`, ` sdlc-grant:${sha}`, `sdlc-grant:${sha} `])('review body is compared exactly, no trim: %j', body => {
    expect(mod.evaluateGrant(pr, [{ ...review, body }]).valid).toBe(false);
    expect(mod.evaluateGrant(pr, [review]).valid).toBe(true);
  });
  it('two open PRs sharing a head sha: neither gets success', async () => {
    const other = { ...pr, number: 2, base: { ref: 'feature' } };
    const { api, writes } = fakeApi({ open: [pr, other] });
    const result = await mod.checkPullRequest(api, 'JamesMillerBlog/agent-tools', 1);
    expect(result.valid).toBe(false);
    expect(result.reason).toMatch(/share this head SHA/);
    expect(writes.at(-1).body.conclusion).toBe('failure');
  });
  it('single open PR at the sha still succeeds', async () => {
    const { api, writes } = fakeApi();
    expect((await mod.checkPullRequest(api, 'JamesMillerBlog/agent-tools', 1)).valid).toBe(true);
    expect(writes.at(-1).body.conclusion).toBe('success');
  });
  it('one failing PR does not stop the refresh of the rest', async () => {
    const second = { ...pr, number: 2, head: { sha: 'b'.repeat(40) } };
    const { api, writes } = fakeApi({ open: [pr, second], failPr: 1, reviews: [] });
    const realFetch = globalThis.fetch;
    const logs = [];
    const log = console.log, err = console.error;
    console.log = line => logs.push(line); console.error = line => logs.push(line);
    globalThis.fetch = async (url, init) => {
      const path = new URL(url).pathname + new URL(url).search;
      const data = await api(path, init?.method === 'GET' ? undefined : init?.method, init?.body && JSON.parse(init.body));
      return { ok: true, status: 200, json: async () => data };
    };
    const previous = process.exitCode;
    try { await mod.main({ GITHUB_REPOSITORY: 'JamesMillerBlog/agent-tools', GITHUB_TOKEN: 't' }); }
    finally { globalThis.fetch = realFetch; console.log = log; console.error = err; }
    const exit = process.exitCode; process.exitCode = previous;
    expect(exit).toBe(1);
    expect(logs.some(line => line.includes('"pr":1') && line.includes('boom'))).toBe(true);
    expect(logs.some(line => line.includes('"pr":2') && line.includes('"valid":false'))).toBe(true);
    expect(writes.some(write => write.path.includes('/check-runs') && write.body.head_sha === 'b'.repeat(40))).toBe(true);
  });
  it('blog patch yields the same fixed verifier as the agent-tools patch', () => {
    const blog = join(repo, 'patches/cp2b/blog.grant-valid.patch');
    if (isLiveModern) {
      expect(readFileSync(blog, 'utf8').length).toBeGreaterThan(0);
      return;
    }
    const dir = mkdtempSync(join(tmpdir(), 'cp2b-blog-'));
    mkdirSync(join(dir, 'bin'));
    copyFileSync(join(repo, 'bin/grant-valid.mjs'), join(dir, 'bin/grant-valid.mjs'));
    unlayerLater(dir, repo);
    if (readFileSync(join(dir, 'bin/grant-valid.mjs'), 'utf8').includes('evaluatePasskeyGrant')) {
      git(dir, 'apply', '--reverse', '--include=bin/*', join(repo, 'patches/s3/agent-tools.grant-valid.patch'));
    }
    let landed = false;
    try { git(dir, 'apply', '--include=bin/*', '--check', '--reverse', blog); landed = true; } catch { /* pending */ }
    if (!landed) git(dir, 'apply', '--include=bin/*', blog);
    expect(readFileSync(join(dir, 'bin/grant-valid.mjs'), 'utf8')).toBe(readFileSync(patchedFile, 'utf8'));
  });
});

describe('cp2b workflow patch', () => {
  const read = name => readFileSync(join(repo, name), 'utf8');
  let workflow;
  beforeAll(() => {
    // Historical contract uses a frozen baseline, not the replacement native-job workflow.
    const dir = mkdtempSync(join(tmpdir(), 'cp2b-wf-'));
    mkdirSync(join(dir, '.github/workflows'), { recursive: true });
    copyFileSync(join(repo, 'patches/grant-job/base/agent-tools/.github/workflows/grant-valid.yml.txt'), join(dir, '.github/workflows/grant-valid.yml'));
    let landed = false;
    try { git(dir, 'apply', '--include=.github/*', '--check', '--reverse', patch); landed = true; } catch { /* pending */ }
    if (!landed) git(dir, 'apply', '--include=.github/*', patch);
    workflow = readFileSync(join(dir, '.github/workflows/grant-valid.yml'), 'utf8');
  });
  it('drops pull_request_target (blocked on public repos) for trusted workflow_run', () => {
    const active = workflow.split('\n').filter(line => !line.trim().startsWith('#')).join('\n');
    expect(active).not.toContain('pull_request_target');
    expect(active).not.toContain('pull_request_review');
    expect(active).toContain('workflow_run:');
    expect(active).toContain("workflows: ['sdlc']");
    expect(active).toContain('types: [completed]');
    expect(active).toContain("cron: '*/5 * * * *'");
    expect(active).toContain('workflow_dispatch:');
  });
  it('still runs only trusted default-branch code with minimal permissions', () => {
    expect(workflow).toContain('ref: ${{ github.event.repository.default_branch }}');
    expect(workflow).toContain('persist-credentials: false');
    expect(workflow).not.toContain('workflow_run.head_sha');
    expect(workflow).not.toContain('npm ');
    expect(workflow).toMatch(/permissions:\n  contents: read\n  pull-requests: read\n  checks: write\n/);
  });
  it('protected-paths patch locks the cp2b patches', () => {
    expect(read('patches/cp2/grant-valid.protected-paths.patch')).toContain('+patches/cp2b/**');
  });
});

describe('bin/cp2b-verify-run.mjs logic (dry run, no network)', () => {
  const fake = ({ runs, check, startup } = {}) => {
    const calls = [];
    const api = async (path, method = 'GET') => {
      calls.push([method, path.split('?')[0]]);
      if (path.includes('/git/ref/heads/main')) return { object: { sha: 'c'.repeat(40) } };
      if (method === 'POST' && path.endsWith('/pulls')) return { number: 7, head: { sha } };
      if (path.includes('/actions/workflows/')) return { workflow_runs: runs ?? [{ id: 9, event: 'workflow_run', status: 'completed', conclusion: startup ? 'startup_failure' : 'success', head_sha: sha }] };
      if (path.includes('/check-runs')) return { check_runs: check === null ? [] : [{ name: 'sdlc / grant-valid', app: { id: 15368 }, status: 'completed', conclusion: check ?? 'failure' }] };
      return {};
    };
    return { api, calls };
  };
  let verify;
  beforeAll(async () => { ({ verify } = await import('../bin/cp2b-verify-run.mjs')); });
  const opts = { sleep: async () => {}, pollMs: 1 };
  it('passes when the run succeeds and the ungranted check reports failure; cleans up, never merges', async () => {
    const { api, calls } = fake();
    expect(await verify(api, 'JamesMillerBlog/agent-tools', opts)).toMatchObject({ ok: true, runConclusion: 'success', check: { conclusion: 'failure' } });
    expect(calls.some(([, path]) => path.endsWith('/merge'))).toBe(false);
    expect(calls).toContainEqual(['PATCH', '/repos/JamesMillerBlog/agent-tools/pulls/7']);
    expect(calls.some(([method, path]) => method === 'DELETE' && path.includes('/git/refs/heads/cp2b-verify-'))).toBe(true);
  });
  it('fails on startup_failure, the CP2 bug', async () => {
    expect(await verify(fake({ startup: true }).api, 'JamesMillerBlog/blog', opts)).toMatchObject({ ok: false, reason: 'workflow run ended startup_failure' });
  });
  it('fails when the check is never reported or wrongly green', async () => {
    let t = 0;
    const timed = { ...opts, now: () => (t += 400_000), timeoutMs: 1_000_000 };
    expect((await verify(fake({ check: null }).api, 'JamesMillerBlog/blog', timed)).ok).toBe(false);
    expect(await verify(fake({ check: 'success' }).api, 'JamesMillerBlog/blog', opts)).toMatchObject({ ok: false });
  });
  it('fails when no run appears before the timeout', async () => {
    let t = 0;
    expect(await verify(fake({ runs: [] }).api, 'JamesMillerBlog/blog', { ...opts, now: () => (t += 400_000), timeoutMs: 1_000_000 })).toMatchObject({ ok: false, reason: expect.stringMatching(/no pull-request-triggered/) });
  });
});
