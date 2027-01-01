import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { parseDocument } from 'yaml';
import { makeAuthenticator } from './fixtures/soft-authenticator.js';
import { encodeGrant } from '../src/lib/grant.js';
import * as grantValidMod from '../bin/grant-valid.mjs';
import {
  paginated,
  evaluatePasskeyGrant,
  checkContractGateEnrolled,
  MAX_COMMENT_PAGES,
  MAX_FILE_PAGES,
  MAX_PR_FILES,
} from '../bin/grant-valid.mjs';
import { classifyEnrollment, CONTRACT_GATE_ENROLLED_CHECK } from '../src/lib/contract-binding.js';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const PATCH_DIR = join(REPO_ROOT, 'patches/grant-native');
const WORKFLOW_PATCH = join(PATCH_DIR, 'agent-tools-workflows.patch');
const MERGE_PR_PATCH = join(PATCH_DIR, 'bin-merge-pr.patch');

const REPO = 'JamesMillerBlog/agent-tools';
const HEAD = 'a'.repeat(40);
const OTHER_HEAD = 'b'.repeat(40);
const FUTURE = new Date(Date.now() + 2 * 3600_000).toISOString();
const PAST = new Date(Date.now() - 2 * 3600_000).toISOString();
const APPROVED_AT = new Date(Date.now() - 60_000).toISOString();

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
const cleanups = [];
let cachedWfDir = null;
let cachedMergeModPromise = null;

afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

function parseYamlFile(path) {
  const doc = parseDocument(readFileSync(path, 'utf8'), { uniqueKeys: true });
  expect(doc.errors, `YAML parse errors in ${path}`).toEqual([]);
  return doc.toJS();
}

function getPatchedWorkflowRoot() {
  if (cachedWfDir) return cachedWfDir;
  const liveSelf = parseYamlFile(join(REPO_ROOT, '.github/workflows/self-gate.yml'));
  const liveGrant = parseYamlFile(join(REPO_ROOT, '.github/workflows/grant-valid.yml'));
  const alreadyLanded = Boolean(liveSelf?.jobs?.['grant-valid']) && liveGrant?.permissions?.checks !== 'write';
  if (alreadyLanded) {
    cachedWfDir = REPO_ROOT;
    return cachedWfDir;
  }
  if (!existsSync(WORKFLOW_PATCH)) {
    throw new Error(`Missing required admin workflow patch: ${WORKFLOW_PATCH}`);
  }
  const dir = mkdtempSync(join(tmpdir(), 'grant-native-logic-wf-'));
  cleanups.push(dir);
  cpSync(join(REPO_ROOT, '.github'), join(dir, '.github'), { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['apply', WORKFLOW_PATCH], { cwd: dir });
  cachedWfDir = dir;
  return cachedWfDir;
}

function loadPatchedMergePr() {
  if (cachedMergeModPromise) return cachedMergeModPromise;
  const livePath = join(REPO_ROOT, 'bin/merge-pr.mjs');
  const live = readFileSync(livePath, 'utf8');
  if (live.includes('actions\\/runs\\/') || live.includes('isNativeActionsJobRun')) {
    cachedMergeModPromise = import(pathToFileURL(livePath).href);
    return cachedMergeModPromise;
  }
  if (!existsSync(MERGE_PR_PATCH)) {
    throw new Error(`Missing required admin patch: ${MERGE_PR_PATCH}`);
  }
  const dir = mkdtempSync(join(tmpdir(), 'grant-native-merge-'));
  cleanups.push(dir);
  for (const d of ['bin', 'src', 'rules']) {
    if (existsSync(join(REPO_ROOT, d))) cpSync(join(REPO_ROOT, d), join(dir, d), { recursive: true });
  }
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ type: 'module' }));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['apply', '--check', MERGE_PR_PATCH], { cwd: dir });
  execFileSync('git', ['apply', MERGE_PR_PATCH], { cwd: dir });
  cachedMergeModPromise = import(pathToFileURL(join(dir, 'bin/merge-pr.mjs')).href);
  return cachedMergeModPromise;
}

const MOCK_PROTECTED_PATHS_B64 = {
  encoding: 'base64',
  content: Buffer.from('.github/workflows/**\n.sdlc/**\nbin/grant-valid.mjs\n', 'utf8').toString('base64'),
};
function extractInlineScript(job) {
  const run = job.steps[0].run;
  const m = run.match(/<<'JS'\n([\s\S]*)\nJS\s*$/);
  if (!m) throw new Error('Expected JS heredoc in workflow step');
  return m[1]
    .replace(/^\s*import\s+[\s\S]*?from\s+['"][^'"]+['"];?\s*$/gm, '')
    .replace(/^\s*const\s*\{[^}]*\}\s*=\s*await\s+import\(['"][^'"]+['"]\);?\s*$/gm, '');
}

