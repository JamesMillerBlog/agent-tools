import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { parseDocument } from 'yaml';
import { PERMISSIONS } from '../src/commands/token.js';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const PATCH_PATH = join(REPO_ROOT, 'patches/grant-waiting/agent-tools.patch');
const WF_PATCH_PATH = join(REPO_ROOT, 'patches/grant-waiting/agent-tools-workflows.patch');
const REPO = 'JamesMillerBlog/agent-tools';
const SHA = 'a'.repeat(40);
const EXPECTED_PERMISSIONS = Object.freeze({
  contents: 'write',
  pull_requests: 'write',
  metadata: 'read',
  checks: 'read',
  statuses: 'read',
  actions: 'read',
});

const cleanups = [];
afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

function getPatchedDir() {
  const live = readFileSync(join(REPO_ROOT, 'bin/grant-valid.mjs'), 'utf8');
  const alreadyLanded = live.includes('Waiting for grant') && live.includes('findLegacyInProgressRuns');
  if (alreadyLanded) return REPO_ROOT;
  const dir = mkdtempSync(join(tmpdir(), 'gw-forgery-'));
  cleanups.push(dir);
  for (const d of ['bin', 'src', 'rules', '.github']) {
    if (existsSync(join(REPO_ROOT, d))) cpSync(join(REPO_ROOT, d), join(dir, d), { recursive: true });
  }
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ type: 'module' }));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  if (process.env.GW_UNPATCHED !== '1') {
    execFileSync('git', ['apply', PATCH_PATH], { cwd: dir });
    execFileSync('git', ['apply', WF_PATCH_PATH], { cwd: dir });
  }
  return dir;
}

function assertWorkerPermissions(perms) {
  const keys = Object.keys(perms).sort();
  const expectedKeys = Object.keys(EXPECTED_PERMISSIONS).sort();
  if (keys.join(',') !== expectedKeys.join(',')) {
    throw new Error(`Permission key mismatch: ${keys.join(',')}`);
  }
  for (const k of expectedKeys) {
    if (perms[k] !== EXPECTED_PERMISSIONS[k]) {
      throw new Error(`Permission ${k} mismatch: ${perms[k]}`);
    }
  }
  if ('workflows' in perms || perms.checks === 'write') {
    throw new Error('Forbidden permission present');
  }
}

