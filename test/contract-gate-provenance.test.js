import { execFileSync } from 'node:child_process';
import { createHash, sign } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { makeAuthenticator, b64u, sha256 } from './fixtures/soft-authenticator.js';
import { run as runCiCommand } from '../src/commands/ci.js';
import {
  tryContractAsGrant,
  enforceRestrictedGrant,
} from '../bin/grant-valid.mjs';
import {
  verifiedContractGrantExists,
  verifiedRestrictedGrantExists,
} from '../bin/merge-pr.mjs';
import * as contractAsGrant from '../src/lib/contract-as-grant.js';
import { CONTRACT_GATE_ENROLLED_CHECK } from '../src/lib/contract-binding.js';
import { contractGrantPayload } from '../src/lib/contract-format.js';
import { encodeContractGrant } from '../src/lib/contract-grant.js';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const REPO = 'JamesMillerBlog/agent-tools';
const TICKET = 'JAM-470';
const PR_NUM = 216;
const LEDGER_ISSUE = 99;
const BASE_SHA = 'b'.repeat(40);
const HEAD_SHA = 'a'.repeat(40);
const OTHER_HEAD_SHA = 'e'.repeat(40);
const BLOB_A = '1'.repeat(40);
const BLOB_B = '2'.repeat(40);
const CONTRACT_HASH = 'c'.repeat(64);
const PLANNER_TEST_PATH = 'test/sample-planner.test.js';
const PLANNER_TEST_BYTES = Buffer.from(
  'import { describe, expect, it } from "vitest";\ndescribe("p", () => it("ok", () => expect(true).toBe(true)));\n',
  'utf8',
);
const PLANNER_TEST_SHA = createHash('sha256').update(PLANNER_TEST_BYTES).digest('hex');
const PLANNER_TESTS = [{ path: PLANNER_TEST_PATH, sha256: PLANNER_TEST_SHA }];

const GENUINE_JOB_ID = 901;
const GENUINE_RUN_ID = 7001;
const FORGED_JOB_ID = 999;
const FORGED_RUN_ID = 7999;

const RESTRICTED_FILES = ['bin/grant-valid.mjs'];
const ALLOWED_FILES = ['bin/grant-valid.mjs', 'src/lib/contract-as-grant.js'];
const WIDENED_RESTRICTED_FILES = ['bin/grant-valid.mjs', 'bin/merge-pr.mjs'];
const WIDENED_ALLOWED_FILES = ['bin/grant-valid.mjs', 'bin/merge-pr.mjs', 'src/lib/contract-as-grant.js'];

const PROTECTED_PATHS_TEXT = [
  '.github/workflows/**',
  '.sdlc/**',
  'bin/grant-valid.mjs',
  'bin/merge-pr.mjs',
  'rules/grant-credential.json',
].join('\n');

const tempDirs = [];
afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

function timestamps() {
  const now = Date.now();
  return {
    now,
    approvedAt: new Date(now - 60_000).toISOString(),
    exp: new Date(now + 2 * 3600_000).toISOString(),
  };
}

function signWebAuthn(auth, challenge) {
  const authData = Buffer.concat([
    sha256(auth.credential.rpId),
    Buffer.from([0x05]),
    Buffer.alloc(4),
  ]);
  const cd = Buffer.from(
    JSON.stringify({
      type: 'webauthn.get',
      challenge,
      origin: auth.credential.origin,
    }),
    'utf8',
  );
  const signature = sign('sha256', Buffer.concat([authData, sha256(cd)]), auth.privateKey);
  return {
    credId: auth.credential.credentialId,
    authenticatorData: b64u(authData),
    clientDataJSON: b64u(cd),
    signature: b64u(signature),
  };
}

function signContractGrant(
  auth,
  {
    repo = REPO,
    ticket = TICKET,
    hash = CONTRACT_HASH,
    approvedAt,
    exp,
    mergeGrant = true,
    plannerTests = PLANNER_TESTS,
  } = {},
) {
  const ts = timestamps();
  const base = {
    kind: 'contract',
    repo,
    ticket,
    hash,
    approvedAt: approvedAt ?? ts.approvedAt,
    exp: exp ?? ts.exp,
    mergeGrant,
    plannerTests,
  };
  const challenge = sha256(Buffer.from(contractGrantPayload(base), 'utf8')).toString('base64url');
  const grant = { ...base, ...signWebAuthn(auth, challenge) };
  return { grant, line: encodeContractGrant(grant) };
}

function makeAnnotations({
  repo = REPO,
  ticket = TICKET,
  head = HEAD_SHA,
  hash = CONTRACT_HASH,
  allowedFiles = ALLOWED_FILES,
  restrictedFiles = RESTRICTED_FILES,
} = {}) {
  const lines = contractAsGrant.formatContractGateAnnotations({
    repo,
    ticket,
    head,
    hash,
    allowedFiles,
    restrictedFiles,
  });
  return lines.map((line) => {
    const m = /^::notice title=([^:]+)::([\s\S]+)$/.exec(line);
    if (!m) throw new Error(`unexpected annotation line: ${line}`);
    return { annotation_level: 'notice', title: m[1], message: m[2] };
  });
}

function b64File(content) {
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
  return { type: 'file', encoding: 'base64', content: buf.toString('base64') };
}