async function runNativeGrantJob(event, api, { credential, kind = 'pull_request', repo = REPO } = {}) {
  const dir = getPatchedWorkflowRoot();
  const selfGate = parseYamlFile(join(dir, '.github/workflows/self-gate.yml'));
  const code = extractInlineScript(selfGate.jobs['grant-valid']);
  const fn = new AsyncFunction(
    'process',
    'readFileSync',
    'appendFileSync',
    'writeFileSync',
    'console',
    'githubClient',
    'loadCredential',
    'paginated',
    'evaluatePasskeyGrant',
    'touchedExceptionPaths',
    'evaluateExceptionGrant',
    'checkContractGateEnrolled',
    'enforceRestrictedGrant',
    'classifyEnrollment',
    'MAX_COMMENT_PAGES',
    'MAX_FILE_PAGES',
    'MAX_PR_FILES',
    code,
  );
  const env = {
    GITHUB_EVENT_PATH: 'event.json',
    GITHUB_REPOSITORY: repo,
    GITHUB_EVENT_NAME: kind,
    GITHUB_TOKEN: 'synthetic-token-not-a-secret',
    GRANT_POLL_MAX_MS: '0',
    GRANT_POLL_INTERVAL_MS: '0',
  };
  const exit = new Error('synthetic-exit');
  try {
    await fn(
      { env, exit: codeNum => { if (codeNum) throw new Error(`exit ${codeNum}`); throw exit; } },
      () => JSON.stringify(event),
      () => {},
      () => {},
      { log() {}, error() {} },
      () => api,
      async () => ({ credential }),
      paginated,
      evaluatePasskeyGrant,
      grantValidMod.touchedExceptionPaths,
      grantValidMod.evaluateExceptionGrant,
      checkContractGateEnrolled,
      grantValidMod.enforceRestrictedGrant,
      classifyEnrollment,
      MAX_COMMENT_PAGES,
      MAX_FILE_PAGES,
      MAX_PR_FILES,
    );
  } catch (err) {
    if (err !== exit) throw err;
  }
}

async function runRecheckJob(event, kind, api, { credential = null, repo = REPO } = {}) {
  const dir = getPatchedWorkflowRoot();
  const wf = parseYamlFile(join(dir, '.github/workflows/grant-valid.yml'));
  const code = extractInlineScript(wf.jobs.recheck);
  const fn = new AsyncFunction(
    'process',
    'readFileSync',
    'console',
    'githubClient',
    'loadCredential',
    'paginated',
    'evaluatePasskeyGrant',
    'enforceRestrictedGrant',
    'MAX_COMMENT_PAGES',
    code,
  );
  const env = {
    GITHUB_EVENT_PATH: 'event.json',
    GITHUB_REPOSITORY: repo,
    GITHUB_EVENT_NAME: kind,
    GITHUB_TOKEN: 'synthetic-token-not-a-secret',
  };
  const exit = new Error('synthetic-exit');
  try {
    await fn(
      { env, exit: codeNum => { if (codeNum) throw new Error(`exit ${codeNum}`); throw exit; } },
      () => JSON.stringify(event),
      { log() {}, error() {} },
      () => api,
      async () => ({ credential }),
      paginated,
      evaluatePasskeyGrant,
      grantValidMod.enforceRestrictedGrant,
      MAX_COMMENT_PAGES,
    );
  } catch (err) {
    if (err !== exit) throw err;
  }
}

function makePr({
  number = 7,
  sha = HEAD,
  state = 'open',
  baseRef = 'main',
  headRef = 'feature/test',
  headRepo = REPO,
  baseRepo = REPO,
  user = { login: 'octocat', type: 'User' },
  changed_files = 1,
} = {}) {
  return {
    number,
    state,
    changed_files,
    base: { ref: baseRef, repo: { full_name: baseRepo } },
    head: { sha, ref: headRef, repo: { full_name: headRepo } },
    user,
  };
}

function signPasskeyComment(auth, { id = 10, pr = 7, sha = HEAD, exp = FUTURE, tamper = false } = {}) {
  const g = auth.assert({ entries: [{ repo: REPO, pr, sha }], exp });
  if (tamper) {
    const sig = Buffer.from(g.signature, 'base64url');
    sig[0] ^= 0xff;
    g.signature = sig.toString('base64url');
  }
  return {
    id,
    created_at: APPROVED_AT,
    user: { login: 'sdlc-grant-relay[bot]', type: 'Bot' },
    performed_via_github_app: { id: 6317207 },
    body: `Grant from James (passkey)\n\n<!-- ${encodeGrant(g)} -->`,
  };
}

