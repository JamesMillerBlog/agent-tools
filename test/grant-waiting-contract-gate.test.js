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
const OLD_SHA = 'c'.repeat(40);
const NOW = Date.parse('2026-12-22T12:00:00.000Z');
const EXP = '2026-12-22T18:00:00.000Z';

const cleanups = [];
afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

function getPatchedDir() {
  const live = readFileSync(join(REPO_ROOT, 'bin/grant-valid.mjs'), 'utf8');
  const alreadyLanded = live.includes('Waiting for grant') && live.includes('findLegacyInProgressRuns');
  if (alreadyLanded) return REPO_ROOT;
  const dir = mkdtempSync(join(tmpdir(), 'gw-cg-'));
  cleanups.push(dir);
  for (const d of ['bin', 'src', 'rules']) {
    if (existsSync(join(REPO_ROOT, d))) cpSync(join(REPO_ROOT, d), join(dir, d), { recursive: true });
  }
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ type: 'module' }));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  if (process.env.GW_UNPATCHED !== '1') {
    execFileSync('git', ['apply', PATCH_PATH], { cwd: dir });
  }
  return dir;
}

function v2Comment(auth) {
  return { id: 1, body: `<!-- ${encodeGrant(auth.assert({ entries: [{ repo: REPO, pr: 7, sha: SHA }], exp: EXP }))} -->` };
}

function enrolledPr() {
  return {
    number: 7,
    state: 'open',
    base: { ref: 'main', repo: { full_name: REPO } },
    head: { sha: SHA, ref: 'sdlc/JAM-373/test', repo: { full_name: REPO } },
    user: { login: 'agent-sdlc-tools[bot]', type: 'Bot' },
  };
}

function makeGrantApi(auth, contractRunsBySha) {
  const pr = enrolledPr();
  const writes = [];
  const api = async (p, method = 'GET', body) => {
    if (method === 'POST' || method === 'PATCH') { writes.push({ method, body }); return { id: 300, ...body }; }
    if (p.includes('check_name=contract-gate-enrolled')) {
      const m = /\/commits\/([a-f0-9]{40})\/check-runs/.exec(p);
      return { check_runs: (m && contractRunsBySha[m[1]]) || [] };
    }
    if (p.includes('/check-runs?')) return { check_runs: [] };
    if (p.includes('/issues/7/comments')) return [v2Comment(auth)];
    if (p.includes('/pulls/7/files')) return [];
    if (p.includes('/pulls?state=open')) return [pr];
    if (p.endsWith('/pulls/7')) return pr;
    return [];
  };
  return { api, writes };
}

