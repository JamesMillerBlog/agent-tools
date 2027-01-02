import { execFileSync } from 'node:child_process';
import { sign } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { parseDocument } from 'yaml';
import { makeAuthenticator, b64u, sha256 } from './fixtures/soft-authenticator.js';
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
import * as mergePr from '../bin/merge-pr.mjs';
import { classifyEnrollment, CONTRACT_GATE_ENROLLED_CHECK } from '../src/lib/contract-binding.js';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const PATCH_DIR = join(REPO_ROOT, 'patches/grant-waiting-poll');
const WORKFLOW_PATCH = join(PATCH_DIR, 'agent-tools-workflows.patch');
const README_PATH = join(PATCH_DIR, 'README.md');

const REPO = 'JamesMillerBlog/agent-tools';
const HEAD = 'a'.repeat(40);
const OTHER_HEAD = 'b'.repeat(40);
const BASE_NOW = Date.parse('2026-12-24T10:00:00.000Z');
const FUTURE = new Date(BASE_NOW + 12 * 3600_000).toISOString();
const PAST = new Date(BASE_NOW - 2 * 3600_000).toISOString();
const APPROVED_AT = new Date(BASE_NOW - 60_000).toISOString();

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
const cleanups = [];
let cachedWfDir = null;

afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

function parseYamlFile(path) {
  const doc = parseDocument(readFileSync(path, 'utf8'), { uniqueKeys: true });
  expect(doc.errors, `YAML parse errors in ${path}`).toEqual([]);
  return doc.toJS();
}

function expectedImage() {
  const lock = readFileSync(join(REPO_ROOT, 'image.lock'), 'utf8');
  const m = lock.match(/^digest:\s*(sha256:[a-f0-9]{64})$/m);
  if (!m) throw new Error('Could not read digest from image.lock');
  return `ghcr.io/jamesmillerblog/agent-tools/sdlc@${m[1]}`;
}