function makeNativeApi({
  pr = makePr(),
  secondPr = null,
  comments = [],
  files = [{ filename: 'docs/notes.md', status: 'modified' }],
  openPrs = null,
  contractGateRuns = [],
} = {}) {
  const calls = [];
  let prReads = 0;
  const api = async (path, method = 'GET') => {
    calls.push({ path, method });
    if (method !== 'GET') throw new Error(`Native grant job must not call ${method} ${path}`);
    if (path.endsWith(`/pulls/${pr.number}`)) return prReads++ === 0 ? pr : (secondPr ?? pr);
    if (path === `/repos/${REPO}`) return { default_branch: 'main' };
    if (path.includes('/contents/.sdlc/protected-paths')) return MOCK_PROTECTED_PATHS_B64;
    if (path.includes(`/issues/${pr.number}/comments`)) return comments;
    if (path.includes(`/pulls/${pr.number}/files`)) return files;
    if (path.includes('/pulls?state=open')) return openPrs ?? [pr];
    if (path.includes('/check-runs?')) return { check_runs: contractGateRuns };
    throw new Error(`Unexpected GET ${path}`);
  };
  return { api, calls };
}

describe('REQ-GNATIVE-5: native grant-valid job passkey, head-bound, and race checks', () => {
  it('REQ-GNATIVE-5 accepts valid live passkey grant on opened and reopened events using GET-only', async () => {
    const auth = makeAuthenticator();
    const pr = makePr();
    for (const action of ['opened', 'reopened']) {
      const f = makeNativeApi({ pr, comments: [signPasskeyComment(auth)] });
      await runNativeGrantJob({ action, pull_request: pr }, f.api, { credential: auth.credential });
      expect(f.calls.every(c => c.method === 'GET')).toBe(true);
      expect(f.calls.filter(c => c.path.endsWith('/pulls/7'))).toHaveLength(2);
    }
  });

  it('REQ-GNATIVE-5 fails closed on missing, wrong-head, expired, tampered, and missing-credential grants', async () => {
    const auth = makeAuthenticator();
    const pr = makePr();
    const cases = [
      ['missing', [], auth.credential],
      ['wrong-head', [signPasskeyComment(auth, { sha: OTHER_HEAD })], auth.credential],
      ['expired', [signPasskeyComment(auth, { exp: PAST })], auth.credential],
      ['tampered', [signPasskeyComment(auth, { tamper: true })], auth.credential],
      ['no-credential', [signPasskeyComment(auth)], null],
    ];
    for (const [label, comments, credential] of cases) {
      const f = makeNativeApi({ pr, comments });
      await expect(
        runNativeGrantJob({ action: 'opened', pull_request: pr }, f.api, { credential }),
        `expected failure for ${label}`,
      ).rejects.toThrow();
    }
  });

  it('REQ-GNATIVE-5 fails closed on superseded event head, shared head, and mid-run PR mutation', async () => {
    const auth = makeAuthenticator();
    const pr = makePr();
    const comments = [signPasskeyComment(auth)];

    // Superseded event head
    await expect(
      runNativeGrantJob(
        { action: 'opened', pull_request: makePr({ sha: OTHER_HEAD }) },
        makeNativeApi({ pr, comments }).api,
        { credential: auth.credential },
      ),
    ).rejects.toThrow();

    // Shared head across two open PRs
    await expect(
      runNativeGrantJob(
        { action: 'opened', pull_request: pr },
        makeNativeApi({ pr, comments, openPrs: [pr, makePr({ number: 8 })] }).api,
        { credential: auth.credential },
      ),
    ).rejects.toThrow();

    // Head moved mid-validation
    await expect(
      runNativeGrantJob(
        { action: 'opened', pull_request: pr },
        makeNativeApi({ pr, secondPr: makePr({ sha: OTHER_HEAD }), comments }).api,
        { credential: auth.credential },
      ),
    ).rejects.toThrow();

    // changed_files mutated mid-validation
    await expect(
      runNativeGrantJob(
        { action: 'opened', pull_request: pr },
        makeNativeApi({ pr, secondPr: makePr({ changed_files: 2 }), comments }).api,
        { credential: auth.credential },
      ),
    ).rejects.toThrow();
  });
});

