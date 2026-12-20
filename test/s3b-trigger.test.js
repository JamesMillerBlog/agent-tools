// S3.4 workflow patch (patches/s3b): issue_comment trigger for grant comments. The workflow file is protected,
// so the patch is applied to a scratch copy here (or the live file once landed) and checked.
import { describe, it, expect, beforeAll } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, copyFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkPullRequest } from '../bin/grant-valid.mjs';
import { makeAuthenticator } from './fixtures/soft-authenticator.js';
import { encodeGrant } from '../src/lib/grant.js';

const repoDir = new URL('..', import.meta.url).pathname;
const WF = '.github/workflows/grant-valid.yml';
const patches = ['agent-tools', 'blog'].map(n => join(repoDir, `patches/s3b/${n}.grant-valid-trigger.patch`));
const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString();
let before; let after; let landed = false;

beforeAll(() => {
  const dir = mkdtempSync(join(tmpdir(), 's3b-'));
  mkdirSync(join(dir, '.github/workflows'), { recursive: true });
  // Historical patch contract: never apply retired patches to the new native-job workflow.
  copyFileSync(join(repoDir, 'patches/grant-job/base/agent-tools', `${WF}.txt`), join(dir, WF));
  git(dir, 'init', '-q');
  // Landed once the live file has the trigger (it may since carry the later s3e `contains` filter, so the reverse check alone is not enough).
  landed = readFileSync(join(dir, WF), 'utf8').includes('issue_comment:');
  before = landed ? null : readFileSync(join(dir, WF), 'utf8');
  if (!landed) git(dir, 'apply', patches[0]);
  after = readFileSync(join(dir, WF), 'utf8');
  globalThis.__s3bDir = dir;
});

