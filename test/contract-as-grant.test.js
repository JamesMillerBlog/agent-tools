import { execFileSync } from 'node:child_process';
import { createHash, sign } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { parseDocument } from 'yaml';
import { makeAuthenticator, b64u, sha256 } from './fixtures/soft-authenticator.js';
import { encodeGrant } from '../src/lib/grant.js';
import {
  CONTRACT_GRANT_PREFIX,
  canonicalContract,
  contractGrantPayload,
  validateContract,
} from '../src/lib/contract-format.js';
import {
  encodeContractGrant,
  parseContractGrant,
  verifyContractGrant,
} from '../src/lib/contract-grant.js';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const PATCH_PATH = join(REPO_ROOT, 'patches/contract-as-grant/agent-tools.patch');
const REPO = 'JamesMillerBlog/agent-tools';
const OTHER_REPO = 'JamesMillerBlog/blog';
const TICKET = 'JAM-390';
const HEAD_SHA = 'a'.repeat(40);
const BASE_SHA = 'b'.repeat(40);
const CONTRACT_HASH = '1'.repeat(64);
const STALE_HASH = '2'.repeat(64);
const NOW = Date.parse('2026-12-23T12:00:00.000Z');
const APPROVED_AT = '2026-12-23T06:00:00.000Z';
const NEWER_APPROVED_AT = '2026-12-23T09:00:00.000Z';
const EXP_VALID = '2026-12-24T05:00:00.000Z';
const EXP_EXPIRED = '2026-12-23T11:59:59.000Z';
const EXP_OVER_24H = '2026-12-25T12:00:00.000Z';

const TEST_FILE_PATH = 'test/feature.test.js';
const TEST_FILE_BYTES = Buffer.from('import { expect, it } from "vitest"; it("works", () => expect(1).toBe(1));\n', 'utf8');
const TEST_FILE_SHA = createHash('sha256').update(TEST_FILE_BYTES).digest('hex');
const PLANNER_TESTS = [{ path: TEST_FILE_PATH, sha256: TEST_FILE_SHA }];
const ALLOWED_FILES = ['src/lib/feature.js'];
const GATE_OUTPUT_TITLE = 'sdlc-contract-gate-output-v1';

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
const cleanups = [];
let patchedDirCache = null;

afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

function getPatchedDir() {
  if (patchedDirCache) return patchedDirCache;
  const liveGrantValid = readFileSync(join(REPO_ROOT, 'bin/grant-valid.mjs'), 'utf8');
  if (liveGrantValid.includes('export async function tryContractAsGrant')) {
    patchedDirCache = REPO_ROOT;
    return patchedDirCache;
  }
  if (!existsSync(PATCH_PATH)) {
    throw new Error(`Missing required admin patch: ${PATCH_PATH}`);
  }
  const dir = mkdtempSync(join(tmpdir(), 'cgrant-'));
  cleanups.push(dir);
  for (const d of ['bin', 'src', 'rules', 'relay', 'grant-page-src', '.github', '.sdlc', 'patches/proofs-activation-v3', 'test']) {
    if (existsSync(join(REPO_ROOT, d))) {
      cpSync(join(REPO_ROOT, d), join(dir, d), { recursive: true });
    }
  }
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ type: 'module' }));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['apply', '--check', PATCH_PATH], { cwd: dir });
  execFileSync('git', ['apply', PATCH_PATH], { cwd: dir });
  patchedDirCache = dir;
  return patchedDirCache;
}

function makeGateAnnotation({
  repo = REPO,
  ticket = TICKET,
  head = HEAD_SHA,
  hash = CONTRACT_HASH,
  allowedFiles = ALLOWED_FILES,
} = {}) {
  return {
    annotation_level: 'notice',
    title: GATE_OUTPUT_TITLE,
    message: canonicalContract({
      v: 1,
      repo,
      ticket,
      head,
      hash,
      allowedFiles,
    }),
  };
}

function makeContractGateRun({
  id = 901,
  status = 'completed',
  conclusion = 'success',
  appId = 15368,
} = {}) {
  return {
    id,
    name: 'contract-gate-enrolled',
    status,
    conclusion,
    app: { id: appId },
  };
}

function signContractApproval(auth, {
  repo = REPO,
  ticket = TICKET,
  hash = CONTRACT_HASH,
  approvedAt = APPROVED_AT,
  exp = EXP_VALID,
  mergeGrant,
  plannerTests,
} = {}) {
  const base = { kind: 'contract', repo, ticket, hash, approvedAt, exp };
  if (mergeGrant !== undefined) base.mergeGrant = mergeGrant;
  if (plannerTests !== undefined) base.plannerTests = plannerTests;
  const payload = contractGrantPayload(base);
  const challenge = sha256(Buffer.from(payload, 'utf8')).toString('base64url');
  const authData = Buffer.concat([sha256(auth.credential.rpId), Buffer.from([0x05]), Buffer.alloc(4)]);
  const cd = Buffer.from(JSON.stringify({
    type: 'webauthn.get',
    challenge,
    origin: auth.credential.origin,
  }), 'utf8');
  const signature = sign('sha256', Buffer.concat([authData, sha256(cd)]), auth.privateKey);
  const grant = {
    ...base,
    credId: auth.credential.credentialId,
    authenticatorData: b64u(authData),
    clientDataJSON: b64u(cd),
    signature: b64u(signature),
  };
  return { grant, line: encodeContractGrant(grant) };
}

function makeEnrolledPr({ number = 42, sha = HEAD_SHA, ticket = TICKET, repo = REPO } = {}) {
  return {
    number,
    state: 'open',
    changed_files: 2,
    body: `## Summary\nImplement feature.\n\n## Verification\nRan vitest.\n\n## Risks\nLow.\n\nTicket: [${ticket}](https://linear.app/james-miller-home-lab/issue/${ticket})\n`,
    base: { ref: 'main', sha: BASE_SHA, repo: { full_name: repo } },
    head: { sha, ref: `sdlc/${ticket}/impl`, repo: { full_name: repo } },
    user: { login: 'agent-sdlc-tools[bot]', type: 'Bot' },
  };
}