function makeCheckRun({
  id = GENUINE_JOB_ID,
  head = HEAD_SHA,
  runId = GENUINE_RUN_ID,
  detailsUrl,
  status = 'completed',
  conclusion = 'success',
  appId = 15368,
} = {}) {
  return {
    id,
    name: CONTRACT_GATE_ENROLLED_CHECK,
    head_sha: head,
    status,
    conclusion,
    app: { id: appId },
    details_url: detailsUrl ?? `https://github.com/${REPO}/actions/runs/${runId}/job/${id}`,
  };
}

function makeJob({
  id = GENUINE_JOB_ID,
  runId = GENUINE_RUN_ID,
  head = HEAD_SHA,
  repo = REPO,
  checkRunUrl,
  status = 'completed',
  conclusion = 'success',
  name = CONTRACT_GATE_ENROLLED_CHECK,
} = {}) {
  return {
    id,
    run_id: runId,
    name,
    head_sha: head,
    status,
    conclusion,
    check_run_url: checkRunUrl ?? `https://api.github.com/repos/${repo}/check-runs/${id}`,
  };
}

function makeWorkflowRun({
  id = GENUINE_RUN_ID,
  path = '.github/workflows/contract-gate.yml',
  event = 'pull_request_target',
  repo = REPO,
  head = HEAD_SHA,
  prNumber = PR_NUM,
  pullRequests,
} = {}) {
  return {
    id,
    path,
    event,
    head_sha: head,
    repository: { full_name: repo },
    pull_requests: pullRequests ?? [{ number: prNumber, head: { sha: head } }],
  };
}

function makeEnrolledPr({
  number = PR_NUM,
  sha = HEAD_SHA,
  ticket = TICKET,
  repo = REPO,
  changedFiles = 2,
} = {}) {
  return {
    number,
    state: 'open',
    changed_files: changedFiles,
    body: `## Summary\nProvenance check.\n\n## Verification\nRan vitest.\n\n## Risks\nLow.\n\nTicket: [${ticket}](https://linear.app/james-miller-home-lab/issue/${ticket})\n`,
    base: { ref: 'main', sha: BASE_SHA, repo: { full_name: repo } },
    head: { sha, ref: `sdlc/${ticket}/provenance`, repo: { full_name: repo } },
    user: { login: 'agent-sdlc-tools[bot]', type: 'Bot' },
  };
}

function makeGraphqlPr({
  number = PR_NUM,
  sha = HEAD_SHA,
  ticket = TICKET,
  repo = REPO,
  changedFiles = 2,
} = {}) {
  return {
    number,
    state: 'OPEN',
    changedFiles,
    body: `## Summary\nProvenance check.\n\n## Verification\nRan vitest.\n\n## Risks\nLow.\n\nTicket: [${ticket}](https://linear.app/james-miller-home-lab/issue/${ticket})\n`,
    headRefOid: sha,
    headRefName: `sdlc/${ticket}/provenance`,
    baseRefName: 'main',
    headRepository: { nameWithOwner: repo },
    baseRepository: { nameWithOwner: repo },
    author: { login: 'agent-sdlc-tools[bot]', __typename: 'Bot' },
  };
}

function makeFakeApi({
  pr = makeEnrolledPr(),
  commitMessage = `feat: provenance\n\nTicket: ${TICKET}\n`,
  ledgerComments = [],
  prComments = [],
  checkRuns = [makeCheckRun()],
  jobsById = { [GENUINE_JOB_ID]: makeJob() },
  runsById = { [GENUINE_RUN_ID]: makeWorkflowRun() },
  annotationsByRunId = { [GENUINE_JOB_ID]: makeAnnotations() },
  prFiles = [
    { filename: 'bin/grant-valid.mjs', status: 'modified', sha: BLOB_A },
    { filename: PLANNER_TEST_PATH, status: 'added', sha: BLOB_B },
  ],
  credential,
  failJob = false,
  failRun = false,
} = {}) {
  const head = pr.head.sha;
  const api = async (path) => {
    if (path === `/repos/${REPO}`) return { default_branch: 'main' };
    if (path === `/repos/${REPO}/commits/${head}`) return { sha: head, commit: { message: commitMessage } };
    if (path.startsWith(`/repos/${REPO}/contents/rules/contract-grants.json`)) {
      return b64File(JSON.stringify({ ledgerIssue: LEDGER_ISSUE }));
    }
    if (path.startsWith(`/repos/${REPO}/contents/rules/grant-credential.json`)) {
      return b64File(JSON.stringify(credential));
    }
    if (path.startsWith(`/repos/${REPO}/contents/.sdlc/protected-paths`)) {
      return b64File(PROTECTED_PATHS_TEXT);
    }
    if (path.startsWith(`/repos/${REPO}/contents/${encodeURIComponent('test')}/${encodeURIComponent('sample-planner.test.js')}`)) {
      return b64File(PLANNER_TEST_BYTES);
    }
    if (path.startsWith(`/repos/${REPO}/issues/${LEDGER_ISSUE}/comments`)) return ledgerComments;
    if (path.startsWith(`/repos/${REPO}/issues/${pr.number}/comments`)) return prComments;
    if (path.startsWith(`/repos/${REPO}/pulls/${pr.number}/files`)) return prFiles;
    if (path.startsWith(`/repos/${REPO}/commits/${head}/check-runs`)) return { check_runs: checkRuns };
    const jobMatch = /^\/repos\/[^/]+\/[^/]+\/actions\/jobs\/(\d+)$/.exec(path);
    if (jobMatch) {
      if (failJob) throw new Error('HTTP 500 job lookup failed');
      const job = jobsById[Number(jobMatch[1])];
      if (!job) throw new Error('HTTP 404 job not found');
      return job;
    }
    const runMatch = /^\/repos\/[^/]+\/[^/]+\/actions\/runs\/(\d+)$/.exec(path);
    if (runMatch) {
      if (failRun) throw new Error('HTTP 500 run lookup failed');
      const run = runsById[Number(runMatch[1])];
      if (!run) throw new Error('HTTP 404 run not found');
      return run;
    }
    const annMatch = /^\/repos\/[^/]+\/[^/]+\/check-runs\/(\d+)\/annotations/.exec(path);
    if (annMatch) {
      return annotationsByRunId[Number(annMatch[1])] ?? [];
    }
    throw new Error(`unexpected API path: ${path}`);
  };
  return api;
}

