import { execFileSync } from 'node:child_process';
import { createHash, sign } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { parseDocument } from 'yaml';
import { makeAuthenticator, b64u, sha256 } from './fixtures/soft-authenticator.js';
import { run as runCiCommand } from '../src/commands/ci.js';
import {
  tryContractAsGrant,
  enforceRestrictedGrant,
  checkPullRequest,
  paginated,
  evaluatePasskeyGrant,
  checkContractGateEnrolled,
  MAX_COMMENT_PAGES,
  MAX_FILE_PAGES,
  MAX_PR_FILES,
} from '../bin/grant-valid.mjs';
import {
  verifiedContractGrantExists,
  verifiedRestrictedGrantExists,
} from '../bin/merge-pr.mjs';
import {
  evaluateContractAsGrant,
  formatContractGateAnnotations,
  hasRestrictedContractApproval,
} from '../src/lib/contract-as-grant.js';
import { classifyEnrollment, CONTRACT_GATE_ENROLLED_CHECK } from '../src/lib/contract-binding.js';
import {
  contractBatchPayload,
  contractGrantPayload,
  LOCKED,
} from '../src/lib/contract-format.js';
import {
  encodeContractGrant,
  materializeBatchEntryGrant,
} from '../src/lib/contract-grant.js';
import {
  encodeRestrictedGrant,
  restrictedGrantChallenge,
} from '../src/lib/restricted-grant.js';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const REPO = 'JamesMillerBlog/agent-tools';
const TICKET = 'JAM-469';
const PR_NUM = 215;
const LEDGER_ISSUE = 99;
const BASE_SHA = 'b'.repeat(40);
const HEAD_SHA = 'a'.repeat(40);
const BLOB_A = '1'.repeat(40);
const BLOB_B = '2'.repeat(40);
const CONTRACT_HASH = 'c'.repeat(64);
const OTHER_HASH = 'd'.repeat(64);
const PLANNER_TEST_PATH = 'test/sample-planner.test.js';
const PLANNER_TEST_BYTES = Buffer.from(
  'import { describe, expect, it } from "vitest";\ndescribe("p", () => it("ok", () => expect(true).toBe(true)));\n',
  'utf8',
);
const PLANNER_TEST_SHA = createHash('sha256').update(PLANNER_TEST_BYTES).digest('hex');
const PLANNER_TESTS = [{ path: PLANNER_TEST_PATH, sha256: PLANNER_TEST_SHA }];

const RESTRICTED_FILES = ['bin/grant-valid.mjs'];
const ALLOWED_FILES = ['bin/grant-valid.mjs', 'src/lib/contract-as-grant.js'];
const PROTECTED_PATHS_TEXT = [
  '.github/workflows/**',
  '.sdlc/**',
  'bin/grant-valid.mjs',
  'bin/merge-pr.mjs',
  'rules/grant-credential.json',
].join('\n');

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;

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

function signSingleContractGrant(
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
  };
  if (mergeGrant !== undefined) base.mergeGrant = mergeGrant;
  if (plannerTests !== undefined) base.plannerTests = plannerTests;
  const challenge = sha256(Buffer.from(contractGrantPayload(base), 'utf8')).toString('base64url');
  const grant = { ...base, ...signWebAuthn(auth, challenge) };
  return { grant, line: encodeContractGrant(grant) };
}

function signBatchContractGrant(
  auth,
  {
    repo = REPO,
    ticket = TICKET,
    hash = CONTRACT_HASH,
    approvedAt,
    exp,
    permissions = { approvePlans: true, plannerAmendments: false, mergeWhenReady: true },
    plannerTests = PLANNER_TESTS,
  } = {},
) {
  const ts = timestamps();
  const entry = {
    repo,
    ticket,
    hash,
    ...(permissions.mergeWhenReady ? { mergeGrant: true } : {}),
    plannerTests,
  };
  const batchBase = {
    kind: 'contract-batch',
    scope: { kind: 'tickets', label: ticket },
    permissions,
    entries: [entry],
    approvedAt: approvedAt ?? ts.approvedAt,
    exp: exp ?? ts.exp,
  };
  const challenge = sha256(Buffer.from(contractBatchPayload(batchBase), 'utf8')).toString('base64url');
  const signedBatch = { ...batchBase, ...signWebAuthn(auth, challenge) };
  return materializeBatchEntryGrant(signedBatch, entry);
}

function signPerPrRestrictedGrant(
  auth,
  {
    repo = REPO,
    pr = PR_NUM,
    head = HEAD_SHA,
    files = [{ path: 'bin/grant-valid.mjs', sha: BLOB_A, status: 'modified' }],
    exp,
  } = {},
) {
  const ts = timestamps();
  const base = {
    kind: 'restricted-files',
    repo,
    pr,
    head,
    files,
    exp: exp ?? ts.exp,
  };
  const challenge = restrictedGrantChallenge(base);
  const grant = { ...base, ...signWebAuthn(auth, challenge) };
  return { grant, line: encodeRestrictedGrant(grant) };
}