function makeNonEnrolledPr({ number = 43, sha = HEAD_SHA, repo = REPO } = {}) {
  return {
    number,
    state: 'open',
    changed_files: 1,
    body: '## Summary\nHuman docs tweak.\n\n## Verification\nChecked locally.\n\n## Risks\nNone.\n',
    base: { ref: 'main', sha: BASE_SHA, repo: { full_name: repo } },
    head: { sha, ref: 'docs/tweak', repo: { full_name: repo } },
    user: { login: 'JamesMillerBlog', type: 'User' },
  };
}

function b64File(content) {
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
  return { type: 'file', encoding: 'base64', content: buf.toString('base64') };
}

function makeGrantValidApi({
  pr,
  headCommitMessage = `feat: implement\n\nTicket: ${TICKET}\n`,
  files = [
    { filename: 'src/lib/feature.js', status: 'modified' },
    { filename: TEST_FILE_PATH, status: 'added' },
  ],
  prComments = [],
  ledgerComments = [],
  reviews = [],
  contractGateRuns = [makeContractGateRun()],
  contractGateAnnotations = [makeGateAnnotation()],
  headFiles = { [TEST_FILE_PATH]: TEST_FILE_BYTES },
  credential,
  protectedPaths = '.github/workflows/**\n.sdlc/**\nbin/grant-valid.mjs\n',
} = {}) {
  const writes = [];
  const grantRuns = [];
  let nextId = 700;

  const api = async (p, method = 'GET', body) => {
    if (method === 'POST' && p.endsWith('/check-runs')) {
      const created = { id: ++nextId, app: { id: 15368 }, ...structuredClone(body) };
      writes.push({ method, path: p, body: structuredClone(body), id: created.id });
      grantRuns.push(created);
      return created;
    }
    if (method === 'PATCH' && /\/check-runs\/\d+$/.test(p)) {
      writes.push({ method, path: p, body: structuredClone(body) });
      return { id: Number(p.split('/').pop()), ...structuredClone(body) };
    }
    if (p === `/repos/${REPO}`) return { full_name: REPO, default_branch: 'main' };
    if (p.startsWith(`/repos/${REPO}/commits/main`)) return { sha: BASE_SHA };
    if (p === `/repos/${REPO}/commits/${pr.head.sha}`) return { sha: pr.head.sha, commit: { message: headCommitMessage } };
    if (p.includes('check_name=contract-gate-enrolled')) return { check_runs: contractGateRuns };
    const jobMatch = /^\/repos\/[^/]+\/[^/]+\/actions\/jobs\/(\d+)$/.exec(p);
    if (jobMatch) {
      const id = Number(jobMatch[1]);
      const cr = contractGateRuns.find(r => r.id === id) ?? { id, name: 'contract-gate-enrolled', status: 'completed', conclusion: 'success' };
      return {
        id,
        run_id: 7000 + id,
        name: cr.name,
        head_sha: cr.head_sha ?? pr.head.sha,
        status: cr.status,
        conclusion: cr.conclusion,
        check_run_url: `https://api.github.com/repos/${REPO}/check-runs/${id}`,
      };
    }
    const runMatch = /^\/repos\/[^/]+\/[^/]+\/actions\/runs\/(\d+)$/.exec(p);
    if (runMatch) {
      const runId = Number(runMatch[1]);
      return {
        id: runId,
        path: '.github/workflows/contract-gate.yml',
        event: 'pull_request_target',
        head_sha: pr.head.sha,
        repository: { full_name: REPO },
        pull_requests: [{ number: pr.number, head: { sha: pr.head.sha } }],
      };
    }
    if (/\/check-runs\/\d+\/annotations/.test(p)) return contractGateAnnotations;
    if (p.includes('check_name=sdlc')) return { check_runs: grantRuns };
    if (p.includes('/contents/rules/contract-grants.json')) return b64File(JSON.stringify({ v: 1, ledgerIssue: 115 }));
    if (p.includes('/contents/rules/grant-credential.json')) return b64File(JSON.stringify(credential));
    if (p.includes('/contents/.sdlc/protected-paths')) return b64File(protectedPaths);
    if (p.includes('/contents/')) {
      const m = /\/contents\/([^?]+)\?ref=([a-f0-9]{40})/.exec(p);
      if (m && headFiles[decodeURIComponent(m[1])] !== undefined) {
        return b64File(headFiles[decodeURIComponent(m[1])]);
      }
      throw new Error('GitHub API GET failed: HTTP 404');
    }
    if (p === `/repos/${REPO}/issues/115`) return { number: 115 };
    if (p.startsWith(`/repos/${REPO}/issues/115/comments`)) return ledgerComments;
    if (p.startsWith(`/repos/${REPO}/issues/${pr.number}/comments`)) return prComments;
    if (p.startsWith(`/repos/${REPO}/pulls/${pr.number}/files`)) return files;
    if (p.startsWith(`/repos/${REPO}/pulls?state=open`)) return [pr];
    if (p === `/repos/${REPO}/pulls/${pr.number}`) return pr;
    if (p.includes('/reviews')) return reviews;
    return [];
  };
  return { api, writes, grantRuns };
}

function extractHeredoc(run) {
  const m = run.match(/<<'JS'\n([\s\S]*)\nJS\s*$/);
  if (!m) throw new Error('Expected JS heredoc in workflow step');
  return m[1]
    .replace(/^\s*import\s+[\s\S]*?from\s+['"][^'"]+['"];?\s*$/gm, '')
    .replace(/^\s*const\s*\{[^}]*\}\s*=\s*await\s+import\(['"][^'"]+['"]\);?\s*$/gm, '');
}

