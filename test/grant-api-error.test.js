import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { makeAuthenticator } from './fixtures/soft-authenticator.js';
import { encodeGrant } from '../src/lib/grant.js';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const PATCH_PATH = join(REPO_ROOT, 'patches/grant-api-error/bin-grant-valid.patch');
const REPO = 'JamesMillerBlog/agent-tools';
const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const NOW = Date.parse('2026-12-23T12:00:00.000Z');
const FUTURE = '2026-12-23T18:00:00.000Z';
const EXPIRED = '2026-12-23T11:00:00.000Z';

const cleanups = [];
let cachedModPromise = null;

afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

function loadGrantValid() {
  if (!cachedModPromise) {
    const livePath = join(REPO_ROOT, 'bin/grant-valid.mjs');
    const live = readFileSync(livePath, 'utf8');
    // Once Patricia lands the admin patch onto live bin/grant-valid.mjs, test it directly.
    if (!live.includes("code: 'api_error'") && !live.includes('code: "api_error"')) {
      cachedModPromise = import(pathToFileURL(livePath).href);
      return cachedModPromise;
    }
    if (!existsSync(PATCH_PATH)) {
      throw new Error(`Missing required admin patch: ${PATCH_PATH}`);
    }
    const dir = mkdtempSync(join(tmpdir(), 'gvapi-'));
    cleanups.push(dir);
    for (const d of ['bin', 'src', 'rules']) {
      if (existsSync(join(REPO_ROOT, d))) {
        cpSync(join(REPO_ROOT, d), join(dir, d), { recursive: true });
      }
    }
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ type: 'module' }));
    execFileSync('git', ['init', '-q'], { cwd: dir });
    execFileSync('git', ['apply', PATCH_PATH], { cwd: dir });
    cachedModPromise = import(pathToFileURL(join(dir, 'bin/grant-valid.mjs')).href);
  }
  return cachedModPromise;
}

function makePr({
  number = 7,
  sha = SHA_A,
  state = 'open',
  baseRef = 'main',
  headRef = 'feature/test',
  repo = REPO,
  changedFiles = 0,
} = {}) {
  return {
    number,
    state,
    changed_files: changedFiles,
    base: { ref: baseRef, repo: { full_name: repo } },
    head: { sha, ref: headRef, repo: { full_name: repo } },
    user: { login: 'octocat', type: 'User' },
  };
}

function grantComment(auth, {
  id = 10,
  repo = REPO,
  pr = 7,
  sha = SHA_A,
  exp = FUTURE,
  user = { login: 'sdlc-grant-relay[bot]', type: 'Bot' },
  appId = 6317207,
} = {}) {
  const line = encodeGrant(auth.assert({ entries: [{ repo, pr, sha }], exp }));
  return {
    id,
    created_at: '2026-12-23T11:55:00.000Z',
    user,
    ...(appId ? { performed_via_github_app: { id: appId } } : {}),
    body: `Grant from James (passkey)\n\n<!-- ${line} -->`,
  };
}

function oldApiErrorRun({ id = 158190824903, pr = 7, sha = SHA_A } = {}) {
  return {
    id,
    name: 'sdlc / grant-valid',
    head_sha: sha,
    status: 'completed',
    conclusion: 'failure',
    app: { id: 15368 },
    external_id: `grant-valid:${pr}:${sha}`,
    output: {
      title: 'Human grant invalid',
      summary: 'code=api_error Review API unavailable or invalid response; retry required. eval_id=old:2026-12-23T11:00:00.000Z',
    },
  };
}

function completedRun({
  id = 200,
  pr = 7,
  sha = SHA_A,
  conclusion = 'success',
  title = 'Human grant valid',
  summary = 'Passkey grant verified from comment 10.',
} = {}) {
  return {
    id,
    name: 'sdlc / grant-valid',
    head_sha: sha,
    status: 'completed',
    conclusion,
    app: { id: 15368 },
    external_id: `grant-valid:${pr}:${sha}`,
    output: { title, summary },
  };
}