function makeGateAnnotations({
  repo = REPO,
  ticket = TICKET,
  head = HEAD_SHA,
  hash = CONTRACT_HASH,
  allowedFiles = ALLOWED_FILES,
  restrictedFiles = RESTRICTED_FILES,
} = {}) {
  const lines = formatContractGateAnnotations({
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

function makeEnrolledPr({
  number = PR_NUM,
  sha = HEAD_SHA,
  ticket = TICKET,
  repo = REPO,
  headRepo = REPO,
  changedFiles = 2,
} = {}) {
  return {
    number,
    state: 'open',
    changed_files: changedFiles,
    body: `## Summary\nRestricted contract change.\n\n## Verification\nRan vitest.\n\n## Risks\nLow.\n\nTicket: [${ticket}](https://linear.app/james-miller-home-lab/issue/${ticket})\n`,
    base: { ref: 'main', sha: BASE_SHA, repo: { full_name: repo } },
    head: { sha, ref: `sdlc/${ticket}/restricted`, repo: { full_name: headRepo } },
    user: { login: 'agent-sdlc-tools[bot]', type: 'Bot' },
  };
}

function makeGraphqlPr({
  number = PR_NUM,
  sha = HEAD_SHA,
  ticket = TICKET,
  repo = REPO,
  headRepo = REPO,
  changedFiles = 2,
} = {}) {
  return {
    number,
    state: 'OPEN',
    changedFiles,
    body: `## Summary\nRestricted contract change.\n\n## Verification\nRan vitest.\n\n## Risks\nLow.\n\nTicket: [${ticket}](https://linear.app/james-miller-home-lab/issue/${ticket})\n`,
    headRefOid: sha,
    headRefName: `sdlc/${ticket}/restricted`,
    baseRefName: 'main',
    baseRefOid: BASE_SHA,
    headRepository: { nameWithOwner: headRepo },
    baseRepository: { nameWithOwner: repo },
    author: { login: 'agent-sdlc-tools[bot]', __typename: 'Bot' },
  };
}

function makeFakeApi({
  pr = makeEnrolledPr(),
  headCommitMessage = `feat: restricted contract\n\nTicket: ${TICKET}\n`,
  files = [
    { filename: 'bin/grant-valid.mjs', status: 'modified', sha: BLOB_A },
    { filename: PLANNER_TEST_PATH, status: 'added', sha: BLOB_B },
  ],
  prComments = [],
  ledgerComments = [],
  contractGateRun = {
    id: 901,
    name: CONTRACT_GATE_ENROLLED_CHECK,
    status: 'completed',
    conclusion: 'success',
    app: { id: 15368 },
  },
  annotations = makeGateAnnotations(),
  headFiles = { [PLANNER_TEST_PATH]: PLANNER_TEST_BYTES },
  credential,
  protectedPaths = PROTECTED_PATHS_TEXT,
} = {}) {
  const grantRuns = [];
  let nextId = 800;
  const api = async (path, method = 'GET', body) => {
    if (method === 'POST' && path.endsWith('/check-runs')) {
      const created = { id: ++nextId, app: { id: 15368 }, ...structuredClone(body) };
      grantRuns.push(created);
      return created;
    }
    if (path === `/repos/${REPO}`) return { default_branch: 'main' };
    if (path.startsWith(`/repos/${REPO}/pulls/${pr.number}/files`)) return files;
    if (path.startsWith(`/repos/${REPO}/pulls/${pr.number}/reviews`)) return [];
    if (path === `/repos/${REPO}/pulls/${pr.number}`) return pr;
    if (path.startsWith(`/repos/${REPO}/pulls?state=open`)) return [pr];
    if (path === `/repos/${REPO}/commits/${pr.head.sha}`) {
      return { sha: pr.head.sha, commit: { message: headCommitMessage } };
    }
    if (path.startsWith(`/repos/${REPO}/commits/${pr.head.sha}/check-runs`)) {
      if (path.includes(encodeURIComponent(CONTRACT_GATE_ENROLLED_CHECK))) {
        return { check_runs: contractGateRun ? [contractGateRun] : [] };
      }
      return { check_runs: grantRuns };
    }
    if (contractGateRun && path === `/repos/${REPO}/actions/jobs/${contractGateRun.id}`) {
      return {
        id: contractGateRun.id,
        run_id: 7000 + contractGateRun.id,
        name: contractGateRun.name,
        head_sha: contractGateRun.head_sha ?? pr.head.sha,
        status: contractGateRun.status,
        conclusion: contractGateRun.conclusion,
        check_run_url: `https://api.github.com/repos/${REPO}/check-runs/${contractGateRun.id}`,
      };
    }
    if (contractGateRun && path === `/repos/${REPO}/actions/runs/${7000 + contractGateRun.id}`) {
      return {
        id: 7000 + contractGateRun.id,
        path: '.github/workflows/contract-gate.yml',
        event: 'pull_request_target',
        head_sha: pr.head.sha,
        repository: { full_name: REPO },
        pull_requests: [{ number: pr.number, head: { sha: pr.head.sha } }],
      };
    }
    if (contractGateRun && path.startsWith(`/repos/${REPO}/check-runs/${contractGateRun.id}/annotations`)) {
      return annotations;
    }
    if (path.startsWith(`/repos/${REPO}/issues/${LEDGER_ISSUE}/comments`)) {
      return ledgerComments;
    }
    if (path.startsWith(`/repos/${REPO}/issues/${pr.number}/comments`)) {
      return prComments;
    }
    if (path.startsWith(`/repos/${REPO}/contents/rules/contract-grants.json`)) {
      return b64File(JSON.stringify({ ledgerIssue: LEDGER_ISSUE }));
    }
    if (path.startsWith(`/repos/${REPO}/contents/rules/grant-credential.json`)) {
      return b64File(JSON.stringify(credential));
    }
    if (path.startsWith(`/repos/${REPO}/contents/.sdlc/protected-paths`)) {
      return b64File(protectedPaths);
    }
    for (const [filePath, bytes] of Object.entries(headFiles)) {
      const encoded = filePath.split('/').map(encodeURIComponent).join('/');
      if (path === `/repos/${REPO}/contents/${encoded}?ref=${pr.head.sha}`) {
        return b64File(bytes);
      }
    }
    throw new Error(`HTTP 404: unexpected API call ${method} ${path}`);
  };
  return { api, grantRuns };
}

function makeFakeGh({
  pr = makeGraphqlPr(),
  headCommitMessage = `feat: restricted contract\n\nTicket: ${TICKET}\n`,
  files = [
    { filename: 'bin/grant-valid.mjs', status: 'modified', sha: BLOB_A },
    { filename: PLANNER_TEST_PATH, status: 'added', sha: BLOB_B },
  ],
  prComments = [],
  ledgerComments = [],
  contractGateRun = {
    id: 901,
    name: CONTRACT_GATE_ENROLLED_CHECK,
    status: 'completed',
    conclusion: 'success',
    app: { id: 15368 },
  },
  annotations = makeGateAnnotations(),
  headFiles = { [PLANNER_TEST_PATH]: PLANNER_TEST_BYTES },
  credential,
  protectedPaths = PROTECTED_PATHS_TEXT,
} = {}) {
  return async (args) => {
    const endpoint = args[1] ?? '';
    const ok = (val) => ({
      code: 0,
      stdout: typeof val === 'string' ? val : JSON.stringify(val),
      stderr: '',
    });
    if (endpoint === `repos/${REPO}/commits/${pr.headRefOid}`) {
      return ok({ sha: pr.headRefOid, commit: { message: headCommitMessage } });
    }
    if (endpoint.startsWith(`repos/${REPO}/contents/rules/grant-credential.json`)) {
      return ok(JSON.stringify(credential));
    }
    if (endpoint.startsWith(`repos/${REPO}/contents/rules/contract-grants.json`)) {
      return ok(JSON.stringify({ ledgerIssue: LEDGER_ISSUE }));
    }
    if (endpoint.startsWith(`repos/${REPO}/contents/.sdlc/protected-paths`)) {
      return ok(protectedPaths);
    }
    if (endpoint.startsWith(`repos/${REPO}/issues/${LEDGER_ISSUE}/comments`)) {
      return ok(ledgerComments);
    }
    if (endpoint.startsWith(`repos/${REPO}/issues/${pr.number}/comments`)) {
      return ok(prComments);
    }
    if (endpoint.startsWith(`repos/${REPO}/pulls/${pr.number}/files`)) {
      return ok(files);
    }
    if (endpoint.startsWith(`repos/${REPO}/commits/${pr.headRefOid}/check-runs`)) {
      return ok({ check_runs: contractGateRun ? [contractGateRun] : [] });
    }
    if (contractGateRun && endpoint === `repos/${REPO}/actions/jobs/${contractGateRun.id}`) {
      return ok({
        id: contractGateRun.id,
        run_id: 7000 + contractGateRun.id,
        name: contractGateRun.name,
        head_sha: contractGateRun.head_sha ?? pr.headRefOid,
        status: contractGateRun.status,
        conclusion: contractGateRun.conclusion,
        check_run_url: `https://api.github.com/repos/${REPO}/check-runs/${contractGateRun.id}`,
      });
    }
    if (contractGateRun && endpoint === `repos/${REPO}/actions/runs/${7000 + contractGateRun.id}`) {
      return ok({
        id: 7000 + contractGateRun.id,
        path: '.github/workflows/contract-gate.yml',
        event: 'pull_request_target',
        head_sha: pr.headRefOid,
        repository: { full_name: REPO },
        pull_requests: [{ number: pr.number, head: { sha: pr.headRefOid } }],
      });
    }
    if (contractGateRun && endpoint.startsWith(`repos/${REPO}/check-runs/${contractGateRun.id}/annotations`)) {
      return ok(annotations);
    }
    for (const [filePath, bytes] of Object.entries(headFiles)) {
      const encoded = filePath.split('/').map(encodeURIComponent).join('/');
      if (endpoint === `repos/${REPO}/contents/${encoded}?ref=${pr.headRefOid}`) {
        return ok(b64File(bytes));
      }
    }
    return { code: 1, stdout: '', stderr: `HTTP 404: ${endpoint}` };
  };
}

function extractInlineScript(job) {
  const run = job.steps[0].run;
  const m = run.match(/<<'JS'\n([\s\S]*)\nJS\s*$/);
  if (!m) throw new Error('Expected JS heredoc in workflow step');
  return m[1]
    .replace(/^\s*import\s+[\s\S]*?from\s+['"][^'"]+['"];?\s*$/gm, '')
    .replace(/^\s*const\s*\{[^}]*\}\s*=\s*await\s+import\(['"][^'"]+['"]\);?\s*$/gm, '');
}

async function runNativeGrantJob(pr, api, credential) {
  const doc = parseDocument(
    readFileSync(join(REPO_ROOT, '.github/workflows/self-gate.yml'), 'utf8'),
    { uniqueKeys: true },
  );
  expect(doc.errors).toEqual([]);
  const selfGate = doc.toJS();
  const code = extractInlineScript(selfGate.jobs['grant-valid']);
  const fn = new AsyncFunction(
    'process',
    'readFileSync',
    'appendFileSync',
    'console',
    'githubClient',
    'loadCredential',
    'paginated',
    'evaluatePasskeyGrant',
    'checkContractGateEnrolled',
    'tryContractAsGrant',
    'enforceRestrictedGrant',
    'classifyEnrollment',
    'MAX_COMMENT_PAGES',
    'MAX_FILE_PAGES',
    'MAX_PR_FILES',
    code,
  );
  const env = {
    GITHUB_EVENT_PATH: 'event.json',
    GITHUB_REPOSITORY: REPO,
    GITHUB_EVENT_NAME: 'pull_request',
    GITHUB_TOKEN: 'synthetic-token-not-a-secret',
    GRANT_POLL_MAX_MS: '0',
    GRANT_POLL_INTERVAL_MS: '0',
  };
  const logs = [];
  const errors = [];
  let exitCode = null;
  const sentinel = Symbol('exit');
  try {
    await fn(
      {
        env,
        exit: (c) => {
          exitCode = c ?? 0;
          throw sentinel;
        },
      },
      () => JSON.stringify({ pull_request: { number: pr.number, head: { sha: pr.head.sha } } }),
      () => {},
      {
        log: (...a) => logs.push(a.join(' ')),
        error: (...a) => errors.push(a.join(' ')),
      },
      () => api,
      async () => ({ credential }),
      paginated,
      evaluatePasskeyGrant,
      checkContractGateEnrolled,
      tryContractAsGrant,
      enforceRestrictedGrant,
      classifyEnrollment,
      MAX_COMMENT_PAGES,
      MAX_FILE_PAGES,
      MAX_PR_FILES,
    );
  } catch (err) {
    if (err !== sentinel) throw err;
  }
  return { exitCode, logs, errors };
}

describe('REQ-RCG-1: native grant-valid job and bin/grant-valid.mjs authorize signed restrictedFiles with no per-PR comment', () => {
  it('REQ-RCG-1 passes native sdlc / grant-valid job, tryContractAsGrant, enforceRestrictedGrant, and checkPullRequest with single-ticket and batch (approvePlans + mergeWhenReady) signatures', async () => {
    const auth = makeAuthenticator();
    const pr = makeEnrolledPr();

    // 1. Single-ticket contract grant with mergeGrant: true (no per-PR comment)
    const single = signSingleContractGrant(auth, { mergeGrant: true });
    const { api: singleApi } = makeFakeApi({
      pr,
      ledgerComments: [{ id: 1, body: single.line }],
      prComments: [],
      credential: auth.credential,
    });

    const cgRes = await tryContractAsGrant(
      singleApi,
      REPO,
      `/repos/${REPO}`,
      pr,
      pr.number,
      pr.head.sha,
      async () => ({ credential: auth.credential }),
      Date.now(),
    );
    expect(cgRes.optedIn).toBe(true);
    expect(cgRes.valid, cgRes.reason).toBe(true);
    expect(cgRes.restrictedAuthorized).toBe(true);

    const enf = await enforceRestrictedGrant(
      singleApi,
      REPO,
      `/repos/${REPO}`,
      pr,
      pr.number,
      pr.head.sha,
      null,
      [],
      async () => ({ credential: auth.credential }),
      Date.now,
    );
    expect(enf.ok, enf.reason).toBe(true);

    const nativeSingle = await runNativeGrantJob(pr, singleApi, auth.credential);
    expect(nativeSingle.exitCode, nativeSingle.errors.join('\n')).toBe(0);

    const checkRes = await checkPullRequest(singleApi, REPO, pr.number, {
      mode: 'passkey',
      credentialLoader: async () => ({ credential: auth.credential }),
    });
    expect(checkRes.valid, checkRes.reason).toBe(true);

    // 2. Batch contract grant with approvePlans: true + mergeWhenReady: true (no per-PR comment)
    const batch = signBatchContractGrant(auth, {
      permissions: { approvePlans: true, plannerAmendments: false, mergeWhenReady: true },
    });
    const { api: batchApi } = makeFakeApi({
      pr,
      ledgerComments: [{ id: 2, body: batch.line }],
      prComments: [],
      credential: auth.credential,
    });

    const nativeBatch = await runNativeGrantJob(pr, batchApi, auth.credential);
    expect(nativeBatch.exitCode, nativeBatch.errors.join('\n')).toBe(0);
  });
});

describe('REQ-RCG-2: native grant-valid job refuses unlisted locked file, hash mismatch, missing mergeWhenReady/approvePlans, failing proof, modified planner test, or out-of-scope file', () => {
  it('REQ-RCG-2 refuses every safety violation with no per-PR restricted-files comment', async () => {
    const auth = makeAuthenticator();
    const pr = makeEnrolledPr();
    const single = signSingleContractGrant(auth, { mergeGrant: true });

    // (a) Unlisted locked file changed alongside listed restricted file
    const { api: unlistedApi } = makeFakeApi({
      pr: makeEnrolledPr({ changedFiles: 3 }),
      files: [
        { filename: 'bin/grant-valid.mjs', status: 'modified', sha: BLOB_A },
        { filename: 'bin/merge-pr.mjs', status: 'modified', sha: BLOB_B },
        { filename: PLANNER_TEST_PATH, status: 'added', sha: BLOB_B },
      ],
      ledgerComments: [{ id: 1, body: single.line }],
      credential: auth.credential,
    });
    const unlistedJob = await runNativeGrantJob(
      makeEnrolledPr({ changedFiles: 3 }),
      unlistedApi,
      auth.credential,
    );
    expect(unlistedJob.exitCode).toBe(1);

    // (b) Contract hash mismatch (contract text changed after James signed)
    const wrongHash = signSingleContractGrant(auth, { hash: OTHER_HASH, mergeGrant: true });
    const { api: hashApi } = makeFakeApi({
      pr,
      ledgerComments: [{ id: 2, body: wrongHash.line }],
      credential: auth.credential,
    });
    const hashJob = await runNativeGrantJob(pr, hashApi, auth.credential);
    expect(hashJob.exitCode).toBe(1);

    // (c1) Missing mergeWhenReady (approvePlans: true, mergeWhenReady: false)
    const noMerge = signBatchContractGrant(auth, {
      permissions: { approvePlans: true, plannerAmendments: false, mergeWhenReady: false },
    });
    const { api: noMergeApi } = makeFakeApi({
      pr,
      ledgerComments: [{ id: 3, body: noMerge.line }],
      credential: auth.credential,
    });
    const noMergeJob = await runNativeGrantJob(pr, noMergeApi, auth.credential);
    expect(noMergeJob.exitCode).toBe(1);

    // (c2) Batch grant missing approvePlans (approvePlans: false, mergeWhenReady: true)
    const noApprovePlans = signBatchContractGrant(auth, {
      permissions: { approvePlans: false, plannerAmendments: false, mergeWhenReady: true },
    });
    const { api: noApproveApi } = makeFakeApi({
      pr,
      ledgerComments: [{ id: 4, body: noApprovePlans.line }],
      credential: auth.credential,
    });
    const noApproveJob = await runNativeGrantJob(pr, noApproveApi, auth.credential);
    expect(noApproveJob.exitCode).toBe(1);

    // (d) Failing contract-gate-enrolled proof
    const { api: failProofApi } = makeFakeApi({
      pr,
      ledgerComments: [{ id: 5, body: single.line }],
      contractGateRun: {
        id: 901,
        name: CONTRACT_GATE_ENROLLED_CHECK,
        status: 'completed',
        conclusion: 'failure',
        app: { id: 15368 },
      },
      credential: auth.credential,
    });
    const failProofJob = await runNativeGrantJob(pr, failProofApi, auth.credential);
    expect(failProofJob.exitCode).toBe(1);

    // (e) Modified planner test at PR head
    const { api: badTestApi } = makeFakeApi({
      pr,
      ledgerComments: [{ id: 6, body: single.line }],
      headFiles: { [PLANNER_TEST_PATH]: Buffer.from('tampered\n', 'utf8') },
      credential: auth.credential,
    });
    const badTestJob = await runNativeGrantJob(pr, badTestApi, auth.credential);
    expect(badTestJob.exitCode).toBe(1);

    // (f) Changed file outside allowed-files
    const { api: outOfScopeApi } = makeFakeApi({
      pr: makeEnrolledPr({ changedFiles: 3 }),
      files: [
        { filename: 'bin/grant-valid.mjs', status: 'modified', sha: BLOB_A },
        { filename: 'src/lib/unrelated.js', status: 'modified', sha: BLOB_B },
        { filename: PLANNER_TEST_PATH, status: 'added', sha: BLOB_B },
      ],
      ledgerComments: [{ id: 7, body: single.line }],
      credential: auth.credential,
    });
    const outOfScopeJob = await runNativeGrantJob(
      makeEnrolledPr({ changedFiles: 3 }),
      outOfScopeApi,
      auth.credential,
    );
    expect(outOfScopeJob.exitCode).toBe(1);
  });
});

describe('REQ-RCG-3: bin/merge-pr.mjs authorizes signed restrictedFiles with no per-PR comment and refuses violations', () => {
  it('REQ-RCG-3 passes verifiedContractGrantExists and verifiedRestrictedGrantExists when signed and listed, and fails closed on unlisted locked file, hash mismatch, missing permissions, or failing proof', async () => {
    const auth = makeAuthenticator();
    const pr = makeGraphqlPr();
    const batch = signBatchContractGrant(auth, {
      permissions: { approvePlans: true, plannerAmendments: false, mergeWhenReady: true },
    });

    // Valid restricted contract with no per-PR comment
    const okGh = makeFakeGh({
      pr,
      ledgerComments: [{ id: 1, body: batch.line }],
      prComments: [],
      credential: auth.credential,
    });
    const cgOk = await verifiedContractGrantExists({
      gh: okGh,
      repo: REPO,
      pr,
      head: HEAD_SHA,
      now: Date.now(),
    });
    expect(cgOk.ok, cgOk.why).toBe(true);
    expect(cgOk.restrictedAuthorized).toBe(true);

    const rgOk = await verifiedRestrictedGrantExists({
      gh: okGh,
      repo: REPO,
      pr,
      head: HEAD_SHA,
      now: Date.now,
    });
    expect(rgOk.ok, rgOk.why).toBe(true);

    // Unlisted locked file refused
    const unlistedPr = makeGraphqlPr({ changedFiles: 3 });
    const unlistedGh = makeFakeGh({
      pr: unlistedPr,
      files: [
        { filename: 'bin/grant-valid.mjs', status: 'modified', sha: BLOB_A },
        { filename: 'bin/merge-pr.mjs', status: 'modified', sha: BLOB_B },
        { filename: PLANNER_TEST_PATH, status: 'added', sha: BLOB_B },
      ],
      ledgerComments: [{ id: 1, body: batch.line }],
      credential: auth.credential,
    });
    const rgUnlisted = await verifiedRestrictedGrantExists({
      gh: unlistedGh,
      repo: REPO,
      pr: unlistedPr,
      head: HEAD_SHA,
      now: Date.now,
    });
    expect(rgUnlisted.ok).toBe(false);

    // Hash mismatch refused
    const wrongHash = signBatchContractGrant(auth, { hash: OTHER_HASH });
    const hashGh = makeFakeGh({
      pr,
      ledgerComments: [{ id: 2, body: wrongHash.line }],
      credential: auth.credential,
    });
    const rgHash = await verifiedRestrictedGrantExists({
      gh: hashGh,
      repo: REPO,
      pr,
      head: HEAD_SHA,
      now: Date.now,
    });
    expect(rgHash.ok).toBe(false);

    // Batch missing approvePlans refused
    const noApprove = signBatchContractGrant(auth, {
      permissions: { approvePlans: false, plannerAmendments: false, mergeWhenReady: true },
    });
    const noApproveGh = makeFakeGh({
      pr,
      ledgerComments: [{ id: 3, body: noApprove.line }],
      credential: auth.credential,
    });
    const rgNoApprove = await verifiedRestrictedGrantExists({
      gh: noApproveGh,
      repo: REPO,
      pr,
      head: HEAD_SHA,
      now: Date.now,
    });
    expect(rgNoApprove.ok).toBe(false);

    // Failing proof refused
    const failProofGh = makeFakeGh({
      pr,
      ledgerComments: [{ id: 4, body: batch.line }],
      contractGateRun: {
        id: 901,
        name: CONTRACT_GATE_ENROLLED_CHECK,
        status: 'completed',
        conclusion: 'failure',
        app: { id: 15368 },
      },
      credential: auth.credential,
    });
    const rgFailProof = await verifiedRestrictedGrantExists({
      gh: failProofGh,
      repo: REPO,
      pr,
      head: HEAD_SHA,
      now: Date.now,
    });
    expect(rgFailProof.ok).toBe(false);
  });
});

describe('REQ-RCG-4: evaluateContractAsGrant and hasRestrictedContractApproval enforce defense-in-depth invariants', () => {
  it('REQ-RCG-4 stays fail-closed by default, rejects batch approvals without approvePlans+mergeWhenReady, and rejects restricted-files outside allowed-files', async () => {
    const ts = timestamps();
    const pr = makeEnrolledPr();

    expect(hasRestrictedContractApproval({ mergeGrant: true })).toBe(true);
    expect(
      hasRestrictedContractApproval({
        mergeGrant: true,
        permissions: { approvePlans: true, plannerAmendments: false, mergeWhenReady: true },
      }),
    ).toBe(true);
    expect(
      hasRestrictedContractApproval({
        mergeGrant: true,
        permissions: { approvePlans: false, plannerAmendments: false, mergeWhenReady: true },
      }),
    ).toBe(false);
    expect(
      hasRestrictedContractApproval({
        mergeGrant: false,
        permissions: { approvePlans: true, plannerAmendments: false, mergeWhenReady: false },
      }),
    ).toBe(false);

    const baseInput = {
      pr,
      headCommitMessage: `feat: test\n\nTicket: ${TICKET}\n`,
      repo: REPO,
      head: HEAD_SHA,
      files: [
        { filename: 'bin/grant-valid.mjs', status: 'modified' },
        { filename: PLANNER_TEST_PATH, status: 'added' },
      ],
      contract: {
        hash: CONTRACT_HASH,
        'allowed-files': ['bin/grant-valid.mjs'],
        'restricted-files': ['bin/grant-valid.mjs'],
      },
      approval: {
        repo: REPO,
        ticket: TICKET,
        hash: CONTRACT_HASH,
        mergeGrant: true,
        approvedAt: ts.approvedAt,
        exp: ts.exp,
        plannerTests: PLANNER_TESTS,
      },
      lockedPatterns: LOCKED,
      contractGateResult: { ok: true, runId: 901 },
      readFileAtHead: async (p) => (p === PLANNER_TEST_PATH ? PLANNER_TEST_BYTES : null),
      now: ts.now,
    };

    // Default omitted restrictedGrantVerified stays fail-closed
    const defaultRes = await evaluateContractAsGrant(baseInput);
    expect(defaultRes.valid).toBe(false);
    expect(defaultRes.code).toBe('locked_path_changed');

    // Batch approval without approvePlans refused even if restrictedGrantVerified: true
    const noApproveRes = await evaluateContractAsGrant({
      ...baseInput,
      restrictedGrantVerified: true,
      approval: {
        ...baseInput.approval,
        permissions: { approvePlans: false, plannerAmendments: false, mergeWhenReady: true },
      },
    });
    expect(noApproveRes.valid).toBe(false);
    expect(noApproveRes.code).toBe('locked_path_changed');

    // Restricted file missing from allowed-files refused even if restrictedGrantVerified: true
    const notAllowedRes = await evaluateContractAsGrant({
      ...baseInput,
      restrictedGrantVerified: true,
      contract: {
        hash: CONTRACT_HASH,
        'allowed-files': ['src/lib/contract-as-grant.js'],
        'restricted-files': ['bin/grant-valid.mjs'],
      },
    });
    expect(notAllowedRes.valid).toBe(false);

    // Valid restricted contract reports restrictedAuthorized: true and restrictedFiles
    const okRes = await evaluateContractAsGrant({
      ...baseInput,
      restrictedGrantVerified: true,
    });
    expect(okRes.valid, okRes.reason).toBe(true);
    expect(okRes.restrictedAuthorized).toBe(true);
    expect(okRes.restrictedFiles).toEqual(['bin/grant-valid.mjs']);
  });
});

describe('REQ-RCG-5: per-PR sdlc-restricted-grant-v1 fallback and fork-PR refusal keep working', () => {
  it('REQ-RCG-5 accepts a valid per-PR sdlc-restricted-grant-v1 comment without any contract grant and refuses fork PRs', async () => {
    const auth = makeAuthenticator();
    const pr = makeEnrolledPr();
    const perPr = signPerPrRestrictedGrant(auth);
    const prComment = {
      id: 50,
      user: { login: 'sdlc-grant-relay[bot]', type: 'Bot' },
      performed_via_github_app: { id: 6317207 },
      body: `Restricted grant\n\n<!-- ${perPr.line} -->`,
    };

    // bin/grant-valid.mjs enforceRestrictedGrant accepts per-PR tap with empty ledger
    const { api } = makeFakeApi({
      pr,
      ledgerComments: [],
      prComments: [prComment],
      credential: auth.credential,
    });
    const enf = await enforceRestrictedGrant(
      api,
      REPO,
      `/repos/${REPO}`,
      pr,
      pr.number,
      pr.head.sha,
      null,
      [prComment],
      async () => ({ credential: auth.credential }),
      Date.now,
    );
    expect(enf.ok, enf.reason).toBe(true);

    // bin/merge-pr.mjs verifiedRestrictedGrantExists accepts per-PR tap with empty ledger
    const ghPr = makeGraphqlPr();
    const gh = makeFakeGh({
      pr: ghPr,
      ledgerComments: [],
      prComments: [prComment],
      credential: auth.credential,
    });
    const rg = await verifiedRestrictedGrantExists({
      gh,
      repo: REPO,
      pr: ghPr,
      head: HEAD_SHA,
      now: Date.now,
    });
    expect(rg.ok, rg.why).toBe(true);

    // Fork PR is still refused even if ledger has a contract grant
    const forkPr = makeEnrolledPr({ headRepo: 'attacker/agent-tools' });
    const single = signSingleContractGrant(auth, { mergeGrant: true });
    const { api: forkApi } = makeFakeApi({
      pr: forkPr,
      ledgerComments: [{ id: 1, body: single.line }],
      prComments: [],
      credential: auth.credential,
    });
    const forkEnf = await enforceRestrictedGrant(
      forkApi,
      REPO,
      `/repos/${REPO}`,
      forkPr,
      forkPr.number,
      forkPr.head.sha,
      null,
      [],
      async () => ({ credential: auth.credential }),
      Date.now,
    );
    expect(forkEnf.ok).toBe(false);
    expect(forkEnf.code).toBe('fork_pr');
  });
});

const tempDirs = [];
afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

function buildGateRepo({
  credential,
  changedFiles = {
    'bin/grant-valid.mjs': '// updated locked file\n',
    [PLANNER_TEST_PATH]: PLANNER_TEST_BYTES.toString('utf8'),
  },
  commitMessage = `feat: restricted gate test\n\nTicket: ${TICKET}\n`,
} = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'jam469-gate-'));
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
  const headBlob = git('rev-parse', `${headSha}:bin/grant-valid.mjs`);

  const pr = makeEnrolledPr({ sha: headSha, changedFiles: Object.keys(changedFiles).length });
  pr.base.sha = baseSha;
  const eventPath = join(cwd, 'event.json');
  writeFileSync(eventPath, JSON.stringify({ pull_request: pr }));
  const tokenFile = join(cwd, 'token.txt');
  writeFileSync(tokenFile, 'synthetic-gate-token');

  return { cwd, baseSha, headSha, headBlob, eventPath, tokenFile };
}