function makeFakeGh({
  pr = makeGraphqlPr(),
  commitMessage = `feat: provenance\n\nTicket: ${TICKET}\n`,
  ledgerComments = [],
  prComments = [],
  checkRuns = [makeCheckRun()],
  jobsById = { [GENUINE_JOB_ID]: makeJob() },
  runsById = { [GENUINE_RUN_ID]: makeWorkflowRun() },
  annotationsByRunId = { [GENUINE_JOB_ID]: makeAnnotations() },
  prFiles = [
    { filename: 'bin/grant-valid.mjs', status: 'modified', sha: BLOB_A },
    { filename: PLANNER_TEST_PATH, status: 'added', sha: BLOB_B },
  ],
  credential,
  failJob = false,
  failRun = false,
} = {}) {
  const head = pr.headRefOid;
  return async (args) => {
    const endpoint = String(args[1] ?? '');
    if (endpoint === `repos/${REPO}/commits/${head}`) {
      return { code: 0, stdout: JSON.stringify({ sha: head, commit: { message: commitMessage } }), stderr: '' };
    }
    if (endpoint.startsWith(`repos/${REPO}/contents/rules/grant-credential.json`)) {
      return { code: 0, stdout: JSON.stringify(credential), stderr: '' };
    }
    if (endpoint.startsWith(`repos/${REPO}/contents/rules/contract-grants.json`)) {
      return { code: 0, stdout: JSON.stringify({ ledgerIssue: LEDGER_ISSUE }), stderr: '' };
    }
    if (endpoint.startsWith(`repos/${REPO}/contents/.sdlc/protected-paths`)) {
      return { code: 0, stdout: PROTECTED_PATHS_TEXT, stderr: '' };
    }
    if (endpoint.startsWith(`repos/${REPO}/contents/test/sample-planner.test.js`)) {
      return { code: 0, stdout: JSON.stringify(b64File(PLANNER_TEST_BYTES)), stderr: '' };
    }
    if (endpoint.startsWith(`repos/${REPO}/issues/${LEDGER_ISSUE}/comments`)) {
      return { code: 0, stdout: JSON.stringify(ledgerComments), stderr: '' };
    }
    if (endpoint.startsWith(`repos/${REPO}/issues/${pr.number}/comments`)) {
      return { code: 0, stdout: JSON.stringify(prComments), stderr: '' };
    }
    if (endpoint.startsWith(`repos/${REPO}/pulls/${pr.number}/files`)) {
      return { code: 0, stdout: JSON.stringify(prFiles), stderr: '' };
    }
    if (endpoint.startsWith(`repos/${REPO}/commits/${head}/check-runs`)) {
      return { code: 0, stdout: JSON.stringify({ check_runs: checkRuns }), stderr: '' };
    }
    const jobMatch = /^repos\/[^/]+\/[^/]+\/actions\/jobs\/(\d+)$/.exec(endpoint);
    if (jobMatch) {
      if (failJob) return { code: 1, stdout: '', stderr: 'HTTP 500' };
      const job = jobsById[Number(jobMatch[1])];
      if (!job) return { code: 1, stdout: '', stderr: 'HTTP 404' };
      return { code: 0, stdout: JSON.stringify(job), stderr: '' };
    }
    const runMatch = /^repos\/[^/]+\/[^/]+\/actions\/runs\/(\d+)$/.exec(endpoint);
    if (runMatch) {
      if (failRun) return { code: 1, stdout: '', stderr: 'HTTP 500' };
      const run = runsById[Number(runMatch[1])];
      if (!run) return { code: 1, stdout: '', stderr: 'HTTP 404' };
      return { code: 0, stdout: JSON.stringify(run), stderr: '' };
    }
    const annMatch = /^repos\/[^/]+\/[^/]+\/check-runs\/(\d+)\/annotations/.exec(endpoint);
    if (annMatch) {
      return { code: 0, stdout: JSON.stringify(annotationsByRunId[Number(annMatch[1])] ?? []), stderr: '' };
    }
    return { code: 1, stdout: '', stderr: `unexpected endpoint: ${endpoint}` };
  };
}

