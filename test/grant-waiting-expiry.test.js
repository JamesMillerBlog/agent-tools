import { execFileSync } from 'node:child_process';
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
const SHA = 'a'.repeat(40);
const NOW = Date.parse('2026-12-22T12:00:00.000Z');
const EXPIRED = '2026-12-22T11:00:00.000Z';
const FRESH = '2026-12-22T18:00:00.000Z';

const cleanups = [];
afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

function loadPatched(rel) {
  const live = readFileSync(join(REPO_ROOT, 'bin/grant-valid.mjs'), 'utf8');
  const alreadyLanded = live.includes('Waiting for grant') && live.includes('findLegacyInProgressRuns');
  if (alreadyLanded) {
    return import(pathToFileURL(join(REPO_ROOT, rel)).href);
  }
  const dir = mkdtempSync(join(tmpdir(), 'gw-expiry-'));
  cleanups.push(dir);
  for (const d of ['bin', 'src', 'rules']) {
    if (existsSync(join(REPO_ROOT, d))) cpSync(join(REPO_ROOT, d), join(dir, d), { recursive: true });
  }
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ type: 'module' }));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  if (process.env.GW_UNPATCHED !== '1') {
    execFileSync('git', ['apply', PATCH_PATH], { cwd: dir });
  }
  return import(pathToFileURL(join(dir, rel)).href);
}

function comment(auth, id, exp) {
  return {
    id,
    created_at: '2026-12-22T10:00:00.000Z',
    user: { login: 'sdlc-grant-relay[bot]', type: 'Bot' },
    performed_via_github_app: { id: 6317207 },
    body: `<!-- ${encodeGrant(auth.assert({ entries: [{ repo: REPO, pr: 7, sha: SHA }], exp }))} -->`,
  };
}

function grantApi(comments, existing = []) {
  const writes = [];
  const runs = existing.map(r => structuredClone(r));
  let nextId = 800;
  const pr = {
    number: 7,
    state: 'open',
    base: { ref: 'main', repo: { full_name: REPO } },
    head: { sha: SHA, ref: 'feature/test', repo: { full_name: REPO } },
    user: { login: 'octocat', type: 'User' },
  };
  const api = async (p, method = 'GET', body) => {
    if (method === 'POST' && p.endsWith('/check-runs')) {
      const created = { id: ++nextId, app: { id: 15368 }, ...structuredClone(body) };
      writes.push({ method, body: structuredClone(body) });
      runs.push(created);
      return created;
    }
    if (method === 'PATCH') {
      writes.push({ method, path: p, body: structuredClone(body) });
      return { id: Number(p.split('/').pop()), ...body };
    }
    if (p.includes('/check-runs?check_name=sdlc')) return { check_runs: runs };
    if (p.includes('/check-runs?')) return { check_runs: [] };
    if (p.includes('/issues/7/comments')) return comments;
    if (p.includes('/pulls/7/files')) return [];
    if (p.includes('/pulls?state=open')) return [pr];
    if (p.endsWith('/pulls/7')) return pr;
    return [];
  };
  return { api, writes };
}