describe('REQ-GVF-1: single producer, workflow permissions, competing runs, and app permission invariant', () => {
  it('only grant-valid.yml requests checks: write or emits sdlc / grant-valid, and never uses pull_request_target', () => {
    const dir = getPatchedDir();
    const wfDir = join(dir, '.github/workflows');
    const files = readdirSync(wfDir).filter(f => /\.(ya?ml)$/.test(f));
    expect(files.length).toBeGreaterThan(0);

    // JAM-394 dual-mode: once the native grant job has landed (self-gate.yml defines
    // jobs['grant-valid']), zero workflows may request checks: write, grant-valid.yml becomes
    // the rerun-only workflow (actions: write, no checks: write), and ONLY self-gate.yml's
    // grant-valid job may emit sdlc / grant-valid.
    const nativeLanded = Boolean(
      parseDocument(readFileSync(join(wfDir, 'self-gate.yml'), 'utf8'), { uniqueKeys: true }).toJS()?.jobs?.['grant-valid'],
    );
    // Scalar `permissions: write-all` grants checks: write, so normalize it wherever the
    // no-checks-write invariant reads a permissions block (the legacy topChecks assertion
    // below stays raw and therefore still refuses write-all).
    const checksOf = perms => (perms === 'write-all' ? 'write' : perms?.checks);
    const producers = [];

    for (const file of files) {
      const raw = readFileSync(join(wfDir, file), 'utf8');
      const doc = parseDocument(raw, { uniqueKeys: true }).toJS();
      const topChecks = doc?.permissions?.checks;
      const jobChecks = Object.values(doc?.jobs ?? {}).map(j => checksOf(j?.permissions));
      const allChecks = [checksOf(doc?.permissions), ...jobChecks];
      if (nativeLanded) {
        expect(allChecks, `${file} must not request checks: write`).not.toContain('write');
        if (file === 'grant-valid.yml') {
          expect(doc?.permissions?.actions, `${file} must be the rerun-only workflow`).toBe('write');
          expect(checksOf(doc?.permissions), `${file} must not request checks: write`).toBeUndefined();
        }
        for (const [id, job] of Object.entries(doc?.jobs ?? {})) {
          if (job?.name === 'sdlc / grant-valid') producers.push(`${file}:${id}`);
        }
      } else if (file === 'grant-valid.yml') {
        expect(topChecks).toBe('write');
        expect(doc?.permissions?.actions).toBeUndefined();
        expect(Object.hasOwn(doc?.on ?? {}, 'pull_request_target')).toBe(false);
      } else {
        expect(allChecks, `${file} must not request checks: write`).not.toContain('write');
        for (const [id, job] of Object.entries(doc?.jobs ?? {})) {
          expect(job?.name, `${file} job ${id} must not emit sdlc / grant-valid`).not.toBe('sdlc / grant-valid');
        }
      }
    }
    if (nativeLanded) expect(producers).toEqual(['self-gate.yml:grant-valid']);
  });

  it('grant-valid fails closed on a competing run with unexpected external_id', async () => {
    const dir = getPatchedDir();
    const mod = await import(pathToFileURL(join(dir, 'bin/grant-valid.mjs')).href);
    const pr = {
      number: 7,
      state: 'open',
      base: { ref: 'main', repo: { full_name: REPO } },
      head: { sha: SHA, ref: 'feature/test', repo: { full_name: REPO } },
      user: { login: 'octocat', type: 'User' },
    };
    const writes = [];
    const api = async (p, method = 'GET', body) => {
      if (method === 'POST') { writes.push(body); return { id: 999, ...body }; }
      if (p.includes('/check-runs?check_name=sdlc')) {
        return {
          check_runs: [{
            id: 55,
            name: 'sdlc / grant-valid',
            head_sha: SHA,
            status: 'completed',
            conclusion: 'success',
            app: { id: 15368 },
            external_id: 'spoofed-external-id',
            output: { title: 'Spoofed', summary: 'spoofed' },
          }],
        };
      }
      if (p.includes('/pulls/7/files')) return [];
      if (p.includes('/issues/7/comments')) return [];
      if (p.includes('/pulls?state=open')) return [pr];
      if (p.endsWith('/pulls/7')) return pr;
      return [];
    };
    const res = await mod.checkPullRequest(api, REPO, 7, {
      mode: 'passkey',
      credentialLoader: async () => ({ credential: {} }),
    });
    expect(res.valid).toBe(false);
    expect(res.state).toBe('invalid');
    expect(res.code).toBe('competing_run');
  });

  it('merge-pr refuses to merge when >1 app 15368 sdlc / grant-valid run exists with conflicting state or unexpected external_id', async () => {
    const dir = getPatchedDir();
    const mod = await import(pathToFileURL(join(dir, 'bin/merge-pr.mjs')).href);
    const calls = [];
    const stderr = [];
    const prObj = {
      state: 'OPEN',
      isDraft: false,
      body: '## Summary\nValid summary text here.\n\n## Verification\nRan npm test exit 0.\n\n## Risks\nNone: test only change.',
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN',
      headRefOid: SHA,
      baseRefName: 'main',
      baseRefOid: 'b'.repeat(40),
      reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
      commits: { nodes: [{ commit: { oid: SHA, statusCheckRollup: { contexts: { nodes: [] } } } }] },
    };
    const gh = async args => {
      calls.push(args);
      const joined = args.join(' ');
      if (args[1] === 'graphql') return { code: 0, stdout: JSON.stringify({ data: { repository: { pullRequest: prObj } } }), stderr: '' };
      if (joined.includes('/check-runs?')) {
        return {
          code: 0,
          stdout: JSON.stringify({
            check_runs: [
              { id: 1, name: 'sdlc / grant-valid', status: 'completed', conclusion: 'failure', app: { id: 15368 }, external_id: `grant-valid:7:${SHA}` },
              { id: 2, name: 'sdlc / grant-valid', status: 'completed', conclusion: 'success', app: { id: 15368 }, external_id: 'spoofed:7' },
            ],
          }),
          stderr: '',
        };
      }
      if (joined.includes('/compare/')) return { code: 0, stdout: JSON.stringify({ status: 'ahead', behind_by: 0 }), stderr: '' };
      return { code: 0, stdout: '[]', stderr: '' };
    };
    const code = await mod.main([REPO, '7'], { gh, sleep: async () => {}, out: () => {}, err: s => stderr.push(s) });
    expect(code).toBe(1);
    expect(calls.some(a => a[0] === 'pr' && a[1] === 'merge')).toBe(false);
    expect(stderr.join('\n')).toMatch(/competing|external_id|multiple/i);
  });

  it('agent-sdlc-tools permission invariant holds and negative fixtures fail', () => {
    expect(() => assertWorkerPermissions(PERMISSIONS)).not.toThrow();
    expect(() => assertWorkerPermissions({ ...PERMISSIONS, workflows: 'write' })).toThrow();
    expect(() => assertWorkerPermissions({ ...PERMISSIONS, checks: 'write' })).toThrow();
    const doc = readFileSync(join(REPO_ROOT, 'docs/worker-token.md'), 'utf8');
    expect(doc).toContain('No `workflows` or `administration`');
    expect(doc).toContain('"checks": "read"');
  });

  it('treats missing/empty external_id as a competing run in grant-valid and merge-pr (Finding #4)', async () => {
    const dir = getPatchedDir();
    const gv = await import(pathToFileURL(join(dir, 'bin/grant-valid.mjs')).href);
    const mp = await import(pathToFileURL(join(dir, 'bin/merge-pr.mjs')).href);
    const pr = {
      number: 7,
      state: 'open',
      base: { ref: 'main', repo: { full_name: REPO } },
      head: { sha: SHA, ref: 'feature/test', repo: { full_name: REPO } },
      user: { login: 'octocat', type: 'User' },
    };
    const gvApi = async (p, method = 'GET', body) => {
      if (method === 'POST' || method === 'PATCH') return { id: 999, ...body };
      if (p.includes('/check-runs?check_name=sdlc')) {
        return {
          check_runs: [{
            id: 60,
            name: 'sdlc / grant-valid',
            head_sha: SHA,
            status: 'completed',
            conclusion: 'success',
            app: { id: 15368 },
            external_id: null,
          }],
        };
      }
      if (p.includes('/pulls/7/files')) return [];
      if (p.includes('/issues/7/comments')) return [];
      if (p.includes('/pulls?state=open')) return [pr];
      if (p.endsWith('/pulls/7')) return pr;
      return [];
    };
    const res = await gv.checkPullRequest(gvApi, REPO, 7, { mode: 'passkey', credentialLoader: async () => ({ credential: {} }) });
    expect(res.valid).toBe(false);
    expect(res.code).toBe('competing_run');

    expect(mp.hasCompetingGrantRuns([{ id: 60, name: 'sdlc / grant-valid', status: 'completed', conclusion: 'success', app: { id: 15368 }, external_id: '' }], 7, SHA)).toBeTruthy();
  });

  it('paginates grant-valid check runs past 100 entries to catch competing runs on page 2 (Finding #4)', async () => {
    const dir = getPatchedDir();
    const gv = await import(pathToFileURL(join(dir, 'bin/grant-valid.mjs')).href);
    const pr = {
      number: 7,
      state: 'open',
      base: { ref: 'main', repo: { full_name: REPO } },
      head: { sha: SHA, ref: 'feature/test', repo: { full_name: REPO } },
      user: { login: 'octocat', type: 'User' },
    };
    const page1 = Array.from({ length: 100 }, (_, i) => ({
      id: i + 1,
      name: 'sdlc / grant-valid',
      head_sha: SHA,
      status: 'completed',
      conclusion: 'failure',
      app: { id: 15368 },
      external_id: `grant-valid:7:${SHA}`,
    }));
    const page2 = [{
      id: 101,
      name: 'sdlc / grant-valid',
      head_sha: SHA,
      status: 'completed',
      conclusion: 'success',
      app: { id: 15368 },
      external_id: 'spoofed-on-page-2',
    }];
    const api = async (p, method = 'GET', body) => {
      if (method === 'POST' || method === 'PATCH') return { id: 999, ...body };
      if (p.includes('/check-runs?check_name=sdlc')) {
        return { check_runs: p.includes('page=2') ? page2 : page1 };
      }
      if (p.includes('/pulls/7/files')) return [];
      if (p.includes('/issues/7/comments')) return [];
      if (p.includes('/pulls?state=open')) return [pr];
      if (p.endsWith('/pulls/7')) return pr;
      return [];
    };
    const res = await gv.checkPullRequest(api, REPO, 7, { mode: 'passkey', credentialLoader: async () => ({ credential: {} }) });
    expect(res.valid).toBe(false);
    expect(res.code).toBe('competing_run');
  });
});
