import { describe, it, expect } from 'vitest';
import { evaluateGrant, checkPullRequest, paginated, CONTEXT, ACTIONS_APP_ID } from '../bin/grant-valid.mjs';
import { tighten, payload, snapshotMatches } from '../bin/cp2-apply-rulesets.mjs';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { historicalGrantSource } from './fixtures/unlayer.js';
const sha = 'a'.repeat(40);
const pr = { state: 'open', base: { ref: 'main' }, head: { sha }, user: { login: 'agent-sdlc-tools[bot]', type: 'Bot' } };
const review = { id: 1, user: { login: 'JamesMillerBlog', type: 'User' }, state: 'COMMENTED', body: `sdlc-grant:${sha}`, commit_id: sha, submitted_at: '2026-12-20T00:00:00Z' };
describe('human SHA-bound grant', () => {
  it('fails without grant; simulated merge policy refuses', () => {
    const allowed = evaluateGrant(pr, []).valid;
    expect({ status: allowed ? 200 : 405, message: allowed ? 'merged' : 'Required status check missing or failed' }).toEqual({ status: 405, message: 'Required status check missing or failed' });
  });
  it('accepts exact human review at current SHA', () => expect(evaluateGrant(pr, [review]).valid).toBe(true));
  it.each([
    { user: { login: 'agent-sdlc-tools[bot]', type: 'Bot' } },
    { user: { login: 'JamesMillerBlog', type: 'Bot' } },
    { user: { login: 'jamesmillerblog', type: 'User' } },
    { performed_via_github_app: { id: 123 } },
    { commit_id: 'b'.repeat(40) }, { body: 'grant:approved' },
    { body: `quoted sdlc-grant:${sha}` }, { state: 'DISMISSED' },
    { state: 'CHANGES_REQUESTED' }, { state: 'PENDING' }, { submitted_at: null },
  ])('rejects spoofed, stale, invalid reviews: %j', change => expect(evaluateGrant(pr, [{ ...review, ...change }]).valid).toBe(false));
  it('ignores PR author even if trusted human', () => expect(evaluateGrant({ ...pr, user: review.user }, [review]).valid).toBe(false));
  it('new push invalidates grant', () => expect(evaluateGrant({ ...pr, head: { sha: 'b'.repeat(40) } }, [review]).valid).toBe(false));
  it('latest human decision supersedes earlier grant', () => expect(evaluateGrant(pr, [review, { ...review, id: 2, body: 'revoke' }]).valid).toBe(false));
  it('bot review cannot overwrite human decision', () => expect(evaluateGrant(pr, [review, { ...review, id: 2, user: { login: 'app[bot]', type: 'Bot' }, body: 'revoke' }]).valid).toBe(true));
  it('paginates all reviews', async () => {
    const pages = [];
    expect((await paginated(async path => { pages.push(path); return pages.length === 1 ? Array(100).fill(review) : [review]; }, '/repos/x/y/pulls/1/reviews')).length).toBe(101);
    expect(pages[1]).toContain('page=2');
  });
  it.each([true, false])('publishes check conclusion, grant=%s', async grant => {
    const writes = [];
    const api = async (path, method, body) => {
      if (method) { writes.push({ path, method, body }); return { id: 42 }; }
      if (path.includes('/check-runs?')) return { check_runs: [] };
      if (path.includes('/files?')) return [];
      if (path.includes('/pulls?')) return [pr];
      return path.includes('/reviews?') ? (grant ? [review] : []) : pr;
    };
    const nonEnrolled = { ...pr, user: { login: 'octocat', type: 'User' } };
    const api2 = async (p, m, b) => p.includes('/issues/1/comments') ? [] : (p.endsWith('/pulls/1') ? nonEnrolled : api(p, m, b));
    expect((await checkPullRequest(api2, 'JamesMillerBlog/agent-tools', 1, { credentialLoader: async () => ({ credential: {} }) })).valid).toBe(grant);
    if (grant) {
      expect(writes.at(-1).body).toMatchObject({ name: CONTEXT, head_sha: sha, status: 'completed', conclusion: 'success' });
    } else {
      expect(writes.at(-1).body).toMatchObject({ name: CONTEXT, head_sha: sha, status: 'in_progress' });
      expect('conclusion' in writes.at(-1).body).toBe(false);
    }
  });
  it('API error publishes failure, never success', async () => {
    const writes = [];
    const api = async (path, method, body) => {
      if (method) { writes.push(body); return { id: 42 }; }
      if (path.includes('/pulls?')) return [pr];
      if (path.includes('/reviews?')) throw new Error('offline');
      return pr;
    };
    await expect(checkPullRequest(api, 'JamesMillerBlog/blog', 1)).rejects.toThrow('offline');
    expect(writes.at(-1).conclusion).toBe('failure');
  });
  it('head race cannot receive success', async () => {
    let reads = 0; const writes = [];
    const api = async (path, method, body) => {
      if (method) { writes.push(body); return { id: 42 }; }
      if (path.includes('/pulls?')) return [pr];
      if (path.includes('/files?')) return [];
      if (path.includes('/reviews?')) return [review];
      return ++reads === 1 ? pr : { ...pr, head: { sha: 'b'.repeat(40) } };
    };
    expect((await checkPullRequest(api, 'JamesMillerBlog/blog', 1)).valid).toBe(false);
    expect(writes.at(-1).conclusion).toBe('failure');
  });
});
describe('only tighten existing rulesets', () => {
  it.each(['agent-tools', 'blog'])('%s preserves everything and appends Actions-pinned check', repo => {
    const before = JSON.parse(readFileSync(new URL(`../patches/cp2/${repo}.ruleset.before.json`, import.meta.url)));
    const after = tighten(before);
    const rule = after.rules.find(item => item.type === 'required_status_checks');
    expect(rule.parameters.required_status_checks.pop()).toEqual({ context: CONTEXT, integration_id: ACTIONS_APP_ID });
    expect(after).toEqual(payload(before));
    expect(tighten(tighten(before))).toEqual(tighten(before));
  });
  it('refuses Integration bypass', () => expect(() => tighten({ target: 'branch', enforcement: 'active', conditions: { ref_name: { include: ['refs/heads/main'], exclude: [] } }, bypass_actors: [{ actor_type: 'Integration' }] })).toThrow('bypass'));
});

