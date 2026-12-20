import { describe, it, expect } from 'vitest';
import { mkdtempSync, statSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { makeFixture, signGrant, verify } from '../bin/s3-verify-run.mjs';
import { verify as verifyGrant } from '../src/lib/grant.js';
import { CONTEXT, ACTIONS_APP_ID } from '../bin/grant-valid.mjs';

const REPO = 'JamesMillerBlog/agent-tools';
const fixture = makeFixture();

describe('s3-verify-run', () => {
  it('signGrant produces a grant the real verifier accepts, and the key never leaves the fixture file', () => {
    const sha = 'a'.repeat(40);
    const now = Date.now();
    const line = signGrant(fixture, [{ repo: REPO, pr: 7, sha }], new Date(now + 3600_000).toISOString());
    expect(verifyGrant(line, fixture.credential, { repo: REPO, pr: 7, head: sha, now }).valid).toBe(true);
    expect(verifyGrant(line, fixture.credential, { repo: REPO, pr: 7, head: 'b'.repeat(40), now }).valid).toBe(false);
  });

  it('--init writes a 0600 fixture file and prints only the public credential', () => {
    const file = join(mkdtempSync(join(tmpdir(), 's3v-')), 'fixture.json');
    const out = execFileSync('node', ['bin/s3-verify-run.mjs', '--init', file], { cwd: new URL('..', import.meta.url).pathname }).toString();
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(out).not.toMatch(/PRIVATE KEY|privateKeyPem|"d"/);
    expect(JSON.parse(out).credentialId).toBe(JSON.parse(readFileSync(file, 'utf8')).credential.credentialId);
  });

  // Fake GitHub: models a trusted check that follows the real rules (grant comment at the current head).
  function world({ credential = fixture.credential, honourGrants = true } = {}) {
    const state = { head: 'c'.repeat(40), comments: [], n: 0, closed: false, branchDeleted: false };
    const checks = {};
    const evaluate = sha => { checks[sha] = [{ id: ++state.n, name: CONTEXT, app: { id: ACTIONS_APP_ID }, status: 'completed',
      conclusion: honourGrants && state.comments.some(c => c.sha === sha) ? 'success' : 'failure' }]; };
    const api = async (path, method, body) => {
      if (path === `/repos/${REPO}`) return { default_branch: 'main' };
      if (path.includes('/contents/rules/grant-credential.json')) return { content: Buffer.from(JSON.stringify(credential)).toString('base64') };
      if (path.endsWith('/git/ref/heads/main')) return { object: { sha: 'd'.repeat(40) } };
      if (method === 'POST' && path.endsWith('/git/refs')) return {};
      if (path.includes('/contents/docs/')) {
        if (!method) return state.put ? { sha: 'f1' } : Promise.reject(new Error('404'));
        state.put = (state.put ?? 0) + 1;
        if (state.put > 1) { state.head = String(state.put).repeat(40).slice(0, 40); evaluate(state.head); }
        return {};
      }
      if (method === 'POST' && path.endsWith('/pulls')) { evaluate(state.head); return { number: 9, head: { sha: state.head } }; }
      if (method === 'POST' && path.endsWith('/issues/9/comments')) { state.comments.push({ sha: state.head, body }); evaluate(state.head); return {}; }
      if (path.endsWith('/pulls/9') && !method) return { head: { sha: state.head } };
      if (method === 'PATCH') { state.closed = true; return {}; }
      if (method === 'DELETE') { state.branchDeleted = true; return {}; }
      if (path.includes('/check-runs')) return { check_runs: checks[/commits\/(\w+)\//.exec(path)[1]] ?? [] };
      throw new Error(`unexpected ${method ?? 'GET'} ${path}`);
    };
    return { api, state };
  }
  const fast = { sleep: async () => {}, pollMs: 1, timeoutMs: 1000, now: (() => { let t = 0; return () => (t += 1); })() };

  it('green path: red without grant, green with fixture grant, red after a new push; cleans up', async () => {
    const w = world();
    const result = await verify(w.api, REPO, fixture, fast);
    expect(result.ok).toBe(true);
    expect(result.steps.map(s => s.step)).toEqual(['no grant is red', 'fixture grant is green', 'new push is red']);
    expect(w.state.closed && w.state.branchDeleted).toBe(true);
  });

  it('refuses without touching anything when the default branch holds a different (real) credential', async () => {
    const w = world({ credential: makeFixture().credential });
    const result = await verify(w.api, REPO, fixture, fast);
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/not the throwaway fixture/);
    expect(w.state.closed).toBe(false);
  });

  it('fails when the check never turns green after the grant', async () => {
    const w = world({ honourGrants: false });
    const result = await verify(w.api, REPO, fixture, { ...fast, timeoutMs: 20 });
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/grant posted: expected success/);
    expect(w.state.closed).toBe(true);
  });
});