function getPatchedWorkflowRoot() {
  if (cachedWfDir) return cachedWfDir;
  const liveSelf = parseYamlFile(join(REPO_ROOT, '.github/workflows/self-gate.yml'));
  const alreadyLanded = liveSelf?.jobs?.['grant-valid']?.['timeout-minutes'] === 360;
  if (alreadyLanded) {
    cachedWfDir = REPO_ROOT;
    return cachedWfDir;
  }
  if (!existsSync(WORKFLOW_PATCH)) {
    throw new Error(`Missing required admin workflow patch: ${WORKFLOW_PATCH}`);
  }
  const dir = mkdtempSync(join(tmpdir(), 'grant-waiting-poll-wf-'));
  cleanups.push(dir);
  cpSync(join(REPO_ROOT, '.github'), join(dir, '.github'), { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['apply', '--check', WORKFLOW_PATCH], { cwd: dir });
  execFileSync('git', ['apply', WORKFLOW_PATCH], { cwd: dir });
  cachedWfDir = dir;
  return cachedWfDir;
}

function evalCond(text, github) {
  const body = text.replace(/^\$\{\{\s*|\s*\}\}$/g, '');
  return Function('github', 'contains', `return Boolean(${body});`)(
    github,
    (s, t) => String(s ?? '').toLowerCase().includes(String(t).toLowerCase()),
  );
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

function makeFakeDate(getNow) {
  return class FakeDate extends Date {
    constructor(...args) {
      super(...(args.length === 0 ? [getNow()] : args));
    }
    static now() {
      return getNow();
    }
    static parse(str) {
      return Date.parse(str);
    }
    static UTC(...args) {
      return Date.UTC(...args);
    }
  };
}

async function runNativePollingJob(
  event,
  api,
  {
    credential,
    kind = 'pull_request',
    repo = REPO,
    startMs = BASE_NOW,
    envExtra = {},
    loadCredentialFn = null,
    maxSleeps = 1000,
  } = {},
) {
  const dir = getPatchedWorkflowRoot();
  const selfGate = parseYamlFile(join(dir, '.github/workflows/self-gate.yml'));
  const code = extractInlineScript(selfGate.jobs['grant-valid']);

  let nowMs = startMs;
  const sleeps = [];
  const logs = [];
  const errors = [];
  const summaries = [];
  let credLoads = 0;

  const fakeSetTimeout = (cb, ms = 0) => {
    const delay = Number(ms) || 0;
    sleeps.push(delay);
    if (sleeps.length > maxSleeps) {
      throw new Error(`Poll loop exceeded safety cap (${maxSleeps} sleeps)`);
    }
    nowMs += delay;
    cb();
    return sleeps.length;
  };

  const FakeDate = makeFakeDate(() => nowMs);
  const loader = loadCredentialFn ?? (async () => {
    credLoads++;
    return { credential };
  });

  const fn = new AsyncFunction(
    'process',
    'readFileSync',
    'appendFileSync',
    'writeFileSync',
    'console',
    'setTimeout',
    'Date',
    'githubClient',
    'loadCredential',
    'paginated',
    'evaluatePasskeyGrant',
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
    GITHUB_STEP_SUMMARY: 'step-summary.md',
    ...envExtra,
  };

  let exitCode = 0;
  const exitSentinel = Symbol('exit');
  try {
    await fn(
      {
        env,
        exit: codeNum => {
          exitCode = Number(codeNum) || 0;
          throw exitSentinel;
        },
      },
      () => JSON.stringify(event),
      (_p, text) => { summaries.push(String(text)); },
      (_p, text) => { summaries.push(String(text)); },
      {
        log: (...args) => logs.push(args.map(String).join(' ')),
        warn: (...args) => logs.push(args.map(String).join(' ')),
        error: (...args) => errors.push(args.map(String).join(' ')),
      },
      fakeSetTimeout,
      FakeDate,
      () => api,
      loader,
      paginated,
      evaluatePasskeyGrant,
      checkContractGateEnrolled,
      grantValidMod.enforceRestrictedGrant,
      classifyEnrollment,
      MAX_COMMENT_PAGES,
      MAX_FILE_PAGES,
      MAX_PR_FILES,
    );
  } catch (err) {
    if (err !== exitSentinel) {
      return {
        exitCode: 1,
        threw: err,
        sleeps,
        elapsedMs: nowMs - startMs,
        logs,
        errors,
        summaries,
        credLoads,
      };
    }
  }

  return {
    exitCode,
    threw: null,
    sleeps,
    elapsedMs: nowMs - startMs,
    logs,
    errors,
    summaries,
    credLoads,
  };
}

async function runRecheckJob(event, kind, api, { credential, repo = REPO, nowMs = BASE_NOW } = {}) {
  const dir = getPatchedWorkflowRoot();
  const wf = parseYamlFile(join(dir, '.github/workflows/grant-valid.yml'));
  const code = extractInlineScript(wf.jobs.recheck);
  const logs = [];
  const errors = [];
  const FakeDate = makeFakeDate(() => nowMs);
  const fn = new AsyncFunction(
    'process',
    'readFileSync',
    'console',
    'Date',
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
  const exitSentinel = Symbol('exit');
  try {
    await fn(
      {
        env,
        exit: codeNum => {
          if (codeNum) throw new Error(`exit ${codeNum}`);
          throw exitSentinel;
        },
      },
      () => JSON.stringify(event),
      {
        log: (...args) => logs.push(args.map(String).join(' ')),
        error: (...args) => errors.push(args.map(String).join(' ')),
      },
      FakeDate,
      () => api,
      async () => ({ credential }),
      paginated,
      evaluatePasskeyGrant,
      grantValidMod.enforceRestrictedGrant,
      MAX_COMMENT_PAGES,
    );
  } catch (err) {
    if (err !== exitSentinel) throw err;
  }
  return { logs, errors };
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

describe('REQ-GPOLL-1: workflow patch configures 360m polling native job with read-only permissions and per-PR concurrency', () => {
  it('REQ-GPOLL-1 applies patch cleanly and configures timeout-minutes 360, read-only permissions, pinned image, and no checkout', () => {
    const dir = getPatchedWorkflowRoot();
    const selfGate = parseYamlFile(join(dir, '.github/workflows/self-gate.yml'));

    expect(Object.keys(selfGate.on)).toEqual(['pull_request']);
    expect(selfGate.on.pull_request.types).toEqual(['opened', 'synchronize', 'reopened', 'edited']);
    expect(selfGate.permissions).toEqual({
      contents: 'read',
      packages: 'read',
      'pull-requests': 'read',
    });

    const job = selfGate.jobs?.['grant-valid'];
    expect(job).toBeTruthy();
    expect(job.name).toBe('sdlc / grant-valid');
    expect(job['timeout-minutes']).toBe(360);
    expect(job.if).toBeUndefined();
    expect(job.needs).toBeUndefined();
    expect(job['continue-on-error']).toBeUndefined();
    expect(job.permissions).toEqual({
      contents: 'read',
      packages: 'read',
      'pull-requests': 'read',
    });
    expect(job.container?.image).toBe(expectedImage());
    expect(job.steps.every(step => !step.uses)).toBe(true);

    const run = job.steps.map(s => s.run ?? '').join('\n');
    expect(run).toContain("'/opt/agent-tools/bin/grant-valid.mjs'");
    expect(run).not.toMatch(/check-runs|checkPullRequest|actions\/checkout|\bnpm\s/);

    const cancel = selfGate.concurrency?.['cancel-in-progress'];
    expect(selfGate.concurrency?.group).toContain('github.event.pull_request.number');
    expect(evalCond(cancel, { event: { action: 'synchronize' }, run_attempt: 1 })).toBe(true);
    expect(evalCond(cancel, { event: { action: 'synchronize' }, run_attempt: 2 })).toBe(false);
    expect(evalCond(cancel, { event: { action: 'edited' }, run_attempt: 1 })).toBe(false);
    expect(evalCond(cancel, { event: { action: 'reopened' }, run_attempt: 1 })).toBe(false);
  });
});

describe('REQ-GPOLL-2: polling loop waits at 30s intervals via GET-only calls and succeeds when valid grant arrives', () => {
  it('REQ-GPOLL-2 polls every 30s on missing or older-head grant, caches credential, logs waiting, and exits 0 on valid grant', async () => {
    const auth = makeAuthenticator();
    const pr = makePr();
    const calls = [];
    let commentReads = 0;

    const api = async (path, method = 'GET') => {
      calls.push({ path, method });
      if (method !== 'GET') throw new Error(`Forbidden ${method} ${path}`);
      if (path.endsWith(`/pulls/${pr.number}`)) return pr;
      if (path === `/repos/${REPO}`) return { default_branch: 'main' };
      if (path.includes('/contents/.sdlc/protected-paths')) return MOCK_PROTECTED_PATHS_B64;
      if (path.includes(`/issues/${pr.number}/comments`)) {
        commentReads++;
        if (commentReads === 1) return [];
        if (commentReads === 2) return [signPasskeyComment(auth, { id: 9, sha: OTHER_HEAD })];
        return [signPasskeyComment(auth, { id: 10, sha: HEAD })];
      }
      if (path.includes(`/pulls/${pr.number}/files`)) return [{ filename: 'docs/notes.md', status: 'modified' }];
      if (path.includes('/pulls?state=open')) return [pr];
      throw new Error(`Unexpected GET ${path}`);
    };

    const res = await runNativePollingJob({ action: 'opened', pull_request: pr }, api, { credential: auth.credential });
    expect(res.exitCode, `errors=${res.errors.join('; ')} threw=${res.threw}`).toBe(0);
    expect(res.sleeps).toEqual([30_000, 30_000]);
    expect(res.credLoads).toBe(1);
    expect(calls.every(c => c.method === 'GET')).toBe(true);
    expect(res.logs.join('\n')).toMatch(/waiting for grant/i);
  });
});

describe('REQ-GPOLL-3: polling loop enforces all fail-closed verifier invariants', () => {
  it('REQ-GPOLL-3 enforces 3000-file truncation, contract-gate-enrolled (app 15368), ambiguity, and mid-run mutation/expiry', async () => {
    const auth = makeAuthenticator();

    // 1. 3000-file truncation fails closed (never exits 0)
    {
      const pr = makePr({ changed_files: 3001 });
      const api = async path => {
        if (path.endsWith('/pulls/7')) return pr;
        if (path === `/repos/${REPO}`) return { default_branch: 'main' };
        if (path.includes('/contents/.sdlc/protected-paths')) return MOCK_PROTECTED_PATHS_B64;
        if (path.includes('/issues/7/comments')) return [signPasskeyComment(auth)];
        if (path.includes('/pulls/7/files')) return [{ filename: 'docs/a.md', status: 'modified' }];
        if (path.includes('/pulls?state=open')) return [pr];
        throw new Error(`Unexpected ${path}`);
      };
      const res = await runNativePollingJob({ action: 'opened', pull_request: pr }, api, { credential: auth.credential });
      expect(res.exitCode).toBe(1);
      expect(res.sleeps).toEqual([]);
    }

    // 3. Enrolled PR waits for contract-gate-enrolled (app 15368) and rejects spoofed app ID
    {
      const pr = makePr({ headRef: 'sdlc/JAM-415/test' });
      let checkReads = 0;
      const api = async path => {
        if (path.endsWith('/pulls/7')) return pr;
        if (path === `/repos/${REPO}`) return { default_branch: 'main' };
        if (path.includes('/contents/.sdlc/protected-paths')) return MOCK_PROTECTED_PATHS_B64;
        if (path.includes('/issues/7/comments')) return [signPasskeyComment(auth)];
        if (path.includes('/pulls/7/files')) return [{ filename: 'docs/a.md', status: 'modified' }];
        if (path.includes('/pulls?state=open')) return [pr];
        if (path.includes('/check-runs?')) {
          checkReads++;
          return checkReads === 1
            ? { check_runs: [{ id: 1, name: CONTRACT_GATE_ENROLLED_CHECK, app: { id: 99999 }, status: 'completed', conclusion: 'success' }] }
            : { check_runs: [{ id: 2, name: CONTRACT_GATE_ENROLLED_CHECK, app: { id: 15368 }, status: 'completed', conclusion: 'success' }] };
        }
        throw new Error(`Unexpected ${path}`);
      };
      const res = await runNativePollingJob({ action: 'opened', pull_request: pr }, api, { credential: auth.credential });
      expect(res.exitCode).toBe(0);
      expect(res.sleeps).toEqual([30_000]);
    }

    // 4. Shared head across two open PRs fails fast
    {
      const pr = makePr();
      const api = async path => {
        if (path.endsWith('/pulls/7')) return pr;
        if (path === `/repos/${REPO}`) return { default_branch: 'main' };
        if (path.includes('/contents/.sdlc/protected-paths')) return MOCK_PROTECTED_PATHS_B64;
        if (path.includes('/issues/7/comments')) return [signPasskeyComment(auth)];
        if (path.includes('/pulls/7/files')) return [{ filename: 'docs/a.md', status: 'modified' }];
        if (path.includes('/pulls?state=open')) return [pr, makePr({ number: 8 })];
        throw new Error(`Unexpected ${path}`);
      };
      const res = await runNativePollingJob({ action: 'opened', pull_request: pr }, api, { credential: auth.credential });
      expect(res.exitCode).toBe(1);
      expect(res.sleeps).toEqual([]);
    }

    // 5. Head changing mid-validation fails fast
    {
      const pr = makePr();
      let prReads = 0;
      const api = async path => {
        if (path.endsWith('/pulls/7')) return prReads++ === 0 ? pr : makePr({ sha: OTHER_HEAD });
        if (path === `/repos/${REPO}`) return { default_branch: 'main' };
        if (path.includes('/contents/.sdlc/protected-paths')) return MOCK_PROTECTED_PATHS_B64;
        if (path.includes('/issues/7/comments')) return [signPasskeyComment(auth)];
        if (path.includes('/pulls/7/files')) return [{ filename: 'docs/a.md', status: 'modified' }];
        if (path.includes('/pulls?state=open')) return [pr];
        throw new Error(`Unexpected ${path}`);
      };
      const res = await runNativePollingJob({ action: 'opened', pull_request: pr }, api, { credential: auth.credential });
      expect(res.exitCode).toBe(1);
      expect(res.sleeps).toEqual([]);
    }
  });
});

describe('REQ-GPOLL-4: fail-fast on terminal errors and clean timeout exit at ~6h cap', () => {
  it('REQ-GPOLL-4 fails fast without sleeping on superseded head, closed PR, expired grant, tampered grant, or missing credential', async () => {
    const auth = makeAuthenticator();
    const pr = makePr();
    const cases = [
      ['superseded-head', makePr({ sha: OTHER_HEAD }), pr, [signPasskeyComment(auth)], auth.credential],
      ['closed-pr', pr, makePr({ state: 'closed' }), [], auth.credential],
      ['wrong-base', pr, makePr({ baseRef: 'develop' }), [], auth.credential],
      ['expired-grant', pr, pr, [signPasskeyComment(auth, { exp: PAST })], auth.credential],
      ['tampered-grant', pr, pr, [signPasskeyComment(auth, { tamper: true })], auth.credential],
      ['missing-credential', pr, pr, [], null],
    ];

    for (const [label, eventPr, livePr, comments, credential] of cases) {
      const api = async path => {
        if (path.endsWith(`/pulls/${livePr.number}`)) return livePr;
        if (path.includes(`/issues/${livePr.number}/comments`)) return comments;
        throw new Error(`Unexpected ${path}`);
      };
      const res = await runNativePollingJob({ action: 'opened', pull_request: eventPr }, api, { credential });
      expect(res.exitCode, `${label} must exit 1`).toBe(1);
      expect(res.sleeps, `${label} must fail fast without sleeping`).toEqual([]);
    }
  });

  it('REQ-GPOLL-4 polls until the ~6h cap (355-360 min) when ungranted, then exits 1 with a clear timeout message', async () => {
    const auth = makeAuthenticator();
    const pr = makePr();
    const api = async path => {
      if (path.endsWith('/pulls/7')) return pr;
      if (path.includes('/issues/7/comments')) return [];
      throw new Error(`Unexpected ${path}`);
    };
    const res = await runNativePollingJob({ action: 'opened', pull_request: pr }, api, {
      credential: auth.credential,
      maxSleeps: 800,
    });
    expect(res.exitCode).toBe(1);
    expect(res.sleeps.length).toBeGreaterThanOrEqual(700);
    expect(res.sleeps.every(ms => ms === 30_000)).toBe(true);
    expect(res.elapsedMs).toBeGreaterThanOrEqual(350 * 60_000);
    expect(res.elapsedMs).toBeLessThanOrEqual(360 * 60_000);
    expect([...res.errors, ...res.logs, ...res.summaries].join('\n')).toMatch(/timed out|timeout|6\s*h|355|360/i);
  });
});

describe('REQ-GPOLL-5: grant-valid.yml stays rerun-only and gates reruns on a verified grant', () => {
  it('REQ-GPOLL-5 keeps zero checks: write, skips in_progress/ungranted/junk-comment PRs, and reruns only when a valid grant exists', async () => {
    const dir = getPatchedWorkflowRoot();
    const wfDir = join(dir, '.github/workflows');
    for (const file of readdirSync(wfDir).filter(f => /\.(ya?ml)$/.test(f))) {
      const doc = parseYamlFile(join(wfDir, file));
      expect(doc.permissions?.checks, `${file} must not request checks: write`).not.toBe('write');
      for (const job of Object.values(doc.jobs ?? {})) {
        expect(job?.permissions?.checks, `${file} job must not request checks: write`).not.toBe('write');
      }
    }

    const grantWf = parseYamlFile(join(wfDir, 'grant-valid.yml'));
    expect(grantWf.permissions).toEqual({
      contents: 'read',
      packages: 'read',
      'pull-requests': 'read',
      actions: 'write',
    });
    const runText = grantWf.jobs.recheck.steps[0].run;
    expect(runText).not.toMatch(/check-runs|checkPullRequest|comment\.body|\$\{\{.*github\.event/);

    const auth = makeAuthenticator();
    const shaFor = n => String(n).padStart(2, '0').repeat(20);
    const specs = [
      { pr: 11, conclusion: 'failure', comments: [signPasskeyComment(auth, { pr: 11, sha: shaFor(11) })] }, // valid grant -> rerun
      { pr: 12, conclusion: 'failure', comments: [] }, // timed out, still ungranted -> NO rerun
      { pr: 13, conclusion: 'failure', comments: [signPasskeyComment(auth, { pr: 13, sha: shaFor(13), tamper: true })] }, // junk/tampered -> NO rerun
      { pr: 14, conclusion: 'failure', jobStatus: 'in_progress', runStatus: 'in_progress', comments: [signPasskeyComment(auth, { pr: 14, sha: shaFor(14) })] }, // still polling -> NO rerun
      { pr: 15, conclusion: 'success', comments: [signPasskeyComment(auth, { pr: 15, sha: shaFor(15) })] }, // already success -> NO rerun
    ];
    const prs = specs.map(s => makePr({ number: s.pr, sha: shaFor(s.pr) }));
    const posts = [];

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
      if ((m = path.match(/\/issues\/(\d+)\/comments/))) return specs.find(s => s.pr === Number(m[1])).comments;
      if ((m = path.match(/\/actions\/workflows\/self-gate\.yml\/runs\?(.*)$/))) {
        const head = new URLSearchParams(m[1]).get('head_sha');
        const s = specs.find(x => shaFor(x.pr) === head);
        return {
          workflow_runs: s
            ? [{ id: s.pr * 10, event: 'pull_request', head_sha: head, path: '.github/workflows/self-gate.yml', status: s.runStatus ?? 'completed', pull_requests: [] }]
            : [],
        };
      }
      if ((m = path.match(/\/actions\/runs\/(\d+)\/jobs\?/))) {
        const s = specs.find(x => x.pr * 10 === Number(m[1]));
        return {
          jobs: [{ id: s.pr * 10 + 2, name: 'sdlc / grant-valid', status: s.jobStatus ?? 'completed', conclusion: s.conclusion }],
        };
      }
      throw new Error(`Unexpected ${method} ${path}`);
    };

    await runRecheckJob({}, 'schedule', api, { credential: auth.credential });
    expect(posts).toEqual([`/repos/${REPO}/actions/jobs/112/rerun`]);
  });
});

describe('REQ-GPOLL-6: merge-pr.mjs compatibility with in_progress native polling job', () => {
  it('REQ-GPOLL-6 accepts in_progress native polling job in hasCompetingGrantRuns, rejects spoofed runs, and exits 1 while in_progress', async () => {
    const dir = getPatchedWorkflowRoot();
    const selfGate = parseYamlFile(join(dir, '.github/workflows/self-gate.yml'));
    expect(selfGate.jobs['grant-valid'].name).toBe(mergePr.CONTEXT);

    const nativePollingRun = {
      id: 901,
      name: mergePr.CONTEXT,
      status: 'in_progress',
      conclusion: null,
      app: { id: 15368 },
      external_id: '123e4567-e89b-12d3-a456-426614174000',
      html_url: `https://github.com/${REPO}/actions/runs/55555/job/901`,
      output: { title: '', summary: '' },
    };
    const spoofedRun = {
      id: 902,
      name: mergePr.CONTEXT,
      status: 'completed',
      conclusion: 'success',
      app: { id: 15368 },
      external_id: '123e4567-e89b-12d3-a456-426614174000',
      html_url: `https://github.com/${REPO}/runs/902`,
    };

    expect(mergePr.hasCompetingGrantRuns([nativePollingRun], 7, HEAD)).toBeNull();
    expect(mergePr.hasCompetingGrantRuns([spoofedRun], 7, HEAD)).toMatch(/competing/i);

    const prObj = {
      state: 'OPEN',
      isDraft: false,
      body: '## Summary\nValid summary text here.\n\n## Verification\nRan npm test exit 0.\n\n## Risks\nNone: test only.',
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'BLOCKED',
      headRefOid: HEAD,
      baseRefName: 'main',
      baseRefOid: OTHER_HEAD,
      reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
      commits: {
        nodes: [{
          commit: {
            oid: HEAD,
            statusCheckRollup: {
              contexts: {
                nodes: [{
                  __typename: 'CheckRun',
                  name: mergePr.CONTEXT,
                  status: 'IN_PROGRESS',
                  conclusion: null,
                  startedAt: '2026-12-24T10:00:00Z',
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
    const calls = [];
    const sleeps = [];
    const stderr = [];
    const gh = async args => {
      calls.push(args);
      const joined = args.join(' ');
      if (args[1] === 'graphql') return { code: 0, stdout: JSON.stringify({ data: { repository: { pullRequest: prObj } } }), stderr: '' };
      if (joined.includes('/check-runs?')) return { code: 0, stdout: JSON.stringify({ check_runs: [nativePollingRun] }), stderr: '' };
      if (joined.includes('/compare/')) return { code: 0, stdout: JSON.stringify({ status: 'ahead', behind_by: 0 }), stderr: '' };
      return { code: 0, stdout: '[]', stderr: '' };
    };
    const code = await mergePr.main([REPO, '7', '--timeout', '300', '--interval', '10'], {
      gh,
      now: () => BASE_NOW,
      sleep: async s => sleeps.push(s),
      out: () => {},
      err: s => stderr.push(s),
    });
    expect(code).toBe(1);
    expect(sleeps).toEqual([]);
    expect(calls.some(a => a[0] === 'pr' && a[1] === 'merge')).toBe(false);
    expect(calls.some(a => a[0] === 'workflow' && a[1] === 'run')).toBe(false);
    expect(stderr.join('\n')).toMatch(/waiting for grant|in_progress/i);
  });
});

describe('REQ-GPOLL-7: admin patch bundle README documents apply, rollback, cost, and throwaway-PR acceptance', () => {
  it('REQ-GPOLL-7 provides patches/grant-waiting-poll/README.md with apply, rollback, runner-minute cost, and throwaway acceptance', () => {
    expect(existsSync(README_PATH), `Missing ${README_PATH}`).toBe(true);
    const readme = readFileSync(README_PATH, 'utf8');
    expect(readme).toContain('agent-tools-workflows.patch');
    expect(readme).toContain('git apply --check');
    expect(readme).toContain('git apply');
    expect(readme).toMatch(/rollback|revert/i);
    expect(readme).toMatch(/runner.?minute|360|355/i);
    expect(readme).toMatch(/rate.?limit|1,?000|240/i);
    expect(readme).toMatch(/throwaway/i);
    expect(readme).toContain('CLEAN');
  });
});