function buildGateRepo({
  credential,
  changedFiles = {
    'bin/grant-valid.mjs': '// updated locked file\n',
    [PLANNER_TEST_PATH]: PLANNER_TEST_BYTES.toString('utf8'),
  },
  commitMessage = `feat: provenance gate test\n\nTicket: ${TICKET}\n`,
} = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'jam470-gate-'));
  tempDirs.push(cwd);
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], {
      cwd,
      encoding: 'utf8',
    }).trim();
  git('init', '-q');
  writeFileSync(join(cwd, '.git/info/exclude'), 'event.json\ntoken.txt\n');
  mkdirSync(join(cwd, '.sdlc'), { recursive: true });
  mkdirSync(join(cwd, 'rules'), { recursive: true });
  mkdirSync(join(cwd, 'bin'), { recursive: true });
  writeFileSync(join(cwd, '.sdlc/protected-paths'), `${PROTECTED_PATHS_TEXT}\n`);
  writeFileSync(join(cwd, 'rules/grant-credential.json'), JSON.stringify(credential));
  writeFileSync(join(cwd, 'rules/contract-grants.json'), JSON.stringify({ ledgerIssue: LEDGER_ISSUE }));
  writeFileSync(join(cwd, 'bin/grant-valid.mjs'), '// base locked file\n');
  writeFileSync(join(cwd, 'bin/merge-pr.mjs'), '// base merge file\n');
  git('add', '-A');
  git('commit', '-qm', 'base');
  const baseSha = git('rev-parse', 'HEAD');

  for (const [relPath, content] of Object.entries(changedFiles)) {
    const full = join(cwd, relPath);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, content);
  }
  git('add', '-A');
  git('commit', '-qm', commitMessage);
  const headSha = git('rev-parse', 'HEAD');

  const pr = makeEnrolledPr({ sha: headSha, changedFiles: Object.keys(changedFiles).length });
  pr.base.sha = baseSha;
  const eventPath = join(cwd, 'event.json');
  writeFileSync(eventPath, JSON.stringify({ pull_request: pr }));
  const tokenFile = join(cwd, 'token.txt');
  writeFileSync(tokenFile, 'synthetic-gate-token');

  return { cwd, baseSha, headSha, eventPath, tokenFile };
}

function makeGateFetch({
  headSha,
  prComments = [],
  ledgerComments = [],
  checkRuns,
  jobsById,
  runsById,
  annotationsByRunId,
  failJob = false,
  failRun = false,
} = {}) {
  const effectiveRuns = checkRuns ?? [makeCheckRun({ head: headSha })];
  const effectiveJobs = jobsById ?? { [GENUINE_JOB_ID]: makeJob({ head: headSha }) };
  const effectiveWfRuns = runsById ?? { [GENUINE_RUN_ID]: makeWorkflowRun({ head: headSha }) };
  const effectiveAnns = annotationsByRunId ?? { [GENUINE_JOB_ID]: makeAnnotations({ head: headSha }) };
  return async (url) => {
    const s = String(url);
    if (s.includes(`/repos/${REPO}/issues/${PR_NUM}/comments`)) {
      return new Response(JSON.stringify(prComments), { status: 200 });
    }
    if (s.includes(`/repos/${REPO}/issues/${LEDGER_ISSUE}/comments`)) {
      return new Response(JSON.stringify(ledgerComments), { status: 200 });
    }
    if (s.includes(`/repos/${REPO}/commits/${headSha}/check-runs`)) {
      return new Response(JSON.stringify({ check_runs: effectiveRuns }), { status: 200 });
    }
    const jobMatch = /\/repos\/[^/]+\/[^/]+\/actions\/jobs\/(\d+)$/.exec(s);
    if (jobMatch) {
      if (failJob) return new Response('server error', { status: 500 });
      const job = effectiveJobs[Number(jobMatch[1])];
      if (!job) return new Response('not found', { status: 404 });
      return new Response(JSON.stringify(job), { status: 200 });
    }
    const runMatch = /\/repos\/[^/]+\/[^/]+\/actions\/runs\/(\d+)$/.exec(s);
    if (runMatch) {
      if (failRun) return new Response('server error', { status: 500 });
      const run = effectiveWfRuns[Number(runMatch[1])];
      if (!run) return new Response('not found', { status: 404 });
      return new Response(JSON.stringify(run), { status: 200 });
    }
    const annMatch = /\/repos\/[^/]+\/[^/]+\/check-runs\/(\d+)\/annotations/.exec(s);
    if (annMatch) {
      return new Response(JSON.stringify(effectiveAnns[Number(annMatch[1])] ?? []), { status: 200 });
    }
    return new Response('not found', { status: 404 });
  };
}

async function runGateProtectedChanges({ cwd, eventPath, tokenFile, fetchImpl }) {
  vi.stubGlobal('fetch', fetchImpl);
  try {
    const res = await runCiCommand(['gate'], {
      cwd,
      env: {
        PATH: process.env.PATH,
        GITHUB_EVENT_PATH: eventPath,
        SDLC_GH_TOKEN_FILE: tokenFile,
      },
      stdout: () => {},
      stderr: () => {},
    });
    const checks = res?.data?.checks ?? [];
    return { check: checks.find((c) => c.name === 'protected-changes'), tokenFileExists: existsSync(tokenFile) };
  } finally {
    vi.unstubAllGlobals();
  }
}