function makeGateFetch({
  headSha,
  prComments = [],
  ledgerComments = [],
  contractGateRun = {
    id: 901,
    name: CONTRACT_GATE_ENROLLED_CHECK,
    status: 'completed',
    conclusion: 'success',
    app: { id: 15368 },
  },
  annotations,
  failEndpoint = null,
} = {}) {
  const effectiveAnnotations = annotations ?? makeGateAnnotations({ head: headSha });
  return async (url) => {
    const s = String(url);
    if (failEndpoint && s.includes(failEndpoint)) {
      return new Response('server error', { status: 500 });
    }
    if (s.includes(`/repos/${REPO}/issues/${PR_NUM}/comments`)) {
      return new Response(JSON.stringify(prComments), { status: 200 });
    }
    if (s.includes(`/repos/${REPO}/issues/${LEDGER_ISSUE}/comments`)) {
      return new Response(JSON.stringify(ledgerComments), { status: 200 });
    }
    if (s.includes(`/repos/${REPO}/commits/${headSha}/check-runs`)) {
      return new Response(
        JSON.stringify({ check_runs: contractGateRun ? [contractGateRun] : [] }),
        { status: 200 },
      );
    }
    if (contractGateRun && s.includes(`/repos/${REPO}/actions/jobs/${contractGateRun.id}`)) {
      return new Response(
        JSON.stringify({
          id: contractGateRun.id,
          run_id: 7000 + contractGateRun.id,
          name: contractGateRun.name,
          head_sha: contractGateRun.head_sha ?? headSha,
          status: contractGateRun.status,
          conclusion: contractGateRun.conclusion,
          check_run_url: `https://api.github.com/repos/${REPO}/check-runs/${contractGateRun.id}`,
        }),
        { status: 200 },
      );
    }
    if (contractGateRun && s.includes(`/repos/${REPO}/actions/runs/${7000 + contractGateRun.id}`)) {
      return new Response(
        JSON.stringify({
          id: 7000 + contractGateRun.id,
          path: '.github/workflows/contract-gate.yml',
          event: 'pull_request_target',
          head_sha: headSha,
          repository: { full_name: REPO },
          pull_requests: [{ number: PR_NUM, head: { sha: headSha } }],
        }),
        { status: 200 },
      );
    }
    if (contractGateRun && s.includes(`/repos/${REPO}/check-runs/${contractGateRun.id}/annotations`)) {
      return new Response(JSON.stringify(effectiveAnnotations), { status: 200 });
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

describe('REQ-RCG-6: src/commands/ci.js restrictedGrantChecks (sdlc / gate protected-changes) authorizes signed restrictedFiles and fails closed on violations', () => {
  it('REQ-RCG-6 passes protected-changes for listed signed restricted file with no per-PR comment (and per-PR fallback), and fails closed on unlisted locked file, hash mismatch, missing mergeWhenReady/approvePlans, failing proof, or API read errors', async () => {
    const auth = makeAuthenticator();

    // 1. Passes with single-ticket contract grant (mergeGrant: true) and no per-PR comment
    const okRepo = buildGateRepo({ credential: auth.credential });
    const single = signSingleContractGrant(auth, { mergeGrant: true });
    const okSingle = await runGateProtectedChanges({
      ...okRepo,
      fetchImpl: makeGateFetch({
        headSha: okRepo.headSha,
        ledgerComments: [{ id: 1, body: single.line }],
      }),
    });
    expect(okSingle.check?.status, okSingle.check?.message).toBe('pass');
    expect(okSingle.tokenFileExists).toBe(false);

    // 2. Passes with batch contract grant (approvePlans: true + mergeWhenReady: true) and no per-PR comment
    const okBatchRepo = buildGateRepo({ credential: auth.credential });
    const batch = signBatchContractGrant(auth, {
      permissions: { approvePlans: true, plannerAmendments: false, mergeWhenReady: true },
    });
    const okBatch = await runGateProtectedChanges({
      ...okBatchRepo,
      fetchImpl: makeGateFetch({
        headSha: okBatchRepo.headSha,
        ledgerComments: [{ id: 2, body: batch.line }],
      }),
    });
    expect(okBatch.check?.status, okBatch.check?.message).toBe('pass');
    expect(okBatch.tokenFileExists).toBe(false);

    // 3. Fails closed when an unlisted locked file (bin/merge-pr.mjs) is also changed
    const unlistedRepo = buildGateRepo({
      credential: auth.credential,
      changedFiles: {
        'bin/grant-valid.mjs': '// updated locked file\n',
        'bin/merge-pr.mjs': '// unlisted locked file\n',
        [PLANNER_TEST_PATH]: PLANNER_TEST_BYTES.toString('utf8'),
      },
    });
    const unlistedRes = await runGateProtectedChanges({
      ...unlistedRepo,
      fetchImpl: makeGateFetch({
        headSha: unlistedRepo.headSha,
        ledgerComments: [{ id: 3, body: batch.line }],
      }),
    });
    expect(unlistedRes.check?.status).toBe('fail');
    expect(unlistedRes.tokenFileExists).toBe(false);

    // 4. Fails closed on contract hash mismatch
    const hashRepo = buildGateRepo({ credential: auth.credential });
    const wrongHash = signSingleContractGrant(auth, { hash: OTHER_HASH, mergeGrant: true });
    const hashRes = await runGateProtectedChanges({
      ...hashRepo,
      fetchImpl: makeGateFetch({
        headSha: hashRepo.headSha,
        ledgerComments: [{ id: 4, body: wrongHash.line }],
      }),
    });
    expect(hashRes.check?.status).toBe('fail');

    // 5. Fails closed when mergeWhenReady is false or batch approvePlans is false
    const noMergeRepo = buildGateRepo({ credential: auth.credential });
    const noMerge = signBatchContractGrant(auth, {
      permissions: { approvePlans: true, plannerAmendments: false, mergeWhenReady: false },
    });
    const noMergeRes = await runGateProtectedChanges({
      ...noMergeRepo,
      fetchImpl: makeGateFetch({
        headSha: noMergeRepo.headSha,
        ledgerComments: [{ id: 5, body: noMerge.line }],
      }),
    });
    expect(noMergeRes.check?.status).toBe('fail');

    const noApproveRepo = buildGateRepo({ credential: auth.credential });
    const noApprove = signBatchContractGrant(auth, {
      permissions: { approvePlans: false, plannerAmendments: false, mergeWhenReady: true },
    });
    const noApproveRes = await runGateProtectedChanges({
      ...noApproveRepo,
      fetchImpl: makeGateFetch({
        headSha: noApproveRepo.headSha,
        ledgerComments: [{ id: 6, body: noApprove.line }],
      }),
    });
    expect(noApproveRes.check?.status).toBe('fail');

    // 6. Fails closed on failing contract-gate-enrolled proof
    const failProofRepo = buildGateRepo({ credential: auth.credential });
    const failProofRes = await runGateProtectedChanges({
      ...failProofRepo,
      fetchImpl: makeGateFetch({
        headSha: failProofRepo.headSha,
        ledgerComments: [{ id: 7, body: batch.line }],
        contractGateRun: {
          id: 901,
          name: CONTRACT_GATE_ENROLLED_CHECK,
          status: 'completed',
          conclusion: 'failure',
          app: { id: 15368 },
        },
      }),
    });
    expect(failProofRes.check?.status).toBe('fail');

    // 7. Fails closed on GitHub API read error (ledger HTTP 500) and still deletes token file
    const errRepo = buildGateRepo({ credential: auth.credential });
    const errRes = await runGateProtectedChanges({
      ...errRepo,
      fetchImpl: makeGateFetch({
        headSha: errRepo.headSha,
        ledgerComments: [{ id: 8, body: batch.line }],
        failEndpoint: `/issues/${LEDGER_ISSUE}/comments`,
      }),
    });
    expect(errRes.check?.status).toBe('fail');
    expect(errRes.tokenFileExists).toBe(false);

    // 8. Per-PR sdlc-restricted-grant-v1 fallback still passes with empty ledger
    const fallbackRepo = buildGateRepo({ credential: auth.credential });
    const perPr = signPerPrRestrictedGrant(auth, {
      head: fallbackRepo.headSha,
      files: [{ path: 'bin/grant-valid.mjs', sha: fallbackRepo.headBlob, status: 'modified' }],
    });
    const fallbackRes = await runGateProtectedChanges({
      ...fallbackRepo,
      fetchImpl: makeGateFetch({
        headSha: fallbackRepo.headSha,
        prComments: [
          {
            id: 50,
            user: { login: 'sdlc-grant-relay[bot]', type: 'Bot' },
            performed_via_github_app: { id: 6317207 },
            body: `Restricted grant\n\n<!-- ${perPr.line} -->`,
          },
        ],
        ledgerComments: [],
      }),
    });
    expect(fallbackRes.check?.status, fallbackRes.check?.message).toBe('pass');
    expect(fallbackRes.tokenFileExists).toBe(false);
  });
});