describe('REQ-GVE-1: expiry lifecycle and merge-time guard', () => {
  it('POSTs completed/failure code expired when an existing completed/success grant expires', async () => {
    const mod = await loadPatched('bin/grant-valid.mjs');
    const auth = makeAuthenticator();
    const existing = [{
      id: 100,
      name: 'sdlc / grant-valid',
      head_sha: SHA,
      status: 'completed',
      conclusion: 'success',
      app: { id: 15368 },
      external_id: `grant-valid:7:${SHA}`,
      output: { title: 'Human grant valid', summary: 'valid' },
    }];
    const f = grantApi([comment(auth, 1, EXPIRED)], existing);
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
  });

  it('POSTs a new completed/success run when a fresh valid grant is posted after expired failure', async () => {
    const mod = await loadPatched('bin/grant-valid.mjs');
    const auth = makeAuthenticator();
    const existing = [{
      id: 101,
      name: 'sdlc / grant-valid',
      head_sha: SHA,
      status: 'completed',
      conclusion: 'failure',
      app: { id: 15368 },
      external_id: `grant-valid:7:${SHA}`,
      output: { title: 'Grant expired', summary: 'code=expired' },
    }];
    const f = grantApi([comment(auth, 1, EXPIRED), comment(auth, 2, FRESH)], existing);
    const res = await mod.checkPullRequest(f.api, REPO, 7, {
      mode: 'passkey',
      now: () => NOW,
      credentialLoader: async () => ({ credential: auth.credential }),
    });
    expect(res.valid).toBe(true);
    expect(res.state).toBe('valid');
    expect(f.writes).toHaveLength(1);
    expect(f.writes[0].method).toBe('POST');
    expect(f.writes[0].body.status).toBe('completed');
    expect(f.writes[0].body.conclusion).toBe('success');
  });

  it('bin/merge-pr.mjs refuses to merge an expired grant even when mergeStateStatus is CLEAN', async () => {
    const mod = await loadPatched('bin/merge-pr.mjs');
    const auth = makeAuthenticator();
    const calls = [];
    const stderr = [];
    const prObj = {
      state: 'OPEN',
      isDraft: false,
      body: '## Summary\nValid summary text here.\n\n## Verification\nRan npm test exit 0.\n\n## Risks\nNone: test only change.',
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN',
      headRefOid: SHA,
      headRefName: 'feature/test',
      baseRefName: 'main',
      baseRefOid: 'b'.repeat(40),
      author: { login: 'octocat', __typename: 'User' },
      reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
      commits: {
        nodes: [{
          commit: {
            oid: SHA,
            statusCheckRollup: {
              contexts: {
                nodes: [{
                  __typename: 'CheckRun',
                  name: 'sdlc / grant-valid',
                  status: 'COMPLETED',
                  conclusion: 'SUCCESS',
                  startedAt: '2026-12-22T11:00:00Z',
                  completedAt: '2026-12-22T11:01:00Z',
                  isRequired: true,
                  checkSuite: { app: { databaseId: 15368 } },
                }],
              },
            },
          },
        }],
      },
    };
    const gh = async args => {
      calls.push(args);
      const joined = args.join(' ');
      if (args[1] === 'graphql') return { code: 0, stdout: JSON.stringify({ data: { repository: { pullRequest: prObj } } }), stderr: '' };
      if (joined.includes('contents/rules/grant-credential.json')) return { code: 0, stdout: JSON.stringify(auth.credential), stderr: '' };
      if (joined.includes('/issues/7/comments')) return { code: 0, stdout: JSON.stringify([comment(auth, 1, EXPIRED)]), stderr: '' };
      if (joined.includes('/pulls/7/files')) return { code: 0, stdout: '[]', stderr: '' };
      if (joined.includes('/check-runs?')) return { code: 0, stdout: JSON.stringify({ check_runs: [{ id: 100, name: 'sdlc / grant-valid', status: 'completed', conclusion: 'success', completed_at: '2026-12-22T11:01:00Z', app: { id: 15368 }, external_id: `grant-valid:7:${SHA}` }] }), stderr: '' };
      if (joined.includes('rules/branches/main')) return { code: 0, stdout: '[]', stderr: '' };
      if (joined.includes('rule-suites')) return { code: 0, stdout: '[]', stderr: '' };
      if (joined.includes('commits?sha=main')) return { code: 0, stdout: '[]', stderr: '' };
      if (joined.includes('/compare/')) return { code: 0, stdout: JSON.stringify({ status: 'ahead', behind_by: 0 }), stderr: '' };
      if (args[0] === 'pr' && args[1] === 'merge') return { code: 0, stdout: '', stderr: '' };
      return { code: 0, stdout: '[]', stderr: '' };
    };
    const code = await mod.main([REPO, '7'], {
      gh,
      now: () => NOW,
      sleep: async () => {},
      out: () => {},
      err: s => stderr.push(s),
    });
    expect(code).toBe(1);
    expect(calls.some(a => a[0] === 'pr' && a[1] === 'merge')).toBe(false);
    expect(stderr.join('\n')).toMatch(/expired|grant/i);
  });
});