function makeApi({
  pr = null,
  comments = [],
  reviews = [],
  files = [],
  existing = [],
  contractGateRuns = [],
  openPrs = null,
  credential = null,
  onCall = null,
} = {}) {
  const effectivePr = pr ?? makePr({ changedFiles: files.length });
  const writes = [];
  const runs = existing.map(r => structuredClone(r));
  let nextId = Math.max(500, ...runs.map(r => Number(r.id) || 0));

  const api = async (p, method = 'GET', body) => {
    if (onCall) {
      const override = await onCall(p, method, body);
      if (override !== undefined) return override;
    }
    if (method === 'POST' && p.endsWith('/check-runs')) {
      const created = { id: ++nextId, app: { id: 15368 }, ...structuredClone(body) };
      writes.push({ method, path: p, body: structuredClone(body), id: created.id });
      runs.push(created);
      return created;
    }
    if (method === 'PATCH' && /\/check-runs\/\d+$/.test(p)) {
      const id = Number(p.split('/').pop());
      writes.push({ method, path: p, body: structuredClone(body), id });
      const idx = runs.findIndex(r => r.id === id);
      if (idx >= 0) runs[idx] = { ...runs[idx], ...structuredClone(body) };
      return runs[idx] ?? { id, ...structuredClone(body) };
    }
    if (p.includes('/check-runs?check_name=sdlc')) {
      return { check_runs: runs.map(r => structuredClone(r)) };
    }
    if (p.includes('/check-runs?check_name=contract-gate-enrolled')) {
      return { check_runs: contractGateRuns.map(r => structuredClone(r)) };
    }
    if (p.includes('/check-runs?')) return { check_runs: [] };
    if (p.includes(`/issues/${effectivePr.number}/comments`)) return comments;
    if (p.includes(`/pulls/${effectivePr.number}/reviews`)) return reviews;
    if (p.includes(`/pulls/${effectivePr.number}/files`)) return files;
    if (p.includes('/pulls?state=open')) return openPrs ?? [effectivePr];
    if (p.endsWith(`/pulls/${effectivePr.number}`)) return effectivePr;
    if (p === `/repos/${REPO}`) return { default_branch: 'main' };
    if (p.includes('/contents/.sdlc/protected-paths')) {
      return {
        encoding: 'base64',
        content: Buffer.from('.github/workflows/**\n.sdlc/**\nbin/grant-valid.mjs\n', 'utf8').toString('base64'),
      };
    }
    if (p.includes('/contents/rules/grant-credential.json')) {
      if (credential === null) throw new Error('GitHub API GET failed: HTTP 404');
      return {
        encoding: 'base64',
        content: Buffer.from(JSON.stringify(credential), 'utf8').toString('base64'),
      };
    }
    return [];
  };

  return { api, writes, runs, pr: effectivePr };
}