describe('REQ-CGRANT-1: signed opt-in mergeGrant and plannerTests in sdlc-contract-grant-v1', () => {
  it('REQ-CGRANT-1 accepts opted-in approval with mergeGrant:true and plannerTests, and treats legacy v1 as not opted in', () => {
    const auth = makeAuthenticator();
    const legacy = signContractApproval(auth);
    const legacyRes = verifyContractGrant(legacy.line, auth.credential, { repo: REPO, ticket: TICKET, hash: CONTRACT_HASH }, NOW);
    expect(legacyRes.valid).toBe(true);
    expect(legacyRes.grant.mergeGrant).toBeUndefined();
    expect(legacyRes.mergeGrant).toBe(false);

    const opted = signContractApproval(auth, { mergeGrant: true, plannerTests: PLANNER_TESTS });
    const optedRes = verifyContractGrant(opted.line, auth.credential, { repo: REPO, ticket: TICKET, hash: CONTRACT_HASH }, NOW);
    expect(optedRes.valid).toBe(true);
    expect(optedRes.grant.mergeGrant).toBe(true);
    expect(optedRes.mergeGrant).toBe(true);
    expect(optedRes.grant.plannerTests).toEqual(PLANNER_TESTS);
  });

  it('REQ-CGRANT-1 rejects forging mergeGrant:true onto a legacy approval, stripping mergeGrant:true, or setting mergeGrant:false', () => {
    const auth = makeAuthenticator();
    const legacy = signContractApproval(auth);
    const forgedLine = encodeContractGrant({ ...legacy.grant, mergeGrant: true });
    expect(verifyContractGrant(forgedLine, auth.credential, { repo: REPO, ticket: TICKET, hash: CONTRACT_HASH }, NOW).valid).toBe(false);

    const opted = signContractApproval(auth, { mergeGrant: true, plannerTests: PLANNER_TESTS });
    const stripped = { ...opted.grant };
    delete stripped.mergeGrant;
    expect(verifyContractGrant(encodeContractGrant(stripped), auth.credential, { repo: REPO, ticket: TICKET, hash: CONTRACT_HASH }, NOW).valid).toBe(false);

    const falseGrant = { ...legacy.grant, mergeGrant: false };
    expect(() => parseContractGrant(encodeContractGrant(falseGrant))).toThrow();
  });
});

describe('REQ-CGRANT-2: live expiry enforcement on opted-in mergeGrant approvals (compatible with JAM-389 and JAM-410)', () => {
  it('REQ-CGRANT-2 accepts an unexpired 23h opted-in approval and rejects expired or >24h opted-in approvals when requireMergeGrant is true', () => {
    const auth = makeAuthenticator();
    const ok = signContractApproval(auth, { exp: EXP_VALID, mergeGrant: true, plannerTests: PLANNER_TESTS });
    const okRes = verifyContractGrant(ok.line, auth.credential, { repo: REPO, ticket: TICKET, hash: CONTRACT_HASH, requireMergeGrant: true }, NOW);
    expect(okRes.valid).toBe(true);

    const expired = signContractApproval(auth, { exp: EXP_EXPIRED, mergeGrant: true, plannerTests: PLANNER_TESTS });
    expect(verifyContractGrant(expired.line, auth.credential, { repo: REPO, ticket: TICKET, hash: CONTRACT_HASH, requireMergeGrant: true }, NOW).valid).toBe(false);

    const tooLong = signContractApproval(auth, { exp: EXP_OVER_24H, mergeGrant: true, plannerTests: PLANNER_TESTS });
    expect(verifyContractGrant(tooLong.line, auth.credential, { repo: REPO, ticket: TICKET, hash: CONTRACT_HASH, requireMergeGrant: true }, NOW).valid).toBe(false);
  });
});

