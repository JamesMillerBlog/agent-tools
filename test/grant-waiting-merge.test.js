import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const PATCH_PATH = join(REPO_ROOT, 'patches/grant-waiting/agent-tools.patch');
const REPO = 'JamesMillerBlog/agent-tools';
const SHA = 'a'.repeat(40);
const NOW = Date.parse('2026-12-22T12:00:00.000Z');

const cleanups = [];
afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

function loadMergePr() {
  const live = readFileSync(join(REPO_ROOT, 'bin/grant-valid.mjs'), 'utf8');
  const alreadyLanded = live.includes('Waiting for grant') && live.includes('findLegacyInProgressRuns');
  if (alreadyLanded) {
    return import(pathToFileURL(join(REPO_ROOT, 'bin/merge-pr.mjs')).href);
  }
  const dir = mkdtempSync(join(tmpdir(), 'gw-merge-'));
  cleanups.push(dir);
  for (const d of ['bin', 'src', 'rules']) {
    if (existsSync(join(REPO_ROOT, d))) cpSync(join(REPO_ROOT, d), join(dir, d), { recursive: true });
  }
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ type: 'module' }));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  if (process.env.GW_UNPATCHED !== '1') {
    execFileSync('git', ['apply', PATCH_PATH], { cwd: dir });
  }
  return import(pathToFileURL(join(dir, 'bin/merge-pr.mjs')).href);
}

describe('REQ-GVM-1: merge-pr exits 1 immediately while grant-valid is pending', () => {
  it('exits 1 without sleeping or merging when sdlc / grant-valid is in_progress', async () => {
    const mod = await loadMergePr();
    const sleeps = [];
    const calls = [];
    const stderr = [];
    const prObj = {
      state: 'OPEN',
      isDraft: false,
      body: '## Summary\nValid summary text here.\n\n## Verification\nRan npm test exit 0.\n\n## Risks\nNone: test only change.',
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'BLOCKED',
      headRefOid: SHA,
      baseRefName: 'main',
      baseRefOid: 'b'.repeat(40),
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
                  status: 'IN_PROGRESS',
                  conclusion: null,
                  startedAt: '2026-12-22T11:59:00Z',
                  completedAt: null,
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
      if (joined.includes('/check-runs?')) {
        return {
          code: 0,
          stdout: JSON.stringify({
            check_runs: [{
              id: 201,
              name: 'sdlc / grant-valid',
              status: 'in_progress',
              conclusion: null,
              app: { id: 15368 },
              external_id: `grant-valid:7:${SHA}`,
              output: { title: 'Waiting for grant', summary: 'Waiting for grant: no passkey grant found' },
            }],
          }),
          stderr: '',
        };
      }
      if (joined.includes('rules/branches/main')) return { code: 0, stdout: '[]', stderr: '' };
      if (joined.includes('/compare/')) return { code: 0, stdout: JSON.stringify({ status: 'ahead', behind_by: 0 }), stderr: '' };
      if (joined.includes('rule-suites')) return { code: 0, stdout: '[]', stderr: '' };
      return { code: 0, stdout: '[]', stderr: '' };
    };
    const code = await mod.main([REPO, '7', '--timeout', '300', '--interval', '10'], {
      gh,
      now: () => NOW,
      sleep: async s => { sleeps.push(s); },
      out: () => {},
      err: s => stderr.push(s),
    });
    expect(code).toBe(1);
    expect(sleeps).toEqual([]);
    expect(calls.some(a => a[0] === 'pr' && a[1] === 'merge')).toBe(false);
    expect(stderr.join('\n')).toMatch(/waiting for grant|in_progress|pending/i);
  });
});