describe('REQ-CGP-1: shared verifyContractGateCheckRunProvenance helper in src/lib/contract-as-grant.js', () => {
  it('REQ-CGP-1 verifies genuine contract-gate.yml pull_request_target check run and fails closed on forged workflow, event, repo, head SHA, spoofed details_url, mismatched check_run_url, or unresolvable job/run', async () => {
    expect(typeof contractAsGrant.verifyContractGateCheckRunProvenance).toBe('function');
    const verify = contractAsGrant.verifyContractGateCheckRunProvenance;

    const makeFetcher = (jobs, runs) => async (path) => {
      const jm = /^\/repos\/[^/]+\/[^/]+\/actions\/jobs\/(\d+)$/.exec(path);
      if (jm) {
        const j = jobs[Number(jm[1])];
        if (!j) throw new Error('HTTP 404');
        return j;
      }
      const rm = /^\/repos\/[^/]+\/[^/]+\/actions\/runs\/(\d+)$/.exec(path);
      if (rm) {
        const r = runs[Number(rm[1])];
        if (!r) throw new Error('HTTP 404');
        return r;
      }
      throw new Error(`unexpected path: ${path}`);
    };

    // 1. Genuine run passes (run.head_sha === head)
    const okDirect = await verify({
      repo: REPO,
      head: HEAD_SHA,
      prNumber: PR_NUM,
      checkRun: makeCheckRun(),
      fetchJson: makeFetcher(
        { [GENUINE_JOB_ID]: makeJob() },
        { [GENUINE_RUN_ID]: makeWorkflowRun() },
      ),
    });
    expect(okDirect.ok, okDirect.reason).toBe(true);

    // 2. Genuine pull_request_target run passes when run.head_sha is base SHA and pull_requests binds PR head SHA
    const okPrBound = await verify({
      repo: REPO,
      head: HEAD_SHA,
      prNumber: PR_NUM,
      checkRun: makeCheckRun(),
      fetchJson: makeFetcher(
        { [GENUINE_JOB_ID]: makeJob() },
        {
          [GENUINE_RUN_ID]: makeWorkflowRun({
            head: BASE_SHA,
            pullRequests: [{ number: PR_NUM, head: { sha: HEAD_SHA } }],
          }),
        },
      ),
    });
    expect(okPrBound.ok, okPrBound.reason).toBe(true);

    // 3. Spoofed details_url pointing to genuine job/run MUST NOT bypass lookup by checkRun.id
    const spoofedDetails = await verify({
      repo: REPO,
      head: HEAD_SHA,
      prNumber: PR_NUM,
      checkRun: makeCheckRun({
        id: FORGED_JOB_ID,
        detailsUrl: `https://github.com/${REPO}/actions/runs/${GENUINE_RUN_ID}/job/${GENUINE_JOB_ID}`,
      }),
      fetchJson: makeFetcher(
        {
          [GENUINE_JOB_ID]: makeJob(),
          [FORGED_JOB_ID]: makeJob({ id: FORGED_JOB_ID, runId: FORGED_RUN_ID }),
        },
        {
          [GENUINE_RUN_ID]: makeWorkflowRun(),
          [FORGED_RUN_ID]: makeWorkflowRun({
            id: FORGED_RUN_ID,
            path: '.github/workflows/evil.yml',
            event: 'pull_request',
          }),
        },
      ),
    });
    expect(spoofedDetails.ok).toBe(false);

    // 4. Mismatched job.check_run_url MUST fail closed
    const badCheckRunUrl = await verify({
      repo: REPO,
      head: HEAD_SHA,
      prNumber: PR_NUM,
      checkRun: makeCheckRun({ id: FORGED_JOB_ID }),
      fetchJson: makeFetcher(
        {
          [FORGED_JOB_ID]: makeJob({
            id: FORGED_JOB_ID,
            runId: GENUINE_RUN_ID,
            checkRunUrl: `https://api.github.com/repos/${REPO}/check-runs/${GENUINE_JOB_ID}`,
          }),
        },
        { [GENUINE_RUN_ID]: makeWorkflowRun() },
      ),
    });
    expect(badCheckRunUrl.ok).toBe(false);

    // 5. Wrong workflow path MUST fail closed
    const wrongPath = await verify({
      repo: REPO,
      head: HEAD_SHA,
      prNumber: PR_NUM,
      checkRun: makeCheckRun(),
      fetchJson: makeFetcher(
        { [GENUINE_JOB_ID]: makeJob() },
        { [GENUINE_RUN_ID]: makeWorkflowRun({ path: '.github/workflows/other.yml' }) },
      ),
    });
    expect(wrongPath.ok).toBe(false);

    // 6. Wrong event (pull_request instead of pull_request_target) MUST fail closed
    const wrongEvent = await verify({
      repo: REPO,
      head: HEAD_SHA,
      prNumber: PR_NUM,
      checkRun: makeCheckRun(),
      fetchJson: makeFetcher(
        { [GENUINE_JOB_ID]: makeJob() },
        { [GENUINE_RUN_ID]: makeWorkflowRun({ event: 'pull_request' }) },
      ),
    });
    expect(wrongEvent.ok).toBe(false);

    // 7. Wrong repository MUST fail closed
    const wrongRepo = await verify({
      repo: REPO,
      head: HEAD_SHA,
      prNumber: PR_NUM,
      checkRun: makeCheckRun(),
      fetchJson: makeFetcher(
        { [GENUINE_JOB_ID]: makeJob() },
        { [GENUINE_RUN_ID]: makeWorkflowRun({ repo: 'attacker/agent-tools' }) },
      ),
    });
    expect(wrongRepo.ok).toBe(false);

    // 8. Wrong head SHA MUST fail closed
    const wrongHead = await verify({
      repo: REPO,
      head: HEAD_SHA,
      prNumber: PR_NUM,
      checkRun: makeCheckRun(),
      fetchJson: makeFetcher(
        { [GENUINE_JOB_ID]: makeJob() },
        {
          [GENUINE_RUN_ID]: makeWorkflowRun({
            head: OTHER_HEAD_SHA,
            pullRequests: [{ number: PR_NUM, head: { sha: OTHER_HEAD_SHA } }],
          }),
        },
      ),
    });
    expect(wrongHead.ok).toBe(false);

    // 9. Unresolvable job or workflow run MUST fail closed
    const missingJob = await verify({
      repo: REPO,
      head: HEAD_SHA,
      prNumber: PR_NUM,
      checkRun: makeCheckRun(),
      fetchJson: makeFetcher({}, { [GENUINE_RUN_ID]: makeWorkflowRun() }),
    });
    expect(missingJob.ok).toBe(false);

    const missingRun = await verify({
      repo: REPO,
      head: HEAD_SHA,
      prNumber: PR_NUM,
      checkRun: makeCheckRun(),
      fetchJson: makeFetcher({ [GENUINE_JOB_ID]: makeJob() }, {}),
    });
    expect(missingRun.ok).toBe(false);
  });
});