describe('admin bypass visibility and patch contract', () => {
  const before = JSON.parse(readFileSync(new URL('../patches/cp2/agent-tools.ruleset.before.json', import.meta.url)));
  it('preserves admin-visible human bypasses omitted from app snapshot', () => {
    const live = { ...before, bypass_actors: [{ actor_id: 5, actor_type: 'RepositoryRole', bypass_mode: 'always' }] };
    expect(snapshotMatches(live, before)).toBe(true);
    expect(tighten(live).bypass_actors).toEqual(live.bypass_actors);
    expect(snapshotMatches({ ...live, enforcement: 'disabled' }, before)).toBe(false);
  });
  it('workflow uses trusted default branch; never PR review event or head code', () => {
    const patch = readFileSync(new URL('../patches/cp2/agent-tools.workflow.patch', import.meta.url), 'utf8');
    expect(patch).toContain('pull_request_target:');
    expect(patch).toContain("cron: '*/5 * * * *'");
    expect(patch).toContain('github.event.repository.default_branch');
    expect(patch).toContain('persist-credentials: false');
    expect(patch).not.toContain('pull_request_review:');
    expect(patch).not.toContain('pull_request.head.sha');
    expect(patch).not.toContain('npm ');
  });
  it.skipIf(readFileSync(new URL('../bin/grant-valid.mjs', import.meta.url), 'utf8').includes('Waiting for grant'))('blog install patch plus cp2b fix reproduces the verifier byte-for-byte', () => {
    const dir = mkdtempSync(join(tmpdir(), 'blog-verifier-'));
    try {
      // The s3d extract and mergefix completed-only patches may or may not have landed yet: layer what is missing.
      for (const name of ['blog.install.patch', '../cp2b/blog.grant-valid.patch']) {
        execFileSync('git', ['apply', '--include=bin/*', new URL(`../patches/cp2/${name}`, import.meta.url).pathname], { cwd: dir });
      }
      // This reconstructs historical patches, not later live idempotency changes.
      let live = historicalGrantSource(readFileSync(new URL('../bin/grant-valid.mjs', import.meta.url), 'utf8'));
      // Once S3.2 has landed the live file also carries passkey grants: layer the blog S3.2 patch on top.
      if (live.includes('evaluatePasskeyGrant')) {
        execFileSync('git', ['apply', '--include=bin/grant-valid.mjs', new URL('../patches/s3/blog.grant-valid.patch', import.meta.url).pathname], { cwd: dir });
        live = live.replace("'../src/lib/grant.js'", "'./lib/grant.mjs'");
      }
      if (live.includes('extractGrantLines')) {
        execFileSync('git', ['apply', '--include=bin/*', new URL('../patches/s3d/blog.grant-valid-extract.patch', import.meta.url).pathname], { cwd: dir });
        live = live.replace("'../src/lib/grant-comment.js'", "'./lib/grant-comment.mjs'");
      }
      if (live.includes('newestRun')) {
        execFileSync('git', ['apply', '--include=bin/grant-valid.mjs', new URL('../patches/mergefix/blog.grant-valid-completed-only.patch', import.meta.url).pathname], { cwd: dir });
      }
      expect(readFileSync(join(dir, 'bin/grant-valid.mjs'), 'utf8')).toBe(live);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('admin-only grant protected-path patch', () => {
  it('targets the locked gate config and adds all three grant paths without removing existing locks', () => {
    const patch = readFileSync(new URL('../patches/cp2/grant-valid.protected-paths.patch', import.meta.url), 'utf8');
    expect(patch).toContain('--- a/.sdlc/protected-paths\n+++ b/.sdlc/protected-paths');
    const additions = patch.split('\n').filter(line => line.startsWith('+') && !line.startsWith('+++')).map(line => line.slice(1));
    expect(additions).toEqual(['bin/grant-valid.mjs', 'patches/cp2/**', 'patches/cp2b/**', '.github/workflows/grant-valid.yml']);
    expect(patch.split('\n').filter(line => line.startsWith('-') && !line.startsWith('---'))).toEqual([]);
  });
});
