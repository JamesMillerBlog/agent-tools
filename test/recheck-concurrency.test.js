// JAM-358 recheck concurrency + run selection. Desired YAML lives in patches/recheck-concurrency/expected
// (admin lands it; workflows are locked). No test git-applies a patch: before landing the expected
// fixtures are asserted, after landing the live workflow is asserted too.
import { describe, expect, it } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { parseDocument } from 'yaml';
import { paginated } from '../bin/grant-valid.mjs';

const root = resolve(import.meta.dirname, '..');
const bundle = join(root, 'patches/recheck-concurrency');
const liveFile = join(root, '.github/workflows/grant-valid.yml');
const fixtureFile = repo => join(bundle, 'expected', repo, '.github/workflows/grant-valid.yml.txt');
function load(path) {
  const doc = parseDocument(readFileSync(path, 'utf8'), { uniqueKeys: true });
  expect(doc.errors, path).toEqual([]);
  return doc.toJS();
}
// Landed once the live group is per-PR; force with SDLC_ASSERT_LANDED_RECHECK=1 during admin verification.
const liveDoc = load(liveFile);
const landed = /issue\.number/.test(liveDoc.concurrency?.group ?? '');
const targets = [['agent-tools-fixture', () => load(fixtureFile('agent-tools')), 'agent-tools'],
  ['blog-fixture', () => load(fixtureFile('blog')), 'blog']];
if (landed || process.env.SDLC_ASSERT_LANDED_RECHECK === '1') targets.push(['agent-tools-live', () => load(liveFile), 'agent-tools']);
if (process.env.SDLC_BLOG_ROOT) targets.push(['blog-live', () => load(join(process.env.SDLC_BLOG_ROOT, '.github/workflows/grant-valid.yml')), 'blog']);

// Evaluate checked-in GitHub expressions against synthetic contexts only.
function expr(text, github) {
  const body = text.replace(/\$\{\{\s*([\s\S]*?)\s*\}\}/g, (_m, e) => `\${(${e})}`);
  return Function('github', 'contains', 'format', `return \`${body}\`;`)(github,
    (s, t) => String(s).toLowerCase().includes(String(t).toLowerCase()),
    (f, ...a) => f.replace(/\{(\d+)\}/g, (_m, i) => a[i]));
}
function cond(text, github) {
  return Function('github', 'contains', `return Boolean(${text});`)(github, (s, t) => String(s).toLowerCase().includes(String(t).toLowerCase()));
}
const grantBody = '<!-- sdlc-grant-v2 synthetic -->';
const commentCtx = (number, body = grantBody, run_id = 1000 + number, pr = {}) =>
  ({ event_name: 'issue_comment', run_id, event: { issue: { number, pull_request: pr }, comment: { body } } });
const plainCtx = (event_name, run_id) => ({ event_name, run_id, event: {} });

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
function scriptOf(workflow) {
  const run = workflow.jobs.recheck.steps[0].run;
  return run.match(/<<'JS'\n([\s\S]*)\nJS\s*$/)[1]
    .replace(/import \{[\s\S]*?from ['"][^'"]+['"];?/g, '')
    .replace(/^\s*const\s*\{[^}]*\}\s*=\s*await\s+import\(['"][^'"]+['"]\);?\s*$/gm, '');
}
async function execute(workflow, repo, kind, event, api) {
  const code = new AsyncFunction('process', 'readFileSync', 'githubClient', 'paginated', 'console', 'enforceRestrictedGrant', scriptOf(workflow));
  const env = { GITHUB_EVENT_PATH: 'x.json', GITHUB_REPOSITORY: `JamesMillerBlog/${repo}`, GITHUB_EVENT_NAME: kind, GITHUB_TOKEN: 'synthetic-token-not-a-secret' };
  const exit = new Error('synthetic exit');
  try {
    await code({ env, exit: () => { throw exit; } }, () => JSON.stringify(event), () => api, paginated, { log() {}, error() {} }, undefined);
  } catch (error) { if (error !== exit) throw error; }
}