describe('REQ-CGP-2: bin/grant-valid.mjs enforces check-run provenance in tryContractAsGrant and enforceRestrictedGrant', () => {
  it('REQ-CGP-2 passes genuine contract-gate.yml run, refuses newer forged app-15368 check from another workflow with widened lists, and fails closed when job or run is unresolvable', async () => {
    const auth = makeAuthenticator();
    const signed = signContractGrant(auth);
    const pr = makeEnrolledPr();
    const loader = async () => ({ credential: auth.credential });

    // 1. Genuine contract-gate.yml run passes
    const okApi = makeFakeApi({
      pr,
      ledgerComments: [{ id: 1, body: signed.line }],
      credential: auth.credential,
    });
    const okCg = await tryContractAsGrant(okApi, REPO, `/repos/${REPO}`, pr, pr.number, HEAD_SHA, loader);
    expect(okCg.valid, okCg.reason).toBe(true);
    expect(okCg.restrictedAuthorized).toBe(true);

    const okEnf = await enforceRestrictedGrant(okApi, REPO, `/repos/${REPO}`, pr, pr.number, HEAD_SHA, null, [], loader);
    expect(okEnf.ok, okEnf.reason).toBe(true);
    expect(okEnf.authorizedBy).toBe('contract');

    // 2. Newer forged check from app 15368 produced by another workflow carrying real approved hash + widened lists MUST be refused
    const forgedPrFiles = [
      { filename: 'bin/grant-valid.mjs', status: 'modified', sha: BLOB_A },
      { filename: 'bin/merge-pr.mjs', status: 'modified', sha: BLOB_A },
      { filename: PLANNER_TEST_PATH, status: 'added', sha: BLOB_B },
    ];
    const forgedApi = makeFakeApi({
      pr: makeEnrolledPr({ changedFiles: forgedPrFiles.length }),
      ledgerComments: [{ id: 1, body: signed.line }],
      prFiles: forgedPrFiles,
      checkRuns: [
        makeCheckRun({ id: GENUINE_JOB_ID, runId: GENUINE_RUN_ID }),
        makeCheckRun({
          id: FORGED_JOB_ID,
          runId: FORGED_RUN_ID,
          // Attacker even spoofs details_url to look like the genuine run
          detailsUrl: `https://github.com/${REPO}/actions/runs/${GENUINE_RUN_ID}/job/${GENUINE_JOB_ID}`,
        }),
      ],
      jobsById: {
        [GENUINE_JOB_ID]: makeJob({ id: GENUINE_JOB_ID, runId: GENUINE_RUN_ID }),
        [FORGED_JOB_ID]: makeJob({ id: FORGED_JOB_ID, runId: FORGED_RUN_ID }),
      },
      runsById: {
        [GENUINE_RUN_ID]: makeWorkflowRun({ id: GENUINE_RUN_ID }),
        [FORGED_RUN_ID]: makeWorkflowRun({
          id: FORGED_RUN_ID,
          path: '.github/workflows/forged.yml',
          event: 'pull_request',
        }),
      },
      annotationsByRunId: {
        [GENUINE_JOB_ID]: makeAnnotations({ allowedFiles: ALLOWED_FILES, restrictedFiles: RESTRICTED_FILES }),
        [FORGED_JOB_ID]: makeAnnotations({ allowedFiles: WIDENED_ALLOWED_FILES, restrictedFiles: WIDENED_RESTRICTED_FILES }),
      },
      credential: auth.credential,
    });
    const forgedCg = await tryContractAsGrant(forgedApi, REPO, `/repos/${REPO}`, pr, pr.number, HEAD_SHA, loader);
    expect(forgedCg.valid).toBe(false);

    const forgedEnf = await enforceRestrictedGrant(forgedApi, REPO, `/repos/${REPO}`, pr, pr.number, HEAD_SHA, null, [], loader);
    expect(forgedEnf.ok).toBe(false);

    // 3. Unresolvable job fails closed
    const noJobApi = makeFakeApi({
      pr,
      ledgerComments: [{ id: 1, body: signed.line }],
      credential: auth.credential,
      failJob: true,
    });
    const noJobCg = await tryContractAsGrant(noJobApi, REPO, `/repos/${REPO}`, pr, pr.number, HEAD_SHA, loader);
    expect(noJobCg.valid).toBe(false);

    // 4. Unresolvable workflow run fails closed
    const noRunApi = makeFakeApi({
      pr,
      ledgerComments: [{ id: 1, body: signed.line }],
      credential: auth.credential,
      failRun: true,
    });
    const noRunCg = await tryContractAsGrant(noRunApi, REPO, `/repos/${REPO}`, pr, pr.number, HEAD_SHA, loader);
    expect(noRunCg.valid).toBe(false);
  });
});