describe('REQ-GVAPI-1: transient API errors publish nothing and reject / exit non-zero', () => {
  it('REQ-GVAPI-1 publishes zero POST/PATCH and rejects on HTTP 5xx, network error, and invalid JSON via githubClient', async () => {
    const mod = await loadGrantValid();
    const auth = makeAuthenticator();

    const modes = [
      {
        name: '503 Service Unavailable',
        failComments: async () => ({ ok: false, status: 503, json: async () => ({ message: 'Service Unavailable' }) }),
        pattern: /HTTP 503/,
      },
      {
        name: 'network error',
        failComments: async () => { throw new TypeError('fetch failed: ECONNRESET'); },
        pattern: /ECONNRESET/,
      },
      {
        name: 'invalid JSON',
        failComments: async () => ({
          ok: true,
          status: 200,
          json: async () => { throw new SyntaxError('Unexpected token < in JSON at position 0'); },
        }),
        pattern: /Unexpected token/,
      },
    ];

    for (const tc of modes) {
      const f = makeApi({ credential: auth.credential });
      const fakeFetch = async (url, init = {}) => {
        const u = new URL(url);
        const path = u.pathname + u.search;
        const method = init.method ?? 'GET';
        if (method === 'GET' && path.includes('/issues/7/comments')) {
          return tc.failComments();
        }
        const body = init.body ? JSON.parse(init.body) : undefined;
        const data = await f.api(path, method, body);
        return { ok: true, status: 200, json: async () => data };
      };
      const client = mod.githubClient('ghs_fake_test_token', fakeFetch);
      await expect(
        mod.checkPullRequest(client, REPO, 7, { mode: 'passkey', now: () => NOW }),
        tc.name,
      ).rejects.toThrow(tc.pattern);
      expect(f.writes, `${tc.name} must not write any check runs`).toHaveLength(0);
    }
  });

  it('REQ-GVAPI-1 publishes zero POST/PATCH and rejects at every API call stage during evaluation', async () => {
    const mod = await loadGrantValid();
    const auth = makeAuthenticator();
    const enrolledPr = makePr({ headRef: 'sdlc/JAM-386/test' });
    const validComment = grantComment(auth, { sha: SHA_A });

    const stages = [
      {
        name: 'initial GET /pulls/7 (HTTP 502)',
        mode: 'passkey',
        pr: enrolledPr,
        comments: [],
        onCallFactory: () => p => {
          if (p.endsWith('/pulls/7')) throw new Error('GitHub API GET failed: HTTP 502');
        },
        pattern: /HTTP 502/,
      },
      {
        name: 'initial listGrantRuns (network error)',
        mode: 'passkey',
        pr: enrolledPr,
        comments: [],
        onCallFactory: () => p => {
          if (p.includes('/check-runs?check_name=sdlc')) throw new TypeError('socket hang up');
        },
        pattern: /socket hang up/,
      },
      {
        name: 'reviews fetch in either mode (HTTP 500)',
        mode: 'either',
        pr: enrolledPr,
        comments: [],
        onCallFactory: () => p => {
          if (p.includes('/pulls/7/reviews')) throw new Error('GitHub API GET failed: HTTP 500');
        },
        pattern: /HTTP 500/,
      },
      {
        name: 'credential repo metadata fetch (HTTP 503)',
        mode: 'passkey',
        pr: enrolledPr,
        comments: [],
        onCallFactory: () => p => {
          if (p === `/repos/${REPO}`) throw new Error('GitHub API GET failed: HTTP 503');
        },
        pattern: /HTTP 503/,
      },
      {
        name: 'credential contents fetch (HTTP 503)',
        mode: 'passkey',
        pr: enrolledPr,
        comments: [],
        onCallFactory: () => p => {
          if (p.includes('/contents/rules/grant-credential.json')) throw new Error('GitHub API GET failed: HTTP 503');
        },
        pattern: /HTTP 503/,
      },
      {
        name: 'comments fetch returning invalid non-array paginated response',
        mode: 'passkey',
        pr: enrolledPr,
        comments: [],
        onCallFactory: () => p => {
          if (p.includes('/issues/7/comments')) return { message: 'Bad Gateway' };
        },
        pattern: /Invalid paginated API response/,
      },
      {
        name: 'files fetch after valid grant (HTTP 504)',
        mode: 'passkey',
        pr: enrolledPr,
        comments: [validComment],
        onCallFactory: () => p => {
          if (p.includes('/pulls/7/files')) throw new Error('GitHub API GET failed: HTTP 504');
        },
        pattern: /HTTP 504/,
      },
      {
        name: 'contract-gate-enrolled check-runs fetch (HTTP 503)',
        mode: 'passkey',
        pr: enrolledPr,
        comments: [validComment],
        onCallFactory: () => p => {
          if (p.includes('/check-runs?check_name=contract-gate-enrolled')) {
            throw new Error('GitHub API GET failed: HTTP 503');
          }
        },
        pattern: /HTTP 503/,
      },
      {
        name: 'open PRs fetch (invalid paginated response)',
        mode: 'passkey',
        pr: makePr(),
        comments: [validComment],
        onCallFactory: () => p => {
          if (p.includes('/pulls?state=open')) return null;
        },
        pattern: /Invalid paginated API response/,
      },
      {
        name: 'end-of-evaluation PR re-read (HTTP 500)',
        mode: 'passkey',
        pr: makePr(),
        comments: [validComment],
        onCallFactory: () => {
          let prReads = 0;
          return p => {
            if (p.endsWith('/pulls/7') && ++prReads === 2) {
              throw new Error('GitHub API GET failed: HTTP 500');
            }
          };
        },
        pattern: /HTTP 500/,
      },
      {
        name: 'pre-write listGrantRuns inside publish() (HTTP 503)',
        mode: 'passkey',
        pr: makePr(),
        comments: [validComment],
        onCallFactory: () => {
          let runReads = 0;
          return p => {
            if (p.includes('/check-runs?check_name=sdlc') && ++runReads === 2) {
              throw new Error('GitHub API GET failed: HTTP 503');
            }
          };
        },
        pattern: /HTTP 503/,
      },
    ];

    for (const s of stages) {
      const f = makeApi({
        pr: s.pr,
        comments: s.comments,
        credential: auth.credential,
        onCall: s.onCallFactory(),
      });
      await expect(
        mod.checkPullRequest(f.api, REPO, 7, { mode: s.mode, now: () => NOW }),
        s.name,
      ).rejects.toThrow(s.pattern);
      expect(f.writes, `${s.name} must produce zero writes`).toHaveLength(0);
    }
  });

  it('REQ-GVAPI-1 main() sweep exits non-zero on transient error without writing for the failing PR while continuing other PRs', async () => {
    const mod = await loadGrantValid();
    const auth = makeAuthenticator();
    const pr7 = makePr({ number: 7, sha: SHA_A });
    const pr8 = makePr({ number: 8, sha: SHA_B });
    const expFuture = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const grant8 = grantComment(auth, { id: 20, pr: 8, sha: SHA_B, exp: expFuture });
    const writes = [];

    const origFetch = globalThis.fetch;
    const origExitCode = process.exitCode;
    const origLog = console.log;
    const origError = console.error;
    process.exitCode = 0;
    console.log = () => {};
    console.error = () => {};

    globalThis.fetch = async (url, init = {}) => {
      const u = new URL(url);
      const path = u.pathname + u.search;
      const method = init.method ?? 'GET';
      const body = init.body ? JSON.parse(init.body) : undefined;
      if (method === 'POST' && path.endsWith('/check-runs')) {
        const created = { id: 900 + writes.length, app: { id: 15368 }, ...body };
        writes.push({ method, path, body, id: created.id });
        return { ok: true, status: 201, json: async () => created };
      }
      if (method === 'PATCH') {
        writes.push({ method, path, body });
        return { ok: true, status: 200, json: async () => ({ id: 999, ...body }) };
      }
      if (path.includes('/pulls?state=open&base=main')) return { ok: true, status: 200, json: async () => [pr7, pr8] };
      if (path.includes('/pulls?state=open')) return { ok: true, status: 200, json: async () => [pr7, pr8] };
      if (path.endsWith('/pulls/7')) return { ok: true, status: 200, json: async () => pr7 };
      if (path.endsWith('/pulls/8')) return { ok: true, status: 200, json: async () => pr8 };
      if (path.includes('/issues/7/comments')) {
        return { ok: false, status: 503, json: async () => ({ message: 'Service Unavailable' }) };
      }
      if (path.includes('/issues/8/comments')) return { ok: true, status: 200, json: async () => [grant8] };
      if (path.includes('/files')) return { ok: true, status: 200, json: async () => [] };
      if (path.includes('/check-runs?')) return { ok: true, status: 200, json: async () => ({ check_runs: [] }) };
      if (path === `/repos/${REPO}`) return { ok: true, status: 200, json: async () => ({ default_branch: 'main' }) };
      if (path.includes('/contents/rules/grant-credential.json')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            encoding: 'base64',
            content: Buffer.from(JSON.stringify(auth.credential), 'utf8').toString('base64'),
          }),
        };
      }
      return { ok: true, status: 200, json: async () => [] };
    };

    try {
      await mod.main({
        GITHUB_REPOSITORY: REPO,
        GITHUB_TOKEN: 'ghs_fake_sweep_token',
        GRANT_MODE: 'passkey',
      });
      expect(process.exitCode).toBe(1);
    } finally {
      globalThis.fetch = origFetch;
      process.exitCode = origExitCode;
      console.log = origLog;
      console.error = origError;
    }

    expect(writes.filter(w => w.body?.head_sha === SHA_A)).toHaveLength(0);
    const pr8Writes = writes.filter(w => w.body?.head_sha === SHA_B);
    expect(pr8Writes).toHaveLength(1);
    expect(pr8Writes[0].method).toBe('POST');
    expect(pr8Writes[0].body).toMatchObject({ status: 'completed', conclusion: 'success' });
  });
});

