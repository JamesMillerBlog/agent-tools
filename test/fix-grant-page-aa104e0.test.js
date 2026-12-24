import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { canonicalContract, validateContract } from '../src/lib/contract-format.js';
import { latestCheckRuns } from '../grant-page-src/grant.js';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const PATCH_DIR = join(REPO_ROOT, 'patches/fix-grant-page-aa104e0');
const PRIVATE_PAGE_PATCH = join(PATCH_DIR, 'relay-private-page.patch');
const CONTRACT_PAGE_PATCH = join(PATCH_DIR, 'relay-contract-page.patch');

const cleanups = [];
let patchedDirCache = null;

afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

function getPatchedDir() {
  if (patchedDirCache) return patchedDirCache;
  const livePrivate = readFileSync(join(REPO_ROOT, 'relay/private-page.mjs'), 'utf8');
  const liveContract = readFileSync(join(REPO_ROOT, 'relay/contract-page.js'), 'utf8');
  const alreadyLanded =
    livePrivate.includes('completed_at:') &&
    liveContract.includes('Linear title (unverified link metadata)');
  if (alreadyLanded) {
    patchedDirCache = REPO_ROOT;
    return patchedDirCache;
  }

  expect(existsSync(PRIVATE_PAGE_PATCH), `Missing required admin patch: ${PRIVATE_PAGE_PATCH}`).toBe(true);
  expect(existsSync(CONTRACT_PAGE_PATCH), `Missing required admin patch: ${CONTRACT_PAGE_PATCH}`).toBe(true);

  const dir = mkdtempSync(join(tmpdir(), 'gpfix-'));
  cleanups.push(dir);
  for (const d of ['relay', 'src', 'grant-page-src']) {
    if (existsSync(join(REPO_ROOT, d))) {
      cpSync(join(REPO_ROOT, d), join(dir, d), { recursive: true });
    }
  }
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ type: 'module' }));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  for (const p of [PRIVATE_PAGE_PATCH, CONTRACT_PAGE_PATCH]) {
    execFileSync('git', ['apply', '--check', p], { cwd: dir });
    execFileSync('git', ['apply', p], { cwd: dir });
  }
  patchedDirCache = dir;
  return patchedDirCache;
}

describe('REQ-GPFIX-1: relay/private-page.mjs projects validated ordering fields', () => {
  it('REQ-GPFIX-1 relay-private-page.patch projects validated id, started_at, and completed_at without leaking arbitrary fields', async () => {
    const dir = getPatchedDir();
    const { serveRequest, PRIVATE_ORIGIN } = await import(
      pathToFileURL(join(dir, 'relay/private-page.mjs')).href
    );

    const sha = 'a'.repeat(40);
    const fakeFetch = async () =>
      new Response(
        JSON.stringify({
          check_runs: [
            {
              id: 101,
              name: 'sdlc / gate',
              conclusion: 'failure',
              status: 'completed',
              started_at: '2026-12-24T09:00:00Z',
              completed_at: '2026-12-24T09:01:00Z',
              secret_extra: 'must-not-forward',
            },
            {
              id: 'not-a-number',
              name: 'sdlc / test',
              conclusion: 'success',
              status: 'completed',
              started_at: '2026-12-24T09:02:00Z',
              completed_at: null,
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );

    const req = new Request(
      `${PRIVATE_ORIGIN}/api/github/repos/JamesMillerBlog/agent-tools/commits/${sha}/check-runs`,
      { method: 'GET' },
    );
    const res = await serveRequest(req, {}, { fetch: fakeFetch, githubToken: async () => 'fake-token' });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.check_runs).toHaveLength(2);
    expect(body.check_runs[0]).toEqual({
      id: 101,
      name: 'sdlc / gate',
      conclusion: 'failure',
      status: 'completed',
      started_at: '2026-12-24T09:00:00Z',
      completed_at: '2026-12-24T09:01:00Z',
    });
    expect(body.check_runs[0].secret_extra).toBeUndefined();
    expect(body.check_runs[1].id).toBeNull();
    expect(body.check_runs[1].completed_at).toBe('');
  });
});

describe('REQ-GPFIX-2: end-to-end latestCheckRuns collapses duplicates through serveRequest', () => {
  it('REQ-GPFIX-2 latestCheckRuns collapses duplicate check runs end-to-end through patched serveRequest', async () => {
    const dir = getPatchedDir();
    const { serveRequest, PRIVATE_ORIGIN } = await import(
      pathToFileURL(join(dir, 'relay/private-page.mjs')).href
    );

    const sha = 'b'.repeat(40);
    const fakeFetch = async () =>
      new Response(
        JSON.stringify({
          check_runs: [
            {
              id: 201,
              name: 'sdlc / grant-valid',
              conclusion: 'failure',
              status: 'completed',
              started_at: '2026-12-24T09:00:00Z',
              completed_at: '2026-12-24T09:01:00Z',
            },
            {
              id: 202,
              name: 'sdlc / grant-valid',
              conclusion: 'success',
              status: 'completed',
              started_at: '2026-12-24T09:05:00Z',
              completed_at: '2026-12-24T09:06:00Z',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );

    const req = new Request(
      `${PRIVATE_ORIGIN}/api/github/repos/JamesMillerBlog/agent-tools/commits/${sha}/check-runs`,
      { method: 'GET' },
    );
    const res = await serveRequest(req, {}, { fetch: fakeFetch, githubToken: async () => 'fake-token' });
    expect(res.status).toBe(200);
    const data = await res.json();
    const collapsed = latestCheckRuns(data.check_runs);
    expect(collapsed).toEqual([{ name: 'sdlc / grant-valid', result: 'success' }]);
  });
});

describe('REQ-GPFIX-3: relay/contract-page.js sanitizes, bounds, and labels unsigned title', () => {
  it('REQ-GPFIX-3 relay-contract-page.patch sanitizes and bounds request.title and labels it as unverified link metadata', async () => {
    const dir = getPatchedDir();
    const src = readFileSync(join(dir, 'relay/contract-page.js'), 'utf8');
    expect(src).toContain('Linear title (unverified link metadata)');
    expect(src).not.toContain('addMeta("Linear title",');

    const { parseContractRequest } = await import(
      pathToFileURL(join(dir, 'relay/contract-page.js')).href
    );
    const now = Date.parse('2026-12-24T12:00:00.000Z');
    const exp = '2026-12-24T18:00:00.000Z';
    const contractObj = validateContract('JAM-416', {
      v: 1,
      requirements: [{ id: 'REQ-GPFIX-3', claim: 'Sanitizes title', check: ['node', '-v'] }],
      'allowed-files': ['patches/fix-grant-page-aa104e0/**'],
    });
    const hash = createHash('sha256').update(canonicalContract(contractObj)).digest('hex');

    const dirtyTitle = `Hello\u202e\u200b\x00World ${'x'.repeat(250)}`;
    const payload = {
      kind: 'contract',
      repo: 'JamesMillerBlog/agent-tools',
      ticket: 'JAM-416',
      title: dirtyTitle,
      hash,
      contract: contractObj,
      exp,
    };
    const b64u = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const parsed = await parseContractRequest(
      `#${b64u}`,
      { allowedRepos: ['JamesMillerBlog/agent-tools'] },
      now,
    );
    expect(parsed.title).not.toMatch(/[\x00-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/);
    expect(parsed.title.length).toBeLessThanOrEqual(200);
    expect(parsed.title.startsWith('HelloWorld ')).toBe(true);
  });
});