describe('REQ-GNATIVE-6: native grant-valid job passkey-only files, contract-gate-enrolled, and fork safety', () => {
  it('REQ-GNATIVE-6 passes normal sdlc-grant-v2 without exception grants and fails closed on 3000-file truncation', async () => {
    const auth = makeAuthenticator();
    const pr = makePr({ changed_files: 1 });
    const unlockedFiles = [{ filename: 'docs/notes.md', status: 'modified' }];

    // Passes with normal sdlc-grant-v2 and no exception grant
    const fPass = makeNativeApi({
      pr,
      comments: [signPasskeyComment(auth)],
      files: unlockedFiles,
    });
    await runNativeGrantJob({ action: 'opened', pull_request: pr }, fPass.api, { credential: auth.credential });

    // Fails closed when pr.changed_files > files.length (3000-file truncation guard)
    const truncPr = makePr({ changed_files: 3001 });
    await expect(
      runNativeGrantJob(
        { action: 'opened', pull_request: truncPr },
        makeNativeApi({ pr: truncPr, comments: [signPasskeyComment(auth)], files: [{ filename: 'docs/a.md' }] }).api,
        { credential: auth.credential },
      ),
    ).rejects.toThrow();
  });

  it('REQ-GNATIVE-6 enforces contract-gate-enrolled (app 15368) for enrolled PRs and fails closed for fork sdlc/ PRs', async () => {
    const auth = makeAuthenticator();
    const enrolledPr = makePr({ headRef: 'sdlc/JAM-394/native-job' });
    const comments = [signPasskeyComment(auth)];

    // Fails when contract-gate-enrolled is missing
    await expect(
      runNativeGrantJob(
        { action: 'opened', pull_request: enrolledPr },
        makeNativeApi({ pr: enrolledPr, comments, contractGateRuns: [] }).api,
        { credential: auth.credential },
      ),
    ).rejects.toThrow();

    // Fails when contract-gate-enrolled is failure or non-15368 app
    await expect(
      runNativeGrantJob(
        { action: 'opened', pull_request: enrolledPr },
        makeNativeApi({
          pr: enrolledPr,
          comments,
          contractGateRuns: [{ id: 1, name: CONTRACT_GATE_ENROLLED_CHECK, app: { id: 99999 }, status: 'completed', conclusion: 'success' }],
        }).api,
        { credential: auth.credential },
      ),
    ).rejects.toThrow();

    // Passes when contract-gate-enrolled (app 15368) is completed/success
    await runNativeGrantJob(
      { action: 'opened', pull_request: enrolledPr },
      makeNativeApi({
        pr: enrolledPr,
        comments,
        contractGateRuns: [{ id: 2, name: CONTRACT_GATE_ENROLLED_CHECK, app: { id: 15368 }, status: 'completed', conclusion: 'success' }],
      }).api,
      { credential: auth.credential },
    );

    // Fork PR on sdlc/ branch is classified enrolled and fails closed without contract-gate-enrolled
    const forkPr = makePr({ headRef: 'sdlc/JAM-394/fork-attempt', headRepo: 'outsider/agent-tools' });
    await expect(
      runNativeGrantJob(
        { action: 'opened', pull_request: forkPr },
        makeNativeApi({ pr: forkPr, comments, contractGateRuns: [] }).api,
        { credential: auth.credential },
      ),
    ).rejects.toThrow();
  });
});