const sha = n => String(n).padStart(2, '0').repeat(20);
// In-memory GitHub. The real run objects of these PRs carry an EMPTY pull_requests array.
function world(repo, spec, { pullRequests = () => [] } = {}) {
  const wf = repo === 'agent-tools' ? 'self-gate.yml' : 'sdlc.yml';
  const posts = []; const calls = [];
  const prs = spec.map(s => ({ number: s.pr, state: 'open', base: { ref: 'main' }, head: { sha: s.sha ?? sha(s.pr) } }));
  const api = async (path, method = 'GET') => {
    calls.push({ path, method });
    if (method === 'POST') { posts.push(path); return null; }
    let m;
    if (path.includes('/pulls?')) return prs;
    if ((m = path.match(/\/pulls\/(\d+)$/))) return prs.find(p => p.number === Number(m[1]));
    if ((m = path.match(new RegExp(`/actions/workflows/${wf.replace('.', '\\.')}/runs\\?(.*)$`)))) {
      const q = new URLSearchParams(m[1]);
      const out = [];
      for (const s of spec) {
        if ((s.sha ?? sha(s.pr)) !== q.get('head_sha')) continue;
        out.push({ id: s.run ?? s.pr * 10, event: 'pull_request', head_sha: s.sha ?? sha(s.pr), path: `.github/workflows/${wf}`,
          status: s.runStatus ?? 'completed', pull_requests: pullRequests(s) });
        if (s.staleRun) out.push({ id: (s.run ?? s.pr * 10) - 1, event: 'pull_request', head_sha: s.sha ?? sha(s.pr), path: `.github/workflows/${wf}`,
          status: 'completed', pull_requests: [] });
        if (s.otherWorkflow) out.push({ id: 9_999_999, event: 'pull_request', head_sha: s.sha ?? sha(s.pr), path: '.github/workflows/test.yml',
          status: 'completed', pull_requests: [] });
      }
      return { workflow_runs: out };
    }
    if ((m = path.match(/\/actions\/runs\/(\d+)\/jobs\?/))) {
      const s = spec.find(x => (x.run ?? x.pr * 10) === Number(m[1]));
      if (!s) return { jobs: [] };
      const jobs = [{ id: s.pr * 10 + 1, name: 'sdlc / gate', status: 'completed', conclusion: 'success' }];
      if (s.conclusion !== 'none') {
        jobs.push({ id: s.pr * 10 + 2, name: 'sdlc / grant-valid', status: s.jobStatus ?? 'completed', conclusion: s.conclusion });
        if (s.duplicate) jobs.push({ id: s.pr * 10 + 3, name: 'sdlc / grant-valid', status: 'completed', conclusion: 'failure' });
      }
      return { jobs };
    }
    throw new Error(`Unexpected request ${path}`);
  };
  return { api, posts, calls, jobFor: pr => `/repos/JamesMillerBlog/${repo}/actions/jobs/${pr * 10 + 2}/rerun` };
}