describe('REQ-GVAPI-2: real invalid states still POST completed/failure', () => {
  it('REQ-GVAPI-2 posts completed/failure for expired passkey grant', async () => {
    const mod = await loadGrantValid();
    const auth = makeAuthenticator();
    const f = makeApi({
      comments: [grantComment(auth, { sha: SHA_A, exp: EXPIRED })],
      credential: auth.credential,
    });
    const res = await mod.checkPullRequest(f.api, REPO, 7, { mode: 'passkey', now: () => NOW });
    expect(res.valid).toBe(false);
    expect(res.state).toBe('invalid');
    expect(res.code).toBe('expired');
    expect(f.writes).toHaveLength(1);
    expect(f.writes[0].method).toBe('POST');
    expect(f.writes[0].body).toMatchObject({ status: 'completed', conclusion: 'failure' });
    expect(f.writes[0].body.output.summary).toContain('code=expired');
  });

  it('REQ-GVAPI-2 posts completed/failure for revoked grant (existing success, grant comment removed)', async () => {
    const mod = await loadGrantValid();
    const auth = makeAuthenticator();
    const f = makeApi({
      comments: [],
      existing: [completedRun({ id: 200, sha: SHA_A, conclusion: 'success' })],
      credential: auth.credential,
    });
    const res = await mod.checkPullRequest(f.api, REPO, 7, { mode: 'passkey', now: () => NOW });
    expect(res.valid).toBe(false);
    expect(res.state).toBe('invalid');
    expect(res.code).toBe('revoked');
    expect(f.writes).toHaveLength(1);
    expect(f.writes[0].method).toBe('POST');
    expect(f.writes[0].body).toMatchObject({ status: 'completed', conclusion: 'failure' });
    expect(f.writes[0].body.output.summary).toContain('code=revoked');
  });

  it('REQ-GVAPI-2 posts completed/failure when PR head changes during evaluation', async () => {
    const mod = await loadGrantValid();
    const auth = makeAuthenticator();
    let reads = 0;
    const f = makeApi({
      comments: [grantComment(auth, { sha: SHA_A })],
      credential: auth.credential,
      onCall: p => {
        if (p.endsWith('/pulls/7') && ++reads === 2) return makePr({ sha: SHA_B });
      },
    });
    const res = await mod.checkPullRequest(f.api, REPO, 7, { mode: 'passkey', now: () => NOW });
    expect(res.valid).toBe(false);
    expect(res.state).toBe('invalid');
    expect(res.code).toBe('pr_changed');
    expect(f.writes).toHaveLength(1);
    expect(f.writes[0].method).toBe('POST');
    expect(f.writes[0].body).toMatchObject({ status: 'completed', conclusion: 'failure' });
    expect(f.writes[0].body.output.summary).toContain('code=pr_changed');
  });

  it('REQ-GVAPI-2 posts completed/failure on ambiguous head shared by multiple open PRs', async () => {
    const mod = await loadGrantValid();
    const auth = makeAuthenticator();
    const pr7 = makePr({ number: 7, sha: SHA_A });
    const pr9 = makePr({ number: 9, sha: SHA_A });
    const f = makeApi({
      pr: pr7,
      comments: [grantComment(auth, { sha: SHA_A })],
      openPrs: [pr7, pr9],
      credential: auth.credential,
    });
    const res = await mod.checkPullRequest(f.api, REPO, 7, { mode: 'passkey', now: () => NOW });
    expect(res.valid).toBe(false);
    expect(res.state).toBe('invalid');
    expect(res.code).toBe('ambiguous_head');
    expect(f.writes).toHaveLength(1);
    expect(f.writes[0].method).toBe('POST');
    expect(f.writes[0].body).toMatchObject({ status: 'completed', conclusion: 'failure' });
    expect(f.writes[0].body.output.summary).toContain('code=ambiguous_head');
  });

  it('REQ-GVAPI-2 posts completed/failure when PR changed-files list is truncated at 3000-file cap', async () => {
    const mod = await loadGrantValid();
    const auth = makeAuthenticator();
    const f = makeApi({
      pr: makePr({ changedFiles: 3001 }),
      comments: [grantComment(auth, { sha: SHA_A })],
      files: [{ filename: 'README.md' }],
      credential: auth.credential,
    });
    const res = await mod.checkPullRequest(f.api, REPO, 7, { mode: 'passkey', now: () => NOW });
    expect(res.valid).toBe(false);
    expect(res.state).toBe('invalid');
    expect(res.code).toBe('files_truncated');
    expect(f.writes).toHaveLength(1);
    expect(f.writes[0].method).toBe('POST');
    expect(f.writes[0].body).toMatchObject({ status: 'completed', conclusion: 'failure' });
    expect(f.writes[0].body.output.summary).toContain('code=files_truncated');
  });

  it('REQ-GVAPI-2 posts completed/failure when files list is shorter than pr.changed_files (changed_files > files.length)', async () => {
    const mod = await loadGrantValid();
    const auth = makeAuthenticator();
    const f = makeApi({
      pr: makePr({ changedFiles: 3 }),
      comments: [grantComment(auth, { sha: SHA_A })],
      files: [{ filename: 'README.md' }],
      credential: auth.credential,
    });
    const res = await mod.checkPullRequest(f.api, REPO, 7, { mode: 'passkey', now: () => NOW });
    expect(res.valid).toBe(false);
    expect(res.state).toBe('invalid');
    expect(res.code).toBe('files_truncated');
    expect(f.writes).toHaveLength(1);
    expect(f.writes[0].method).toBe('POST');
    expect(f.writes[0].body).toMatchObject({ status: 'completed', conclusion: 'failure' });
    expect(f.writes[0].body.output.summary).toContain('code=files_truncated');
  });

  it('REQ-GVAPI-2 posts completed/failure when default-branch credential file is missing (HTTP 404)', async () => {
    const mod = await loadGrantValid();
    const f = makeApi({ credential: null });
    const res = await mod.checkPullRequest(f.api, REPO, 7, { mode: 'passkey', now: () => NOW });
    expect(res.valid).toBe(false);
    expect(res.state).toBe('invalid');
    expect(res.code).toBe('credential_unavailable');
    expect(f.writes).toHaveLength(1);
    expect(f.writes[0].method).toBe('POST');
    expect(f.writes[0].body).toMatchObject({ status: 'completed', conclusion: 'failure' });
    expect(f.writes[0].body.output.summary).toContain('code=credential_unavailable');
  });

  it('REQ-GVAPI-2 posts completed/failure when enrolled PR lacks passing contract-gate-enrolled check', async () => {
    const mod = await loadGrantValid();
    const auth = makeAuthenticator();
    const enrolledPr = makePr({ headRef: 'sdlc/JAM-386/fix' });
    const f = makeApi({
      pr: enrolledPr,
      comments: [grantComment(auth, { sha: SHA_A })],
      contractGateRuns: [{
        id: 300,
        name: 'contract-gate-enrolled',
        head_sha: SHA_A,
        status: 'completed',
        conclusion: 'failure',
        app: { id: 15368 },
      }],
      credential: auth.credential,
    });
    const res = await mod.checkPullRequest(f.api, REPO, 7, { mode: 'passkey', now: () => NOW });
    expect(res.valid).toBe(false);
    expect(res.state).toBe('invalid');
    expect(res.code).toBe('contract_gate_failed');
    expect(f.writes).toHaveLength(1);
    expect(f.writes[0].method).toBe('POST');
    expect(f.writes[0].body).toMatchObject({ status: 'completed', conclusion: 'failure' });
    expect(f.writes[0].body.output.summary).toContain('code=contract_gate_failed');
  });
});