describe('REQ-CGP-3: bin/merge-pr.mjs enforces check-run provenance in verifiedContractGrantExists and verifiedRestrictedGrantExists', () => {
  it('REQ-CGP-3 passes genuine contract-gate.yml run, refuses newer forged app-15368 check from another workflow with widened lists, and fails closed when job or run is unresolvable', async () => {
    const auth = makeAuthenticator();
    const signed = signContractGrant(auth);
    const pr = makeGraphqlPr();

    // 1. Genuine contract-gate.yml run passes
    const okGh = makeFakeGh({
      pr,
      ledgerComments: [{ id: 1, body: signed.line }],
      credential: auth.credential,
    });
    const okCg = await verifiedContractGrantExists({ gh: okGh, repo: REPO, pr, head: HEAD_SHA });
    expect(okCg.ok, okCg.why).toBe(true);
    expect(okCg.restrictedAuthorized).toBe(true);

    const okRg = await verifiedRestrictedGrantExists({ gh: okGh, repo: REPO, pr, head: HEAD_SHA });
    expect(okRg.ok, okRg.why).toBe(true);
    expect(okRg.authorizedBy).toBe('contract');

    // 2. Newer forged check from app 15368 produced by another workflow carrying real approved hash + widened lists MUST be refused
    const forgedPrFiles = [
      { filename: 'bin/grant-valid.mjs', status: 'modified', sha: BLOB_A },
      { filename: 'bin/merge-pr.mjs', status: 'modified', sha: BLOB_A },
      { filename: PLANNER_TEST_PATH, status: 'added', sha: BLOB_B },
    ];
    const forgedPr = makeGraphqlPr({ changedFiles: forgedPrFiles.length });
    const forgedGh = makeFakeGh({
      pr: forgedPr,
      ledgerComments: [{ id: 1, body: signed.line }],
      prFiles: forgedPrFiles,
      checkRuns: [
        makeCheckRun({ id: GENUINE_JOB_ID, runId: GENUINE_RUN_ID }),
        makeCheckRun({
          id: FORGED_JOB_ID,
          runId: FORGED_RUN_ID,
          detailsUrl: `https://github.com/${REPO}/actions/runs/${GENUINE_RUN_ID}/job/${GENUINE_JOB_ID}`,
        }),
      ],
      jobsById: {
        [GENUINE_JOB_ID]: makeJob({ id: GENUINE_JOB_ID, runId: GENUINE_RUN_ID }),
        [FORGED_JOB_ID]: makeJob({ id: FORGED_JOB_ID, runId: FORGED_RUN_ID }),
      },
      runsById: {
        [GENUINE_RUN_ID]: makeWorkflowRun({ id: GENUINE_RUN_ID }),
        [FORGED_RUN_ID]: makeWorkflowRun({
          id: FORGED_RUN_ID,
          path: '.github/workflows/forged.yml',
          event: 'pull_request',
        }),
      },
      annotationsByRunId: {
        [GENUINE_JOB_ID]: makeAnnotations({ allowedFiles: ALLOWED_FILES, restrictedFiles: RESTRICTED_FILES }),
        [FORGED_JOB_ID]: makeAnnotations({ allowedFiles: WIDENED_ALLOWED_FILES, restrictedFiles: WIDENED_RESTRICTED_FILES }),
      },
      credential: auth.credential,
    });
    const forgedCg = await verifiedContractGrantExists({ gh: forgedGh, repo: REPO, pr: forgedPr, head: HEAD_SHA });
    expect(forgedCg.ok).toBe(false);

    const forgedRg = await verifiedRestrictedGrantExists({ gh: forgedGh, repo: REPO, pr: forgedPr, head: HEAD_SHA });
    expect(forgedRg.ok).toBe(false);

    // 3. Unresolvable job fails closed
    const noJobGh = makeFakeGh({
      pr,
      ledgerComments: [{ id: 1, body: signed.line }],
      credential: auth.credential,
      failJob: true,
    });
    const noJobCg = await verifiedContractGrantExists({ gh: noJobGh, repo: REPO, pr, head: HEAD_SHA });
    expect(noJobCg.ok).toBe(false);

    // 4. Unresolvable workflow run fails closed
    const noRunGh = makeFakeGh({
      pr,
      ledgerComments: [{ id: 1, body: signed.line }],
      credential: auth.credential,
      failRun: true,
    });
    const noRunCg = await verifiedContractGrantExists({ gh: noRunGh, repo: REPO, pr, head: HEAD_SHA });
    expect(noRunCg.ok).toBe(false);
  });
});