describe('REQ-CGRANT-3: bin/grant-valid.mjs binds contract-as-grant to machine-readable contract-gate-enrolled annotations (CWE-863)', () => {
  it('REQ-CGRANT-3 returns valid:true when gate annotation matches opted-in approval and fails closed on missing/malformed annotation, stale-hash approval, or out-of-scope file', async () => {
    const dir = getPatchedDir();
    const gv = await import(pathToFileURL(join(dir, 'bin/grant-valid.mjs')).href);
    const auth = makeAuthenticator();
    const opted = signContractApproval(auth, { mergeGrant: true, plannerTests: PLANNER_TESTS });
    const pr = makeEnrolledPr();

    // 1. Valid gate annotation matching opted-in approval -> passes without sdlc-grant-v2
    const fakeOk = makeGrantValidApi({
      pr,
      prComments: [],
      ledgerComments: [{ id: 501, body: `Contract ${TICKET}: ${CONTRACT_HASH}\n\n${opted.line}` }],
      contractGateRuns: [makeContractGateRun()],
      contractGateAnnotations: [makeGateAnnotation()],
      credential: auth.credential,
    });
    const resOk = await gv.checkPullRequest(fakeOk.api, REPO, pr.number, {
      mode: 'passkey',
      now: () => NOW,
      credentialLoader: async () => ({ credential: auth.credential }),
    });
    expect(resOk.valid).toBe(true);
    expect(resOk.grantType).toBe('contract');
    expect(fakeOk.writes.some(w => w.method === 'POST' && w.body.conclusion === 'success')).toBe(true);

    // 2. Missing machine-readable gate annotation -> MUST fail closed (never pass with contract: null)
    const fakeMissingOut = makeGrantValidApi({
      pr,
      prComments: [],
      ledgerComments: [{ id: 501, body: `Contract ${TICKET}: ${CONTRACT_HASH}\n\n${opted.line}` }],
      contractGateRuns: [makeContractGateRun()],
      contractGateAnnotations: [],
      credential: auth.credential,
    });
    const resMissingOut = await gv.checkPullRequest(fakeMissingOut.api, REPO, pr.number, {
      mode: 'passkey',
      now: () => NOW,
      credentialLoader: async () => ({ credential: auth.credential }),
    });
    expect(resMissingOut.valid).toBe(false);
    expect(resMissingOut.code).toMatch(/contract_gate_output/);

    // 3. Malformed machine-readable gate annotation -> MUST fail closed
    const fakeBadOut = makeGrantValidApi({
      pr,
      prComments: [],
      ledgerComments: [{ id: 501, body: `Contract ${TICKET}: ${CONTRACT_HASH}\n\n${opted.line}` }],
      contractGateRuns: [makeContractGateRun()],
      contractGateAnnotations: [{ annotation_level: 'notice', title: GATE_OUTPUT_TITLE, message: '{not-json' }],
      credential: auth.credential,
    });
    const resBadOut = await gv.checkPullRequest(fakeBadOut.api, REPO, pr.number, {
      mode: 'passkey',
      now: () => NOW,
      credentialLoader: async () => ({ credential: auth.credential }),
    });
    expect(resBadOut.valid).toBe(false);
    expect(resBadOut.code).toMatch(/contract_gate_output/);

    // 4. CWE-863 stale-hash attack: newer opted-in approval for STALE_HASH while gate validated CONTRACT_HASH
    const currentNonOpted = signContractApproval(auth, { hash: CONTRACT_HASH, approvedAt: APPROVED_AT });
    const newerStaleOpted = signContractApproval(auth, {
      hash: STALE_HASH,
      approvedAt: NEWER_APPROVED_AT,
      mergeGrant: true,
      plannerTests: PLANNER_TESTS,
    });
    const fakeStale = makeGrantValidApi({
      pr,
      prComments: [],
      ledgerComments: [
        { id: 501, body: `Contract ${TICKET}: ${CONTRACT_HASH}\n\n${currentNonOpted.line}` },
        { id: 502, body: `Contract ${TICKET}: ${STALE_HASH}\n\n${newerStaleOpted.line}` },
      ],
      contractGateRuns: [makeContractGateRun()],
      contractGateAnnotations: [makeGateAnnotation({ hash: CONTRACT_HASH })],
      credential: auth.credential,
    });
    const resStale = await gv.checkPullRequest(fakeStale.api, REPO, pr.number, {
      mode: 'passkey',
      now: () => NOW,
      credentialLoader: async () => ({ credential: auth.credential }),
    });
    expect(resStale.valid).toBe(false);

    // 5. Scope enforcement via gate-validated allowedFiles: file outside allowedFiles fails closed
    const fakeOutOfScope = makeGrantValidApi({
      pr: { ...pr, changed_files: 3 },
      files: [
        { filename: 'src/lib/feature.js', status: 'modified' },
        { filename: TEST_FILE_PATH, status: 'added' },
        { filename: 'src/lib/unrelated.js', status: 'modified' },
      ],
      prComments: [],
      ledgerComments: [{ id: 501, body: `Contract ${TICKET}: ${CONTRACT_HASH}\n\n${opted.line}` }],
      contractGateRuns: [makeContractGateRun()],
      contractGateAnnotations: [makeGateAnnotation()],
      credential: auth.credential,
    });
    const resScope = await gv.checkPullRequest(fakeOutOfScope.api, REPO, pr.number, {
      mode: 'passkey',
      now: () => NOW,
      credentialLoader: async () => ({ credential: auth.credential }),
    });
    expect(resScope.valid).toBe(false);
    expect(resScope.code).toBe('scope_exceeded');
  });
});

describe('REQ-CGRANT-4: default stays per-PR passkey grant and credential lookup failure falls back to human review', () => {
  it('REQ-CGRANT-4 keeps enrolled PR pending when contract approval lacks mergeGrant:true and requires sdlc-grant-v2 for non-enrolled PRs', async () => {
    const dir = getPatchedDir();
    const gv = await import(pathToFileURL(join(dir, 'bin/grant-valid.mjs')).href);
    const auth = makeAuthenticator();
    const notOpted = signContractApproval(auth);
    const pr = makeEnrolledPr();
    const fake = makeGrantValidApi({
      pr,
      prComments: [],
      ledgerComments: [{ id: 502, body: `Contract ${TICKET}: ${CONTRACT_HASH}\n\n${notOpted.line}` }],
      credential: auth.credential,
    });
    const res = await gv.checkPullRequest(fake.api, REPO, pr.number, {
      mode: 'passkey',
      now: () => NOW,
      credentialLoader: async () => ({ credential: auth.credential }),
    });
    expect(res.valid).toBe(false);
    expect(res.state).toBe('pending');

    const nonEnrolled = makeNonEnrolledPr();
    const fakeNoGrant = makeGrantValidApi({ pr: nonEnrolled, prComments: [], credential: auth.credential });
    const r1 = await gv.checkPullRequest(fakeNoGrant.api, REPO, nonEnrolled.number, {
      mode: 'passkey',
      now: () => NOW,
      credentialLoader: async () => ({ credential: auth.credential }),
    });
    expect(r1.valid).toBe(false);
    expect(r1.state).toBe('pending');

    const v2 = encodeGrant(auth.assert({ entries: [{ repo: REPO, pr: nonEnrolled.number, sha: HEAD_SHA }], exp: '2026-12-23T18:00:00.000Z' }));
    const fakeWithGrant = makeGrantValidApi({ pr: nonEnrolled, prComments: [{ id: 10, body: `<!-- ${v2} -->` }], credential: auth.credential });
    const r2 = await gv.checkPullRequest(fakeWithGrant.api, REPO, nonEnrolled.number, {
      mode: 'passkey',
      now: () => NOW,
      credentialLoader: async () => ({ credential: auth.credential }),
    });
    expect(r2.valid).toBe(true);
  });

  it('REQ-CGRANT-4 falls back to legacy human review in mode:either when optional credential lookup throws during tryContractAsGrant', async () => {
    const dir = getPatchedDir();
    const gv = await import(pathToFileURL(join(dir, 'bin/grant-valid.mjs')).href);
    const auth = makeAuthenticator();
    const notOpted = signContractApproval(auth);
    const pr = makeEnrolledPr();
    const fake = makeGrantValidApi({
      pr,
      prComments: [],
      ledgerComments: [{ id: 502, body: `Contract ${TICKET}: ${CONTRACT_HASH}\n\n${notOpted.line}` }],
      reviews: [
        {
          id: 9001,
          user: { login: 'JamesMillerBlog', type: 'User' },
          state: 'APPROVED',
          commit_id: HEAD_SHA,
          body: `sdlc-grant:${HEAD_SHA}`,
          submitted_at: '2026-12-23T11:00:00Z',
        },
      ],
      contractGateRuns: [makeContractGateRun()],
      contractGateAnnotations: [makeGateAnnotation()],
      credential: auth.credential,
    });
    const res = await gv.checkPullRequest(fake.api, REPO, pr.number, {
      mode: 'either',
      now: () => NOW,
      credentialLoader: async () => {
        throw new Error('GitHub API GET failed: HTTP 500');
      },
    });
    expect(res.valid).toBe(true);
    expect(res.reviewId).toBe(9001);
  });
});