describe('REQ-GNATIVE-7: rerun-only grant-valid.yml runtime and bin/merge-pr.mjs native job compatibility', () => {
  function makeRecheckWorld(spec) {
    const posts = [];
    const prs = spec.map(s => makePr({ number: s.pr, sha: s.sha ?? String(s.pr).padStart(2, '0').repeat(20) }));
    const api = async (path, method = 'GET') => {
      if (method === 'POST') {
        posts.push(path);
        return null;
      }
      if (path.includes('/pulls?')) return prs;
      if (path === `/repos/${REPO}`) return { default_branch: 'main' };
      if (path.includes('/contents/.sdlc/protected-paths')) return MOCK_PROTECTED_PATHS_B64;
      if (/\/pulls\/\d+\/files/.test(path)) return [{ filename: 'docs/notes.md', status: 'modified' }];
      let m;
      if ((m = path.match(/\/pulls\/(\d+)$/))) return prs.find(p => p.number === Number(m[1]));
      if ((m = path.match(/\/issues\/(\d+)\/comments/))) {
        const s = spec.find(x => x.pr === Number(m[1]));
        return s?.comments ?? [];
      }
      if ((m = path.match(/\/actions\/workflows\/self-gate\.yml\/runs\?(.*)$/))) {
        const q = new URLSearchParams(m[1]);
        const head = q.get('head_sha');
        const out = [];
        for (const s of spec) {
          const sSha = s.sha ?? String(s.pr).padStart(2, '0').repeat(20);
          if (sSha !== head) continue;
          out.push({
            id: s.run ?? s.pr * 10,
            event: 'pull_request',
            head_sha: sSha,
            path: '.github/workflows/self-gate.yml',
            status: s.runStatus ?? 'completed',
            pull_requests: [], // Intentionally empty — GitHub often omits pull_requests
          });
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
      throw new Error(`Unexpected request ${method} ${path}`);
    };
    return { api, posts, jobFor: pr => `/repos/${REPO}/actions/jobs/${pr * 10 + 2}/rerun` };
  }

  it('REQ-GNATIVE-7 reruns only failed/cancelled native grant jobs, never success/in_progress, and isolates sweep errors', async () => {
    const auth = makeAuthenticator();
    const shaFor = pr => String(pr).padStart(2, '0').repeat(20);
    const w = makeRecheckWorld([
      { pr: 11, conclusion: 'failure', comments: [signPasskeyComment(auth, { pr: 11, sha: shaFor(11) })] },
      { pr: 12, conclusion: 'cancelled', comments: [signPasskeyComment(auth, { pr: 12, sha: shaFor(12) })] },
      { pr: 13, conclusion: 'success', comments: [signPasskeyComment(auth, { pr: 13, sha: shaFor(13) })] },
      { pr: 14, conclusion: 'failure', jobStatus: 'in_progress', comments: [signPasskeyComment(auth, { pr: 14, sha: shaFor(14) })] },
      { pr: 15, conclusion: 'none', comments: [] },
      { pr: 16, conclusion: 'failure', duplicate: true, comments: [signPasskeyComment(auth, { pr: 16, sha: shaFor(16) })] },
    ]);
    await expect(runRecheckJob({}, 'schedule', w.api, { credential: auth.credential })).rejects.toThrow(/exactly one native grant job/i);
    expect(w.posts.sort()).toEqual([w.jobFor(11), w.jobFor(12)].sort());

    // Ignores run_attempt > 1 (no feedback loop) and non-PR comments
    const w2 = makeRecheckWorld([{ pr: 11, conclusion: 'failure', comments: [signPasskeyComment(auth, { pr: 11, sha: shaFor(11) })] }]);
    await runRecheckJob({ workflow_run: { run_attempt: 2 } }, 'workflow_run', w2.api, { credential: auth.credential });
    await runRecheckJob({ issue: { number: 11 } }, 'issue_comment', w2.api, { credential: auth.credential });
    expect(w2.posts).toEqual([]);
  });

  it('REQ-GNATIVE-7 bin-merge-pr.patch accepts native Actions job runs and legacy runs while rejecting spoofed runs', async () => {
    const mod = await loadPatchedMergePr();
    const nativeRun = {
      id: 901,
      name: 'sdlc / grant-valid',
      app: { id: 15368 },
      external_id: '123e4567-e89b-12d3-a456-426614174000',
      html_url: `https://github.com/${REPO}/actions/runs/55555/job/901`,
    };
    const legacyRun = {
      id: 902,
      name: 'sdlc / grant-valid',
      app: { id: 15368 },
      external_id: `grant-valid:7:${HEAD}`,
      html_url: `https://github.com/${REPO}/runs/902`,
    };
    const spoofedBadExt = {
      id: 903,
      name: 'sdlc / grant-valid',
      app: { id: 15368 },
      external_id: 'spoofed-external-id',
      html_url: `https://github.com/${REPO}/runs/903`,
    };
    const spoofedUuidOnSyntheticUrl = {
      id: 904,
      name: 'sdlc / grant-valid',
      app: { id: 15368 },
      external_id: '123e4567-e89b-12d3-a456-426614174000',
      html_url: `https://github.com/${REPO}/runs/904`,
    };

    expect(mod.hasCompetingGrantRuns([nativeRun], 7, HEAD)).toBeNull();
    expect(mod.hasCompetingGrantRuns([nativeRun, legacyRun], 7, HEAD)).toBeNull();
    expect(mod.hasCompetingGrantRuns([spoofedBadExt], 7, HEAD)).toMatch(/competing/i);
    expect(mod.hasCompetingGrantRuns([spoofedUuidOnSyntheticUrl], 7, HEAD)).toMatch(/competing/i);
  });
});