describe('REQ-CGP-4: src/commands/ci.js enforces shared provenance check and surfaces contract refusal reason with both authorization options', () => {
  it('REQ-CGP-4 passes genuine contract-gate.yml run, refuses newer forged app-15368 check and unresolvable job/run, surfaces contract refusal reason alongside both authorization options, and wires all three validators to the single shared helper', async () => {
    const auth = makeAuthenticator();
    const signed = signContractGrant(auth);

    // 1. Genuine contract-gate.yml run passes sdlc / gate protected-changes
    const okRepo = buildGateRepo({ credential: auth.credential });
    const okRes = await runGateProtectedChanges({
      ...okRepo,
      fetchImpl: makeGateFetch({
        headSha: okRepo.headSha,
        ledgerComments: [{ id: 1, body: signed.line }],
      }),
    });
    expect(okRes.check?.status, okRes.check?.message).toBe('pass');
    expect(okRes.tokenFileExists).toBe(false);

    // 2. Newer forged check from app 15368 produced by another workflow carrying real approved hash + widened lists MUST be refused
    const forgedRepo = buildGateRepo({
      credential: auth.credential,
      changedFiles: {
        'bin/grant-valid.mjs': '// updated locked file\n',
        'bin/merge-pr.mjs': '// widened locked file\n',
        [PLANNER_TEST_PATH]: PLANNER_TEST_BYTES.toString('utf8'),
      },
    });
    const forgedRes = await runGateProtectedChanges({
      ...forgedRepo,
      fetchImpl: makeGateFetch({
        headSha: forgedRepo.headSha,
        ledgerComments: [{ id: 1, body: signed.line }],
        checkRuns: [
          makeCheckRun({ id: GENUINE_JOB_ID, runId: GENUINE_RUN_ID, head: forgedRepo.headSha }),
          makeCheckRun({
            id: FORGED_JOB_ID,
            runId: FORGED_RUN_ID,
            head: forgedRepo.headSha,
            detailsUrl: `https://github.com/${REPO}/actions/runs/${GENUINE_RUN_ID}/job/${GENUINE_JOB_ID}`,
          }),
        ],
        jobsById: {
          [GENUINE_JOB_ID]: makeJob({ id: GENUINE_JOB_ID, runId: GENUINE_RUN_ID, head: forgedRepo.headSha }),
          [FORGED_JOB_ID]: makeJob({ id: FORGED_JOB_ID, runId: FORGED_RUN_ID, head: forgedRepo.headSha }),
        },
        runsById: {
          [GENUINE_RUN_ID]: makeWorkflowRun({ id: GENUINE_RUN_ID, head: forgedRepo.headSha }),
          [FORGED_RUN_ID]: makeWorkflowRun({
            id: FORGED_RUN_ID,
            head: forgedRepo.headSha,
            path: '.github/workflows/forged.yml',
            event: 'pull_request',
          }),
        },
        annotationsByRunId: {
          [GENUINE_JOB_ID]: makeAnnotations({ head: forgedRepo.headSha, allowedFiles: ALLOWED_FILES, restrictedFiles: RESTRICTED_FILES }),
          [FORGED_JOB_ID]: makeAnnotations({ head: forgedRepo.headSha, allowedFiles: WIDENED_ALLOWED_FILES, restrictedFiles: WIDENED_RESTRICTED_FILES }),
        },
      }),
    });
    expect(forgedRes.check?.status).toBe('fail');
    expect(forgedRes.tokenFileExists).toBe(false);
    // Failure message must include the contract refusal reason AND describe both authorization options
    const forgedMsg = String(forgedRes.check?.message ?? '');
    expect(forgedMsg).toMatch(/contract/i);
    expect(forgedMsg).toMatch(/sdlc-restricted-grant-v1/);
    expect(forgedMsg).toMatch(/contract-gate\.yml|workflow|provenance|pull_request_target/i);

    // 3. Unresolvable job fails closed and surfaces the contract refusal reason
    const noJobRepo = buildGateRepo({ credential: auth.credential });
    const noJobRes = await runGateProtectedChanges({
      ...noJobRepo,
      fetchImpl: makeGateFetch({
        headSha: noJobRepo.headSha,
        ledgerComments: [{ id: 1, body: signed.line }],
        failJob: true,
      }),
    });
    expect(noJobRes.check?.status).toBe('fail');
    expect(noJobRes.tokenFileExists).toBe(false);
    expect(String(noJobRes.check?.message ?? '')).toMatch(/job|provenance/i);

    // 4. Unresolvable workflow run fails closed and surfaces the contract refusal reason
    const noRunRepo = buildGateRepo({ credential: auth.credential });
    const noRunRes = await runGateProtectedChanges({
      ...noRunRepo,
      fetchImpl: makeGateFetch({
        headSha: noRunRepo.headSha,
        ledgerComments: [{ id: 1, body: signed.line }],
        failRun: true,
      }),
    });
    expect(noRunRes.check?.status).toBe('fail');
    expect(noRunRes.tokenFileExists).toBe(false);
    expect(String(noRunRes.check?.message ?? '')).toMatch(/workflow run|provenance/i);

    // 5. All three validators call the single shared helper from src/lib/contract-as-grant.js
    for (const rel of ['bin/grant-valid.mjs', 'bin/merge-pr.mjs', 'src/commands/ci.js']) {
      const src = readFileSync(join(REPO_ROOT, rel), 'utf8');
      expect(src, `${rel} must call verifyContractGateCheckRunProvenance`).toContain('verifyContractGateCheckRunProvenance');
    }
  });
});