describe('REQ-CGRANT-5: planner tests immutability fails closed on modification, deletion, or empty list', () => {
  it('REQ-CGRANT-5 fails with planner_tests_modified when planner test bytes differ or file is missing, and planner_tests_missing when empty', async () => {
    const cag = await import('../src/lib/contract-as-grant.js');
    const modified = await cag.verifyPlannerTestsUnchanged(PLANNER_TESTS, async () => Buffer.from('tampered test\n', 'utf8'));
    expect(modified.ok).toBe(false);
    expect(modified.code).toBe('planner_tests_modified');

    const missing = await cag.verifyPlannerTestsUnchanged(PLANNER_TESTS, async () => null);
    expect(missing.ok).toBe(false);
    expect(missing.code).toBe('planner_tests_modified');

    const empty = await cag.verifyPlannerTestsUnchanged([], async () => TEST_FILE_BYTES);
    expect(empty.ok).toBe(false);
    expect(empty.code).toBe('planner_tests_missing');

    const ok = await cag.verifyPlannerTestsUnchanged(PLANNER_TESTS, async () => TEST_FILE_BYTES);
    expect(ok.ok).toBe(true);
  });
});

describe('REQ-CGRANT-6: scope, locked-path, null-contract, hash-mismatch, and cross-ticket/repo replay defenses', () => {
  it('REQ-CGRANT-6 fails closed on null contract, out-of-scope file, locked path, contract hash mismatch, or ticket/repo mismatch', async () => {
    const cag = await import('../src/lib/contract-as-grant.js');
    const auth = makeAuthenticator();
    const opted = signContractApproval(auth, { mergeGrant: true, plannerTests: PLANNER_TESTS });
    const pr = makeEnrolledPr();
    const baseInput = {
      pr,
      headCommitMessage: `feat: impl\n\nTicket: ${TICKET}\n`,
      repo: REPO,
      head: HEAD_SHA,
      files: [{ filename: 'src/lib/feature.js', status: 'modified' }, { filename: TEST_FILE_PATH, status: 'added' }],
      filesTruncated: false,
      contract: { hash: CONTRACT_HASH, 'allowed-files': ALLOWED_FILES },
      approval: opted.grant,
      lockedPatterns: ['.github/workflows/**', '.sdlc/**', 'bin/grant-valid.mjs'],
      contractGateResult: { ok: true },
      readFileAtHead: async () => TEST_FILE_BYTES,
      now: NOW,
    };

    // Null contract MUST fail closed (CWE-863)
    const nullContractRes = await cag.evaluateContractAsGrant({
      ...baseInput,
      contract: null,
    });
    expect(nullContractRes.valid).toBe(false);
    expect(nullContractRes.code).toMatch(/contract_gate_output|contract_missing/);

    const lockedRes = await cag.evaluateContractAsGrant({
      ...baseInput,
      files: [...baseInput.files, { filename: 'bin/grant-valid.mjs', status: 'modified' }],
    });
    expect(lockedRes.valid).toBe(false);
    expect(lockedRes.code).toBe('locked_path_changed');

    const scopeRes = await cag.evaluateContractAsGrant({
      ...baseInput,
      files: [...baseInput.files, { filename: 'src/lib/unrelated.js', status: 'modified' }],
    });
    expect(scopeRes.valid).toBe(false);
    expect(scopeRes.code).toBe('scope_exceeded');

    const hashRes = await cag.evaluateContractAsGrant({
      ...baseInput,
      contract: { hash: STALE_HASH, 'allowed-files': ALLOWED_FILES },
    });
    expect(hashRes.valid).toBe(false);
    expect(hashRes.code).toBe('contract_hash_mismatch');

    const wrongRepoApproval = signContractApproval(auth, { repo: OTHER_REPO, mergeGrant: true, plannerTests: PLANNER_TESTS });
    const replayRes = await cag.evaluateContractAsGrant({
      ...baseInput,
      approval: wrongRepoApproval.grant,
    });
    expect(replayRes.valid).toBe(false);
  });
});