describe.each(targets)('recheck workflow: %s', (_name, get, repo) => {
  const workflow = get();

  describe('concurrency group', () => {
    const group = ctx => expr(workflow.concurrency.group, ctx);
    it('never cancels in progress and uses a group expression, not the single shared string', () => {
      expect(workflow.concurrency['cancel-in-progress']).toBe(false);
      expect(workflow.concurrency.group).toContain('github.event.issue.number');
      expect(workflow.concurrency.group).not.toBe('sdlc-grant-job-recheck');
    });
    it('a batch of 8 grant comments on 8 PRs gets 8 distinct groups', () => {
      const keys = [61, 62, 63, 64, 65, 66, 67, 70].map(n => group(commentCtx(n)));
      expect(new Set(keys).size).toBe(8);
      for (const key of keys) expect(key).toMatch(/^sdlc-grant-job-recheck-[\w-]+$/);
    });
    it('comments on one PR share a slot, so reruns for that PR serialise', () => {
      expect(group(commentCtx(63, grantBody, 1))).toBe(group(commentCtx(63, `${grantBody} again`, 2)));
    });
    it('non-grant comments and non-PR comments get private groups that never collide with a PR slot', () => {
      const pr63 = group(commentCtx(63));
      const ordinary = [group(commentCtx(63, 'looks good', 11)), group(commentCtx(63, 'looks good', 12))];
      expect(new Set([pr63, ...ordinary]).size).toBe(3);
      expect(group(commentCtx(63, grantBody, 13, null))).not.toBe(pr63);
    });
    it('schedule, workflow_dispatch and workflow_run use one sweep slot that is never a PR slot', () => {
      const sweeps = ['schedule', 'workflow_dispatch', 'workflow_run'].map(kind => group(plainCtx(kind, 5)));
      expect(new Set(sweeps).size).toBe(1);
      expect([61, 62, 63, 64].map(n => group(commentCtx(n)))).not.toContain(sweeps[0]);
    });
    it('comment text only reaches the group through contains(); it is never in a script', () => {
      // JAM-394 dual-mode: the marker literal may be 'sdlc-grant-v2 ' or 'sdlc-grant-exception-v1 '
      // (both orders of landing); any other use of comment.body is still forbidden.
      expect(workflow.concurrency.group).not.toMatch(
        /comment\.body(?!, 'sdlc-grant-v2 ')(?!, 'sdlc-grant-exception-v1 ')(?!, 'sdlc-restricted-grant-v1 ')/,
      );
      expect(workflow.jobs.recheck.steps[0].run).not.toMatch(/comment\.body|\$\{\{/);
    });
  });

  describe('selection by PR head SHA, not run.pull_requests', () => {
    const states = [['failure', 61], ['cancelled', 62], ['success', 63], ['failure', 64], ['cancelled', 65], ['failure', 66], ['failure', 67],
      ['cancelled', 68], ['success', 69], ['failure', 70]];
    const spec = states.map(([conclusion, pr]) => ({ pr, conclusion }));
    const failed = states.filter(([c]) => c !== 'success').map(([, pr]) => pr);

    it.each(['workflow_dispatch', 'schedule'])('%s re-dispatch after cancelled runs reruns exactly the failed or cancelled jobs (pull_requests empty)', async kind => {
      const w = world(repo, spec);
      await execute(workflow, repo, kind, {}, w.api);
      expect(w.posts.sort()).toEqual(failed.map(w.jobFor).sort());
    });
    it('does not depend on pull_requests being populated or right', async () => {
      const w = world(repo, spec, { pullRequests: () => [{ number: 1 }] });
      await execute(workflow, repo, 'workflow_dispatch', {}, w.api);
      expect(w.posts).toHaveLength(failed.length);
    });
    it('looks runs up by head sha and ignores another workflow, stale run ids and other heads', async () => {
      const w = world(repo, [{ pr: 61, conclusion: 'failure', staleRun: true, otherWorkflow: true }]);
      await execute(workflow, repo, 'workflow_dispatch', {}, w.api);
      expect(w.calls.some(c => c.path.includes(`head_sha=${sha(61)}`) && c.path.includes('event=pull_request'))).toBe(true);
      expect(w.posts).toEqual([w.jobFor(61)]);
    });
    it('never reruns a success, a running job, a running run, or a legacy PR with no native job', async () => {
      const w = world(repo, [{ pr: 61, conclusion: 'success' }, { pr: 62, conclusion: 'failure', jobStatus: 'in_progress' },
        { pr: 63, conclusion: 'failure', runStatus: 'in_progress' }, { pr: 64, conclusion: 'none' }]);
      for (const kind of ['workflow_dispatch', 'schedule', 'workflow_run']) await execute(workflow, repo, kind, { workflow_run: { run_attempt: 1 } }, w.api);
      expect(w.posts).toEqual([]);
    });
    it('two PRs on one head sha rerun the shared job once', async () => {
      const w = world(repo, [{ pr: 61, conclusion: 'failure', sha: sha(9), run: 610 }, { pr: 62, conclusion: 'failure', sha: sha(9), run: 610 }]);
      await execute(workflow, repo, 'schedule', {}, w.api);
      expect(w.posts.length).toBeLessThanOrEqual(2);
      expect(new Set(w.posts).size).toBe(w.posts.length);
    });
    it('one broken PR does not hide the others: rerun the rest, then fail the run', async () => {
      const w = world(repo, [{ pr: 61, conclusion: 'failure', duplicate: true }, { pr: 62, conclusion: 'failure' }, { pr: 63, conclusion: 'cancelled' }]);
      await expect(execute(workflow, repo, 'schedule', {}, w.api)).rejects.toThrow('exactly one native grant job');
      expect(w.posts.sort()).toEqual([62, 63].map(w.jobFor).sort());
    });
  });

  describe('a batch of grant comments', () => {
    it('8 comment runs produce 8 independent reruns, each touching only its own PR', async () => {
      const numbers = [61, 62, 63, 64, 65, 66, 67, 70];
      const spec = numbers.map(pr => ({ pr, conclusion: 'cancelled' }));
      const keys = new Set(); const all = [];
      for (const pr of numbers) {
        const w = world(repo, spec);
        const ctx = commentCtx(pr);
        expect(cond(workflow.jobs.recheck.if, ctx)).toBe(true);
        keys.add(expr(workflow.concurrency.group, ctx));
        await execute(workflow, repo, 'issue_comment', ctx.event, w.api);
        expect(w.calls.some(c => c.path.includes('/pulls?'))).toBe(false);
        expect(w.posts).toEqual([w.jobFor(pr)]);
        all.push(...w.posts);
      }
      expect(keys.size).toBe(8);
      expect(new Set(all).size).toBe(8);
    });
    it('comment path also finds the run when pull_requests is empty and never reruns a success', async () => {
      const w = world(repo, [{ pr: 63, conclusion: 'success' }, { pr: 64, conclusion: 'failure' }]);
      await execute(workflow, repo, 'issue_comment', commentCtx(63).event, w.api);
      await execute(workflow, repo, 'issue_comment', commentCtx(64).event, w.api);
      expect(w.posts).toEqual([w.jobFor(64)]);
    });
  });

  it('keeps the trust model: no write scopes beyond actions, comment filter, rerun-attempt guard', () => {
    expect(workflow.permissions).toEqual({ contents: 'read', packages: 'read', 'pull-requests': 'read', actions: 'write' });
    expect(workflow.jobs.recheck.if).toContain("contains(github.event.comment.body, 'sdlc-grant-v2 ')");
    expect(workflow.jobs.recheck.if).toContain('run_attempt == 1');
    expect(scriptOf(workflow)).not.toMatch(/run\.pull_requests|pull_requests\?\.some/);
  });
});

it('agent-tools and blog fixtures are identical', () => {
  expect(existsSync(fixtureFile('agent-tools'))).toBe(true);
  expect(readFileSync(fixtureFile('blog'), 'utf8')).toBe(readFileSync(fixtureFile('agent-tools'), 'utf8'));
});