describe('REQ-GVAPI-3: existing api_error failure run self-heals on valid grant', () => {
  it('REQ-GVAPI-3 POSTs a fresh completed/success run as the newest run when a head with an old api_error failure receives a valid grant', async () => {
    const mod = await loadGrantValid();
    const auth = makeAuthenticator();
    const oldRun = oldApiErrorRun({ id: 158190824903, pr: 7, sha: SHA_A });
    const f = makeApi({
      pr: makePr({ changedFiles: 1 }),
      comments: [grantComment(auth, { sha: SHA_A })],
      files: [{ filename: 'README.md' }],
      existing: [oldRun],
      credential: auth.credential,
    });
    const res = await mod.checkPullRequest(f.api, REPO, 7, { mode: 'passkey', now: () => NOW });
    expect(res.valid).toBe(true);
    expect(res.state).toBe('valid');
    expect(f.writes).toHaveLength(1);
    expect(f.writes[0].method).toBe('POST');
    expect(f.writes[0].path).toBe(`/repos/${REPO}/check-runs`);
    expect(f.writes[0].body).toMatchObject({
      name: 'sdlc / grant-valid',
      head_sha: SHA_A,
      status: 'completed',
      conclusion: 'success',
      external_id: `grant-valid:7:${SHA_A}`,
    });
    const newest = [...f.runs].sort((a, b) => b.id - a.id)[0];
    expect(newest.id).toBeGreaterThan(oldRun.id);
    expect(newest.status).toBe('completed');
    expect(newest.conclusion).toBe('success');
  });

  it('REQ-GVAPI-3 is idempotent on a subsequent sweep after self-healing an old api_error failure run', async () => {
    const mod = await loadGrantValid();
    const auth = makeAuthenticator();
    const f = makeApi({
      comments: [grantComment(auth, { sha: SHA_A })],
      existing: [oldApiErrorRun({ id: 158190824903, pr: 7, sha: SHA_A })],
      credential: auth.credential,
    });
    const r1 = await mod.checkPullRequest(f.api, REPO, 7, { mode: 'passkey', now: () => NOW });
    const r2 = await mod.checkPullRequest(f.api, REPO, 7, { mode: 'passkey', now: () => NOW });
    expect(r1.valid).toBe(true);
    expect(r2.valid).toBe(true);
    expect(f.writes).toHaveLength(1);
    expect(f.writes[0].method).toBe('POST');
    expect(f.writes[0].body.conclusion).toBe('success');
  });
});