describe('REQ-CGRANT-7: bin/merge-pr.mjs GraphQL number and gate-bound contract-as-grant parity', () => {
  it('REQ-CGRANT-7 selects number in GraphQL QUERY, binds to machine-readable gate annotation, and fails closed on missing annotation, stale hash, expired, or modified tests', async () => {
    const dir = getPatchedDir();
    const mpSrc = readFileSync(join(dir, 'bin/merge-pr.mjs'), 'utf8');
    // PRRT_kwDOWZYfLc7I39mz: GraphQL QUERY must select number so pr.number is never undefined
    const queryMatch = mpSrc.match(/const QUERY = `([\s\S]*?)`;/);
    expect(queryMatch).not.toBeNull();
    expect(queryMatch[1]).toMatch(/pullRequest\s*\(\s*number\s*:\s*\$number\s*\)\s*\{\s*[\s\S]*?\bnumber\b/);

    const mp = await import(pathToFileURL(join(dir, 'bin/merge-pr.mjs')).href);
    expect(typeof mp.verifiedContractGrantExists).toBe('function');

    const auth = makeAuthenticator();
    const opted = signContractApproval(auth, { mergeGrant: true, plannerTests: PLANNER_TESTS });
    const notOpted = signContractApproval(auth);
    const expired = signContractApproval(auth, { exp: EXP_EXPIRED, mergeGrant: true, plannerTests: PLANNER_TESTS });
    const newerStaleOpted = signContractApproval(auth, {
      hash: STALE_HASH,
      approvedAt: NEWER_APPROVED_AT,
      mergeGrant: true,
      plannerTests: PLANNER_TESTS,
    });

    const makeGh = (ledgerComments, { fileBytes = TEST_FILE_BYTES, gateRun = makeContractGateRun(), annotations = [makeGateAnnotation()] } = {}) => async args => {
      const joined = args.join(' ');
      if (joined.includes('rules/contract-grants.json')) return { code: 0, stdout: JSON.stringify({ v: 1, ledgerIssue: 115 }), stderr: '' };
      if (joined.includes('rules/grant-credential.json')) return { code: 0, stdout: JSON.stringify(auth.credential), stderr: '' };
      if (joined.includes('.sdlc/protected-paths')) return { code: 0, stdout: '.github/workflows/**\nbin/grant-valid.mjs\n', stderr: '' };
      if (joined.includes('issues/115/comments')) return { code: 0, stdout: JSON.stringify(ledgerComments), stderr: '' };
      if (joined.includes(`commits/${HEAD_SHA}/check-runs`)) {
        return { code: 0, stdout: JSON.stringify({ check_runs: [gateRun] }), stderr: '' };
      }
      const jobMatch = /repos\/[^/]+\/[^/]+\/actions\/jobs\/(\d+)/.exec(joined);
      if (jobMatch) {
        const id = Number(jobMatch[1]);
        return {
          code: 0,
          stdout: JSON.stringify({
            id,
            run_id: 7000 + id,
            name: gateRun.name,
            head_sha: gateRun.head_sha ?? HEAD_SHA,
            status: gateRun.status,
            conclusion: gateRun.conclusion,
            check_run_url: `https://api.github.com/repos/${REPO}/check-runs/${id}`,
          }),
          stderr: '',
        };
      }
      const runMatch = /repos\/[^/]+\/[^/]+\/actions\/runs\/(\d+)/.exec(joined);
      if (runMatch) {
        const runId = Number(runMatch[1]);
        return {
          code: 0,
          stdout: JSON.stringify({
            id: runId,
            path: '.github/workflows/contract-gate.yml',
            event: 'pull_request_target',
            head_sha: HEAD_SHA,
            repository: { full_name: REPO },
            pull_requests: [{ number: 42, head: { sha: HEAD_SHA } }],
          }),
          stderr: '',
        };
      }
      if (/check-runs\/\d+\/annotations/.test(joined)) {
        return { code: 0, stdout: JSON.stringify(annotations), stderr: '' };
      }
      if (joined.includes(`commits/${HEAD_SHA}`)) return { code: 0, stdout: JSON.stringify({ sha: HEAD_SHA, commit: { message: `feat\n\nTicket: ${TICKET}\n` } }), stderr: '' };
      if (joined.includes('pulls/42/files')) return { code: 0, stdout: JSON.stringify([{ filename: 'src/lib/feature.js', status: 'modified' }, { filename: TEST_FILE_PATH, status: 'added' }]), stderr: '' };
      if (joined.includes(`contents/${TEST_FILE_PATH}`)) return { code: 0, stdout: JSON.stringify(b64File(fileBytes)), stderr: '' };
      return { code: 1, stdout: '', stderr: 'not found' };
    };

    const prGql = {
      number: 42,
      body: makeEnrolledPr().body,
      changedFiles: 2,
      headRefOid: HEAD_SHA,
      headRefName: `sdlc/${TICKET}/impl`,
      baseRefName: 'main',
      baseRefOid: BASE_SHA,
      author: { login: 'agent-sdlc-tools[bot]', __typename: 'Bot' },
      headRepository: { nameWithOwner: REPO },
      baseRepository: { nameWithOwner: REPO },
    };

    const okRes = await mp.verifiedContractGrantExists({
      gh: makeGh([{ id: 1, body: opted.line }]),
      repo: REPO,
      pr: prGql,
      head: HEAD_SHA,
      now: NOW,
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.optedIn).toBe(true);

    // Missing gate annotation -> fail closed
    const noOutRes = await mp.verifiedContractGrantExists({
      gh: makeGh([{ id: 1, body: opted.line }], { annotations: [] }),
      repo: REPO,
      pr: prGql,
      head: HEAD_SHA,
      now: NOW,
    });
    expect(noOutRes.ok).toBe(false);

    // Newer opted-in approval for STALE_HASH while gate validated CONTRACT_HASH -> MUST NOT allow merge
    const staleRes = await mp.verifiedContractGrantExists({
      gh: makeGh([{ id: 1, body: notOpted.line }, { id: 2, body: newerStaleOpted.line }]),
      repo: REPO,
      pr: prGql,
      head: HEAD_SHA,
      now: NOW,
    });
    expect(staleRes.ok).toBe(false);

    const notOptedRes = await mp.verifiedContractGrantExists({
      gh: makeGh([{ id: 1, body: notOpted.line }]),
      repo: REPO,
      pr: prGql,
      head: HEAD_SHA,
      now: NOW,
    });
    expect(notOptedRes.optedIn).toBe(false);

    const expiredRes = await mp.verifiedContractGrantExists({
      gh: makeGh([{ id: 1, body: expired.line }]),
      repo: REPO,
      pr: prGql,
      head: HEAD_SHA,
      now: NOW,
    });
    expect(expiredRes.ok).toBe(false);

    const modifiedRes = await mp.verifiedContractGrantExists({
      gh: makeGh([{ id: 1, body: opted.line }], { fileBytes: Buffer.from('edited') }),
      repo: REPO,
      pr: prGql,
      head: HEAD_SHA,
      now: NOW,
    });
    expect(modifiedRes.ok).toBe(false);
  });
});

describe('REQ-CGRANT-8: relay page reads plannerTests from request.contract, relay posts opted-in grants, and run-contract-gate emits annotation without modifying contract-gate.yml', () => {
  it('REQ-CGRANT-8 propagates request.contract.plannerTests in relay/contract-page.js, relays opted-in grants, keeps contract-gate.yml untouched, and emits notice annotation in run-contract-gate.mjs.txt', async () => {
    const dir = getPatchedDir();
    const pageMod = await import(pathToFileURL(join(dir, 'relay/contract-page.js')).href);
    const auth = makeAuthenticator({ credentialId: b64u(Buffer.from('cred-1')) });
    const cfg = {
      origin: auth.credential.origin,
      rpId: auth.credential.rpId,
      credentialId: auth.credential.credentialId,
      allowedRepos: [REPO],
      relayUrl: auth.credential.origin,
    };

    const contractObj = {
      v: 1,
      ticket: TICKET,
      requirements: [{ id: 'REQ-CGRANT-1', claim: 'Test claim', check: ['node', '-e', 'process.exit(0)'] }],
      'allowed-files': ALLOWED_FILES,
      plannerTests: PLANNER_TESTS,
    };
    const { ticket: _t, ...schema } = contractObj;
    const hash = createHash('sha256').update(canonicalContract(validateContract(TICKET, schema))).digest('hex');
    const fragment = '#' + Buffer.from(JSON.stringify({
      repo: REPO,
      ticket: TICKET,
      title: 'Opt-in test',
      hash,
      contract: contractObj,
      exp: EXP_VALID,
    })).toString('base64url');

    const parsedReq = await pageMod.parseContractRequest(fragment, cfg, NOW);
    // PRRT_kwDOWZYfLc7I39m3: plannerTests lives under request.contract.plannerTests, NOT top-level
    expect(parsedReq.contract.plannerTests).toEqual(PLANNER_TESTS);

    const fakeCredentials = {
      get: async ({ publicKey }) => {
        const challenge = Buffer.from(publicKey.challenge).toString('base64url');
        const authData = Buffer.concat([sha256(auth.credential.rpId), Buffer.from([0x05]), Buffer.alloc(4)]);
        const cd = Buffer.from(JSON.stringify({
          type: 'webauthn.get',
          challenge,
          origin: auth.credential.origin,
        }), 'utf8');
        const sig = sign('sha256', Buffer.concat([authData, sha256(cd)]), auth.privateKey);
        return {
          rawId: Buffer.from(auth.credential.credentialId, 'base64url'),
          response: { authenticatorData: authData, clientDataJSON: cd, signature: sig },
        };
      },
    };

    const signedOptedLine = await pageMod.signContractRequest(
      { ...parsedReq, mergeGrant: true },
      { credentials: fakeCredentials, config: cfg, now: () => NOW },
    );
    const parsedOpted = parseContractGrant(signedOptedLine);
    expect(parsedOpted.mergeGrant).toBe(true);
    expect(parsedOpted.plannerTests).toEqual(PLANNER_TESTS);

    // Legacy contract without plannerTests keeps plannerTests absent
    const legacyContractObj = {
      v: 1,
      ticket: TICKET,
      requirements: [{ id: 'REQ-CGRANT-1', claim: 'Legacy claim', check: ['node', '-e', 'process.exit(0)'] }],
      'allowed-files': ALLOWED_FILES,
    };
    const { ticket: _lt, ...legacySchema } = legacyContractObj;
    const legacyHash = createHash('sha256').update(canonicalContract(validateContract(TICKET, legacySchema))).digest('hex');
    const legacyFrag = '#' + Buffer.from(JSON.stringify({
      repo: REPO,
      ticket: TICKET,
      title: 'Legacy',
      hash: legacyHash,
      contract: legacyContractObj,
      exp: EXP_VALID,
    })).toString('base64url');
    const legacyReq = await pageMod.parseContractRequest(legacyFrag, cfg, NOW);
    const signedLegacyLine = await pageMod.signContractRequest(
      legacyReq,
      { credentials: fakeCredentials, config: cfg, now: () => NOW },
    );
    const parsedLegacy = parseContractGrant(signedLegacyLine);
    expect(parsedLegacy.mergeGrant).toBeUndefined();
    expect(parsedLegacy.plannerTests).toBeUndefined();

    // Relay posts opted-in approval cleanly
    const { relayContractGrant } = await import(pathToFileURL(join(dir, 'relay/contract-grants.js')).href);
    const posted = [];
    const store = {
      resolve: async () => ({ issue: 115, comments: [] }),
      post: async (repo, issue, body) => { posted.push({ repo, issue, body }); return { id: 888 }; },
    };
    const relayRes = await relayContractGrant(signedOptedLine, auth.credential, store, NOW);
    expect(relayRes.status).toBe('posted');
    expect(posted[0].body).toContain(CONTRACT_GRANT_PREFIX);

    // contract-gate.yml stays byte-identical to main (SHA-256 pin untouched, zero checks: write)
    const mainCgWf = readFileSync(join(REPO_ROOT, '.github/workflows/contract-gate.yml'));
    const patchedCgWf = readFileSync(join(dir, '.github/workflows/contract-gate.yml'));
    expect(patchedCgWf.equals(mainCgWf)).toBe(true);

    // run-contract-gate.mjs.txt emits the versioned ::notice annotation
    const runnerSrc = readFileSync(join(dir, 'patches/proofs-activation-v3/run-contract-gate.mjs.txt'), 'utf8');
    expect(runnerSrc).toContain('formatContractGateAnnotation');
  });
});

describe('REQ-CGRANT-9: native sdlc / grant-valid job in self-gate.yml connects to tryContractAsGrant without breaking existing polling guards', () => {
  it('REQ-CGRANT-9 passes opted-in contract PR without sdlc-grant-v2 in self-gate.yml and preserves read-only permissions and guard compatibility', async () => {
    const dir = getPatchedDir();
    const selfGateRaw = readFileSync(join(dir, '.github/workflows/self-gate.yml'), 'utf8');
    const selfGate = parseDocument(selfGateRaw).toJS();
    const job = selfGate.jobs['grant-valid'];
    expect(job['timeout-minutes']).toBe(360);
    expect(job.permissions).toEqual({ contents: 'read', packages: 'read', 'pull-requests': 'read' });
    expect(job.steps[0].run).toContain('tryContractAsGrant');
    expect(job.steps[0].run).not.toContain('checkPullRequest');

    const gv = await import(pathToFileURL(join(dir, 'bin/grant-valid.mjs')).href);
    const cb = await import(pathToFileURL(join(dir, 'src/lib/contract-binding.js')).href);
    expect(typeof gv.tryContractAsGrant).toBe('function');

    const auth = makeAuthenticator();
    const opted = signContractApproval(auth, { mergeGrant: true, plannerTests: PLANNER_TESTS });
    const pr = makeEnrolledPr();
    const fake = makeGrantValidApi({
      pr,
      prComments: [],
      ledgerComments: [{ id: 501, body: `Contract ${TICKET}: ${CONTRACT_HASH}\n\n${opted.line}` }],
      contractGateRuns: [makeContractGateRun()],
      contractGateAnnotations: [makeGateAnnotation()],
      credential: auth.credential,
    });

    const code = extractHeredoc(job.steps[0].run);
    const fn = new AsyncFunction(
      'process', 'readFileSync', 'appendFileSync', 'console', 'setTimeout', 'Date',
      'githubClient', 'loadCredential', 'paginated', 'evaluatePasskeyGrant',
      'checkContractGateEnrolled', 'tryContractAsGrant', 'enforceRestrictedGrant', 'classifyEnrollment',
      'MAX_COMMENT_PAGES', 'MAX_FILE_PAGES', 'MAX_PR_FILES',
      code,
    );
    class FakeDate extends Date {
      constructor(...a) { super(...(a.length === 0 ? [NOW] : a)); }
      static now() { return NOW; }
      static parse(s) { return Date.parse(s); }
    }
    let exitCode = null;
    const exitSentinel = new Error('exit');
    try {
      await fn(
        {
          env: {
            GITHUB_EVENT_PATH: 'event.json',
            GITHUB_REPOSITORY: REPO,
            GITHUB_EVENT_NAME: 'pull_request',
            GITHUB_TOKEN: 'synthetic',
          },
          exit: c => { exitCode = c; throw exitSentinel; },
        },
        () => JSON.stringify({ action: 'opened', pull_request: pr }),
        () => {},
        { log() {}, error() {} },
        cbFn => cbFn(),
        FakeDate,
        () => fake.api,
        async () => ({ credential: auth.credential }),
        gv.paginated,
        gv.evaluatePasskeyGrant,
        gv.checkContractGateEnrolled,
        gv.tryContractAsGrant,
        gv.enforceRestrictedGrant,
        cb.classifyEnrollment,
        20, 30, 3000,
      );
    } catch (err) {
      if (err !== exitSentinel) throw err;
    }
    expect(exitCode).toBe(0);
    expect(fake.writes).toHaveLength(0);
  });
});

describe('REQ-CGRANT-10: grant-valid.yml rerun precheck accepts contract grants while keeping concurrency.group unchanged', () => {
  it('REQ-CGRANT-10 preserves main concurrency.group and reruns failed native job when opted-in contract grant verifies without sdlc-grant-v2', async () => {
    const dir = getPatchedDir();
    const mainWfRaw = readFileSync(join(REPO_ROOT, '.github/workflows/grant-valid.yml'), 'utf8');
    const patchedWfRaw = readFileSync(join(dir, '.github/workflows/grant-valid.yml'), 'utf8');
    const mainWf = parseDocument(mainWfRaw).toJS();
    const patchedWf = parseDocument(patchedWfRaw).toJS();

    // concurrency.group must stay identical to main so recheck-concurrency.test.js passes unchanged
    expect(patchedWf.concurrency.group).toBe(mainWf.concurrency.group);
    expect(patchedWf.jobs.recheck.if).toContain('sdlc-contract-grant-v1 ');
    expect(patchedWf.on?.workflow_run?.workflows ?? []).toContain('SDLC contract gate');

    const gv = await import(pathToFileURL(join(dir, 'bin/grant-valid.mjs')).href);
    const auth = makeAuthenticator();
    const opted = signContractApproval(auth, { mergeGrant: true, plannerTests: PLANNER_TESTS });
    const pr = makeEnrolledPr({ number: 42 });
    const fake = makeGrantValidApi({
      pr,
      prComments: [],
      ledgerComments: [{ id: 501, body: `Contract ${TICKET}: ${CONTRACT_HASH}\n\n${opted.line}` }],
      contractGateRuns: [makeContractGateRun()],
      contractGateAnnotations: [makeGateAnnotation()],
      credential: auth.credential,
    });

    const posts = [];
    const api = async (p, method = 'GET', body) => {
      if (method === 'POST') { posts.push(p); return null; }
      if (p.includes('/actions/workflows/self-gate.yml/runs?')) {
        return { workflow_runs: [{ id: 420, event: 'pull_request', head_sha: HEAD_SHA, path: '.github/workflows/self-gate.yml', status: 'completed' }] };
      }
      if (p.includes('/actions/runs/420/jobs?')) {
        return { jobs: [{ id: 422, name: 'sdlc / grant-valid', status: 'completed', conclusion: 'failure' }] };
      }
      return fake.api(p, method, body);
    };

    const code = extractHeredoc(patchedWf.jobs.recheck.steps[0].run);
    const fn = new AsyncFunction(
      'process', 'readFileSync', 'console', 'Date',
      'githubClient', 'loadCredential', 'paginated', 'evaluatePasskeyGrant',
      'tryContractAsGrant', 'enforceRestrictedGrant', 'MAX_COMMENT_PAGES',
      code,
    );
    class FakeDate extends Date {
      constructor(...a) { super(...(a.length === 0 ? [NOW] : a)); }
      static now() { return NOW; }
      static parse(s) { return Date.parse(s); }
    }
    await fn(
      {
        env: {
          GITHUB_EVENT_PATH: 'event.json',
          GITHUB_REPOSITORY: REPO,
          GITHUB_EVENT_NAME: 'schedule',
          GITHUB_TOKEN: 'synthetic',
        },
        exit: () => {},
      },
      () => JSON.stringify({}),
      { log() {}, error() {} },
      FakeDate,
      () => api,
      async () => ({ credential: auth.credential }),
      gv.paginated,
      gv.evaluatePasskeyGrant,
      gv.tryContractAsGrant,
      gv.enforceRestrictedGrant,
      20,
    );
    expect(posts).toEqual([`/repos/${REPO}/actions/jobs/422/rerun`]);
  });
});