describe('s3b workflow patch', () => {
  it('both historical patches apply (or are already landed) on the frozen workflow', () => {
    for (const p of patches) {
      let ok = true;
      try { git(globalThis.__s3bDir, 'apply', '--check', '--reverse', p); } catch { ok = false; }
      if (!ok && !landed) {
        const d = mkdtempSync(join(tmpdir(), 's3b-b-'));
        mkdirSync(join(d, '.github/workflows'), { recursive: true });
        copyFileSync(join(repoDir, 'patches/grant-job/base/agent-tools', `${WF}.txt`), join(d, WF));
        git(d, 'init', '-q');
        expect(() => git(d, 'apply', '--check', p)).not.toThrow();
      }
    }
  });
  it('adds only the issue_comment (created) trigger and a body-prefix filter', () => {
    const active = after.split('\n').filter(l => !l.trim().startsWith('#')).join('\n');
    expect(active).toMatch(/issue_comment:\n    types: \[created\]/);
    expect(active).toMatch(/(startsWith|contains)\(github\.event\.comment\.body, 'sdlc-grant-v2 '\)/);
    expect(active).toContain('github.event.issue.pull_request != null');
    expect(active).toContain('workflow_run:');
    expect(active).toContain('workflow_dispatch:');
    expect(active).toContain("cron: '*/5 * * * *'");
  });
  it('non-grant comments get a private concurrency group so they cannot cancel pending refreshes', () => {
    expect(after).toContain("format('sdlc-grant-valid-skip-{0}', github.run_id)");
    expect(after).toContain("'sdlc-grant-valid-refresh'");
    expect(after).toMatch(/cancel-in-progress: false/);
    const group = after.match(/group: >-\n([\s\S]*?)\n  cancel-in-progress/)[1];
    expect(group).toMatch(/(startsWith|contains)\(github\.event\.comment\.body, 'sdlc-grant-v2 '\)/);
  });
  it('keeps the trusted checkout and the minimal permissions', () => {
    expect(after).toContain('ref: ${{ github.event.repository.default_branch }}');
    expect(after).toContain('persist-credentials: false');
    expect(after).toMatch(/permissions:\n  contents: read\n  pull-requests: read\n  checks: write\n/);
    const active = after.split('\n').filter(l => !l.trim().startsWith('#')).join('\n');
    expect(active).not.toMatch(/pull_request_target|workflow_run\.head_sha|head\.sha|npm /);
  });
  it('never interpolates comment content into a script or env', () => {
    const run = after.split('\n').filter(l => /^\s+(run|env):|^\s+[A-Z_]+: \$\{\{/.test(l) || /^\s+run:/.test(l)).join('\n');
    expect(run).not.toMatch(/github\.event\.(comment|issue)/);
    const afterIf = after.replace(/if: >-[\s\S]*?\n    runs-on/, 'runs-on').replace(/group: >-[\s\S]*?\n  cancel-in-progress/, 'cancel-in-progress');
    expect(afterIf).not.toMatch(/github\.event\.comment/);
  });
  it('only changes the trigger, the job if and the concurrency group line', () => {
    if (landed) return;
    expect(before).toBeTruthy();
    const removed = before.split('\n').filter(l => !after.split('\n').includes(l));
    expect(removed).toEqual(['  group: sdlc-grant-valid-refresh']); // nothing else from the base was removed or changed
  });
  const actionlint = process.env.ACTIONLINT || (existsSync('/tmp/al/actionlint') ? '/tmp/al/actionlint' : null);
  it.skipIf(!actionlint)('actionlint is clean on the patched workflow', () => {
    const r = spawnSync(actionlint, [join(globalThis.__s3bDir, WF)], { encoding: 'utf8' });
    expect(r.stdout + r.stderr).toBe('');
    expect(r.status).toBe(0);
  });
});

describe('verifier behind the comment trigger', () => {
  const REPO = 'JamesMillerBlog/agent-tools';
  const auth = makeAuthenticator();
  const NOW = Date.parse('2026-12-20T12:00:00Z');
  const EXP = new Date(NOW + 3600_000).toISOString();
  const sha = c => c.repeat(40);
  const fake = ({ head, comments }) => {
    const writes = [];
    const api = async (path, method, body) => {
      if (method) { writes.push(body); return { id: 1 }; }
      if (path === `/repos/${REPO}`) return { default_branch: 'main' };
      if (path.startsWith(`/repos/${REPO}/contents/rules/grant-credential.json`)) return { encoding: 'base64', content: Buffer.from(JSON.stringify(auth.credential)).toString('base64') };
      if (path.includes('/check-runs?')) return { check_runs: [] };
      if (path.includes('/pulls?')) return [];
      if (/pulls\/1\/reviews\?/.test(path)) return [];
      if (/issues\/1\/comments\?/.test(path)) return /page=1/.test(path) ? comments : [];
      if (/pulls\/1$/.test(path)) return { number: 1, state: 'open', base: { ref: 'main' }, head: { sha: head }, user: { login: 'agent-sdlc-tools[bot]', type: 'Bot' } };
      throw new Error(`unexpected ${path}`);
    };
    return { api, writes };
  };
  const line = (s, entries = [{ repo: REPO, pr: 1, sha: s }]) => encodeGrant(auth.assert({ entries, exp: EXP }));
  it.each(['JamesMillerBlog', 'agent-sdlc-tools[bot]', 'github-actions[bot]', 'a-stranger'])('a grant comment posted by %s turns the check green', async login => {
    const f = fake({ head: sha('a'), comments: [{ id: 1, body: line(sha('a')), user: { login, type: 'User' } }] });
    expect((await checkPullRequest(f.api, REPO, 1, { now: () => NOW })).valid).toBe(true);
    expect(f.writes.at(-1).conclusion).toBe('success');
  });
  it('a comment grant for a stale head stays red after a push', async () => {
    const f = fake({ head: sha('b'), comments: [{ id: 1, body: line(sha('a')), user: { login: 'x', type: 'User' } }] });
    const r = await checkPullRequest(f.api, REPO, 1, { now: () => NOW });
    expect(r.valid).toBe(false);
    expect(f.writes.at(-1).conclusion).toBe('failure');
  });
});