describe('REQ-GVAPI-4: ungranted heads stay silent (including over old api_error) and transient errors preserve existing success', () => {
  it('REQ-GVAPI-4 posts nothing while ungranted on a head whose newest run is an old api_error failure (no new failure, no neutral, no PATCH)', async () => {
    const mod = await loadGrantValid();
    const auth = makeAuthenticator();
    const oldRun = oldApiErrorRun({ id: 158190824903, pr: 7, sha: SHA_A });
    const f = makeApi({
      comments: [],
      existing: [oldRun],
      credential: auth.credential,
    });
    const res = await mod.checkPullRequest(f.api, REPO, 7, { mode: 'passkey', now: () => NOW });
    expect(res.valid).toBe(false);
    expect(res.state).toBe('pending');
    expect(f.writes).toHaveLength(0);
    expect(f.runs).toHaveLength(1);
    expect(f.runs[0]).toEqual(oldRun);
  });

  it('REQ-GVAPI-4 posts nothing while ungranted on a clean head with no prior runs', async () => {
    const mod = await loadGrantValid();
    const auth = makeAuthenticator();
    const f = makeApi({
      comments: [],
      existing: [],
      credential: auth.credential,
    });
    const res = await mod.checkPullRequest(f.api, REPO, 7, { mode: 'passkey', now: () => NOW });
    expect(res.valid).toBe(false);
    expect(res.state).toBe('pending');
    expect(f.writes).toHaveLength(0);
  });

  it('REQ-GVAPI-4 never turns an existing completed/success run into a failure or duplicate success on a later transient API error', async () => {
    const mod = await loadGrantValid();
    const auth = makeAuthenticator();
    const existingSuccess = completedRun({ id: 200, pr: 7, sha: SHA_A, conclusion: 'success' });
    const f = makeApi({
      comments: [],
      existing: [existingSuccess],
      credential: auth.credential,
      onCall: p => {
        if (p.includes('/issues/7/comments')) throw new Error('GitHub API GET failed: HTTP 503');
      },
    });
    await expect(
      mod.checkPullRequest(f.api, REPO, 7, { mode: 'passkey', now: () => NOW }),
    ).rejects.toThrow(/HTTP 503/);
    expect(f.writes).toHaveLength(0);
    expect(f.runs).toHaveLength(1);
    expect(f.runs[0]).toEqual(existingSuccess);
  });

  it('REQ-GVAPI-4 still promotes revocation to completed/failure on the next healthy sweep after a transient API error', async () => {
    const mod = await loadGrantValid();
    const auth = makeAuthenticator();
    const existingSuccess = completedRun({ id: 200, pr: 7, sha: SHA_A, conclusion: 'success' });
    let outage = true;
    const f = makeApi({
      comments: [],
      existing: [existingSuccess],
      credential: auth.credential,
      onCall: p => {
        if (outage && p.includes('/issues/7/comments')) throw new Error('GitHub API GET failed: HTTP 503');
      },
    });

    await expect(
      mod.checkPullRequest(f.api, REPO, 7, { mode: 'passkey', now: () => NOW }),
    ).rejects.toThrow(/HTTP 503/);
    expect(f.writes).toHaveLength(0);

    outage = false;
    const res = await mod.checkPullRequest(f.api, REPO, 7, { mode: 'passkey', now: () => NOW });
    expect(res.valid).toBe(false);
    expect(res.state).toBe('invalid');
    expect(res.code).toBe('revoked');
    expect(f.writes).toHaveLength(1);
    expect(f.writes[0].method).toBe('POST');
    expect(f.writes[0].body).toMatchObject({ status: 'completed', conclusion: 'failure' });
    expect(f.writes[0].body.output.summary).toContain('code=revoked');
  });
});