describe('REQ-GVC-1: enrolled PRs require newest contract-gate-enrolled run = success on current head', () => {
  it.each([
    ['missing run', {}],
    ['failed run', { [SHA]: [{ id: 1, name: 'contract-gate-enrolled', status: 'completed', conclusion: 'failure', app: { id: 15368 } }] }],
    ['skipped job', { [SHA]: [{ id: 1, name: 'contract-gate-enrolled', status: 'completed', conclusion: 'skipped', app: { id: 15368 } }] }],
    ['success on older head only', { [OLD_SHA]: [{ id: 1, name: 'contract-gate-enrolled', status: 'completed', conclusion: 'success', app: { id: 15368 } }] }],
    ['older success superseded by newer failure', {
      [SHA]: [
        { id: 1, name: 'contract-gate-enrolled', status: 'completed', conclusion: 'success', app: { id: 15368 } },
        { id: 2, name: 'contract-gate-enrolled', status: 'completed', conclusion: 'failure', app: { id: 15368 } },
      ],
    }],
    ['spoofed success from non-Actions app (Finding #3)', {
      [SHA]: [
        { id: 1, name: 'contract-gate-enrolled', status: 'completed', conclusion: 'failure', app: { id: 15368 } },
        { id: 2, name: 'contract-gate-enrolled', status: 'completed', conclusion: 'success', app: { id: 99999 } },
      ],
    }],
  ])('grant-valid fails closed for %s', async (_label, runsBySha) => {
    const dir = getPatchedDir();
    const mod = await import(pathToFileURL(join(dir, 'bin/grant-valid.mjs')).href);
    const auth = makeAuthenticator();
    const f = makeGrantApi(auth, runsBySha);
    const res = await mod.checkPullRequest(f.api, REPO, 7, {
      mode: 'passkey',
      now: () => NOW,
      credentialLoader: async () => ({ credential: auth.credential }),
    });
    expect(res.valid).toBe(false);
    expect(res.code).toBe('contract_gate_failed');
  });

  it('grant-valid passes when newest contract-gate-enrolled run on current head is success', async () => {
    const dir = getPatchedDir();
    const mod = await import(pathToFileURL(join(dir, 'bin/grant-valid.mjs')).href);
    const auth = makeAuthenticator();
    const f = makeGrantApi(auth, {
      [SHA]: [{ id: 2, name: 'contract-gate-enrolled', status: 'completed', conclusion: 'success', app: { id: 15368 } }],
    });
    const res = await mod.checkPullRequest(f.api, REPO, 7, {
      mode: 'passkey',
      now: () => NOW,
      credentialLoader: async () => ({ credential: auth.credential }),
    });
    expect(res.valid).toBe(true);
    expect(res.state).toBe('valid');
  });

  it('merge-pr refuses CLEAN enrolled PR unless newest contract-gate-enrolled run for current head is success', async () => {
    const dir = getPatchedDir();
    const mod = await import(pathToFileURL(join(dir, 'bin/merge-pr.mjs')).href);
    const auth = makeAuthenticator();
    const prObj = {
      state: 'OPEN',
      isDraft: false,
      body: '## Summary\nValid summary text here.\n\n## Verification\nRan npm test exit 0.\n\n## Risks\nNone: test only change.',
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN',
      headRefOid: SHA,
      headRefName: 'sdlc/JAM-373/test',
      baseRefName: 'main',
      baseRefOid: 'b'.repeat(40),
      author: { login: 'agent-sdlc-tools[bot]', __typename: 'Bot' },
      headRepository: { nameWithOwner: REPO },
      baseRepository: { nameWithOwner: REPO },
      reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
      commits: { nodes: [{ commit: { oid: SHA, statusCheckRollup: { contexts: { nodes: [] } } } }] },
    };
    const makeGh = contractRuns => {
      const calls = [];
      const gh = async args => {
        calls.push(args);
        const joined = args.join(' ');
        if (args[1] === 'graphql') return { code: 0, stdout: JSON.stringify({ data: { repository: { pullRequest: prObj } } }), stderr: '' };
        if (joined.includes('contents/rules/grant-credential.json')) return { code: 0, stdout: JSON.stringify(auth.credential), stderr: '' };
        if (joined.includes('/issues/7/comments')) return { code: 0, stdout: JSON.stringify([v2Comment(auth)]), stderr: '' };
        if (joined.includes('/pulls/7/files')) return { code: 0, stdout: '[]', stderr: '' };
        if (joined.includes('check_name=contract-gate-enrolled')) return { code: 0, stdout: JSON.stringify({ check_runs: contractRuns }), stderr: '' };
        if (joined.includes('/check-runs?')) return { code: 0, stdout: JSON.stringify({ check_runs: [{ id: 1, name: 'sdlc / grant-valid', status: 'completed', conclusion: 'success', completed_at: '2026-12-22T11:55:00Z', app: { id: 15368 }, external_id: `grant-valid:7:${SHA}` }] }), stderr: '' };
        return { code: 0, stdout: '[]', stderr: '' };
      };
      return { gh, calls };
    };

    const failCase = makeGh([{ id: 1, name: 'contract-gate-enrolled', status: 'completed', conclusion: 'skipped', app: { id: 15368 } }]);
    const failCode = await mod.main([REPO, '7'], { gh: failCase.gh, now: () => NOW, sleep: async () => {}, out: () => {}, err: () => {} });
    expect(failCode).toBe(1);
    expect(failCase.calls.some(a => a[0] === 'pr' && a[1] === 'merge')).toBe(false);

    const spoofCase = makeGh([{ id: 2, name: 'contract-gate-enrolled', status: 'completed', conclusion: 'success', app: { id: 99999 } }]);
    const spoofCode = await mod.main([REPO, '7'], { gh: spoofCase.gh, now: () => NOW, sleep: async () => {}, out: () => {}, err: () => {} });
    expect(spoofCode).toBe(1);
    expect(spoofCase.calls.some(a => a[0] === 'pr' && a[1] === 'merge')).toBe(false);
  });
});
