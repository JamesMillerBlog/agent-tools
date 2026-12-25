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
} from '../src/lib/contract-format.js';
import {
  encodeContractGrant,
  parseContractGrant,
  verifyContractGrant,
  approvedContract,
} from '../src/lib/contract-grant.js';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const PATCH_PATH = join(REPO_ROOT, 'patches/contract-as-grant/agent-tools.patch');
const REPO = 'JamesMillerBlog/agent-tools';
const OTHER_REPO = 'JamesMillerBlog/blog';
const TICKET = 'JAM-390';
const HEAD_SHA = 'a'.repeat(40);
const BASE_SHA = 'b'.repeat(40);
const CONTRACT_HASH = '1'.repeat(64);
const OTHER_HASH = '2'.repeat(64);
const NOW = Date.parse('2026-12-23T12:00:00.000Z');
const APPROVED_AT = '2026-12-23T06:00:00.000Z';
const EXP_10D = '2026-12-24T05:00:00.000Z';
const EXP_EXPIRED = '2026-12-23T11:59:59.000Z';
const EXP_20D = '2026-12-25T12:00:00.000Z';

const TEST_FILE_PATH = 'test/feature.test.js';
const TEST_FILE_BYTES = Buffer.from('import { expect, it } from "vitest"; it("works", () => expect(1).toBe(1));\n', 'utf8');
const TEST_FILE_SHA = createHash('sha256').update(TEST_FILE_BYTES).digest('hex');
const PLANNER_TESTS = [{ path: TEST_FILE_PATH, sha256: TEST_FILE_SHA }];

const cleanups = [];
let patchedDirCache = null;

afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

function getPatchedDir() {
  if (patchedDirCache) return patchedDirCache;
  const liveGrantValid = readFileSync(join(REPO_ROOT, 'bin/grant-valid.mjs'), 'utf8');
  if (liveGrantValid.includes('export async function evaluatePullRequestGrant')) {
    patchedDirCache = REPO_ROOT;
    return patchedDirCache;
  }
  if (!existsSync(PATCH_PATH)) {
    throw new Error(`Missing required admin patch: ${PATCH_PATH}`);
  }
  const dir = mkdtempSync(join(tmpdir(), 'cgrant-'));
  cleanups.push(dir);
  for (const d of ['bin', 'src', 'rules', 'relay', 'grant-page-src', '.github', '.sdlc']) {
    if (existsSync(join(REPO_ROOT, d))) {
      cpSync(join(REPO_ROOT, d), join(dir, d), { recursive: true });
    }
  }
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ type: 'module' }));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['apply', PATCH_PATH], { cwd: dir });
  patchedDirCache = dir;
  return patchedDirCache;
}

function signContractApproval(auth, {
  repo = REPO,
  ticket = TICKET,
  hash = CONTRACT_HASH,
  approvedAt = APPROVED_AT,
  exp = EXP_10D,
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
  contractGateRuns = [{ id: 901, name: 'contract-gate-enrolled', status: 'completed', conclusion: 'success', app: { id: 15368 } }],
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
    if (p.includes('/reviews')) return [];
    return [];
  };
  return { api, writes, grantRuns };
}

describe('REQ-CGRANT-1: signed opt-in mergeGrant and plannerTests in sdlc-contract-grant-v1', () => {
  it('REQ-CGRANT-1 accepts opted-in approval with mergeGrant:true and plannerTests, and treats legacy v1 as not opted in', () => {
    const auth = makeAuthenticator();
    const legacy = signContractApproval(auth, { approvedAt: '2026-12-23T06:00:00.000Z', exp: '2026-12-24T05:00:00.000Z' });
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
    const forgedObj = { ...legacy.grant, mergeGrant: true };
    const forgedLine = encodeContractGrant(forgedObj);
    expect(verifyContractGrant(forgedLine, auth.credential, { repo: REPO, ticket: TICKET, hash: CONTRACT_HASH }, NOW).valid).toBe(false);

    const opted = signContractApproval(auth, { mergeGrant: true, plannerTests: PLANNER_TESTS });
    const strippedObj = { ...opted.grant };
    delete strippedObj.mergeGrant;
    const strippedLine = encodeContractGrant(strippedObj);
    expect(verifyContractGrant(strippedLine, auth.credential, { repo: REPO, ticket: TICKET, hash: CONTRACT_HASH }, NOW).valid).toBe(false);

    const badBool = encodeContractGrant({ ...legacy.grant, mergeGrant: false });
    expect(() => parseContractGrant(badBool)).toThrow();
  });
});

describe('REQ-CGRANT-2: live expiry enforcement on opted-in mergeGrant approvals (compatible with JAM-389 and JAM-410)', () => {
  it('REQ-CGRANT-2 accepts an unexpired 23h opted-in approval and rejects expired or >24h opted-in approvals when requireMergeGrant is true', async () => {
    const auth = makeAuthenticator();
    const validOpted = signContractApproval(auth, { approvedAt: APPROVED_AT, exp: EXP_10D, mergeGrant: true, plannerTests: PLANNER_TESTS });
    expect(verifyContractGrant(validOpted.line, auth.credential, { repo: REPO, ticket: TICKET, hash: CONTRACT_HASH, requireMergeGrant: true }, NOW).valid).toBe(true);

    const expired = signContractApproval(auth, { approvedAt: APPROVED_AT, exp: EXP_EXPIRED, mergeGrant: true, plannerTests: PLANNER_TESTS });
    expect(verifyContractGrant(expired.line, auth.credential, { repo: REPO, ticket: TICKET, hash: CONTRACT_HASH, requireMergeGrant: true }, NOW).valid).toBe(false);

    const tooLong = signContractApproval(auth, { approvedAt: APPROVED_AT, exp: EXP_20D, mergeGrant: true, plannerTests: PLANNER_TESTS });
    expect(verifyContractGrant(tooLong.line, auth.credential, { repo: REPO, ticket: TICKET, hash: CONTRACT_HASH, requireMergeGrant: true }, NOW).valid).toBe(false);
  });
});

describe('REQ-CGRANT-3: bin/grant-valid.mjs passes sdlc / grant-valid for opted-in contract PR without per-PR passkey', () => {
  it('REQ-CGRANT-3 returns valid:true and posts completed/success with zero sdlc-grant-v2 comments', async () => {
    const dir = getPatchedDir();
    const gv = await import(pathToFileURL(join(dir, 'bin/grant-valid.mjs')).href);
    const auth = makeAuthenticator();
    const opted = signContractApproval(auth, { mergeGrant: true, plannerTests: PLANNER_TESTS });
    const pr = makeEnrolledPr();
    const fake = makeGrantValidApi({
      pr,
      prComments: [],
      ledgerComments: [{ id: 501, body: `Contract ${TICKET}: ${CONTRACT_HASH}\n\n${opted.line}` }],
      credential: auth.credential,
    });
    const res = await gv.checkPullRequest(fake.api, REPO, pr.number, {
      mode: 'passkey',
      now: () => NOW,
      credentialLoader: async () => ({ credential: auth.credential }),
    });
    expect(res.valid).toBe(true);
    expect(res.grantType).toBe('contract');
    expect(fake.writes.some(w => w.method === 'POST' && w.body.conclusion === 'success')).toBe(true);
  });
});

describe('REQ-CGRANT-4: default stays per-PR passkey grant for non-opted-in and non-enrolled PRs', () => {
  it('REQ-CGRANT-4 keeps enrolled PR pending when contract approval lacks mergeGrant:true and no sdlc-grant-v2 exists', async () => {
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
  });

  it('REQ-CGRANT-4 requires valid sdlc-grant-v2 for non-enrolled PRs (no contract)', async () => {
    const dir = getPatchedDir();
    const gv = await import(pathToFileURL(join(dir, 'bin/grant-valid.mjs')).href);
    const auth = makeAuthenticator();
    const pr = makeNonEnrolledPr();
    const fakeNoGrant = makeGrantValidApi({ pr, prComments: [], credential: auth.credential });
    const r1 = await gv.checkPullRequest(fakeNoGrant.api, REPO, pr.number, {
      mode: 'passkey',
      now: () => NOW,
      credentialLoader: async () => ({ credential: auth.credential }),
    });
    expect(r1.valid).toBe(false);
    expect(r1.state).toBe('pending');

    const v2 = encodeGrant(auth.assert({ entries: [{ repo: REPO, pr: pr.number, sha: HEAD_SHA }], exp: '2026-12-23T18:00:00.000Z' }));
    const fakeWithGrant = makeGrantValidApi({ pr, prComments: [{ id: 10, body: `<!-- ${v2} -->` }], credential: auth.credential });
    const r2 = await gv.checkPullRequest(fakeWithGrant.api, REPO, pr.number, {
      mode: 'passkey',
      now: () => NOW,
      credentialLoader: async () => ({ credential: auth.credential }),
    });
    expect(r2.valid).toBe(true);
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

describe('REQ-CGRANT-6: scope, locked-path, hash-mismatch, and cross-ticket/repo replay defenses', () => {
  it('REQ-CGRANT-6 fails closed on out-of-scope file, locked path, contract hash mismatch, or ticket/repo mismatch', async () => {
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
      contract: { hash: CONTRACT_HASH, 'allowed-files': ['src/lib/feature.js', TEST_FILE_PATH] },
      approval: opted.grant,
      lockedPatterns: ['.github/workflows/**', '.sdlc/**', 'bin/grant-valid.mjs'],
      contractGateResult: { ok: true },
      readFileAtHead: async () => TEST_FILE_BYTES,
      now: NOW,
    };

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
      contract: { hash: OTHER_HASH, 'allowed-files': ['src/lib/feature.js', TEST_FILE_PATH] },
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

describe('REQ-CGRANT-7: bin/merge-pr.mjs parity for opted-in contract-as-grant', () => {
  it('REQ-CGRANT-7 allows CLEAN merge without sdlc-grant-v2 when opted-in contract verifies, and blocks when not opted in or expired', async () => {
    const dir = getPatchedDir();
    const mp = await import(pathToFileURL(join(dir, 'bin/merge-pr.mjs')).href);
    expect(typeof mp.verifiedContractGrantExists).toBe('function');

    const auth = makeAuthenticator();
    const opted = signContractApproval(auth, { mergeGrant: true, plannerTests: PLANNER_TESTS });
    const notOpted = signContractApproval(auth);
    const expired = signContractApproval(auth, { exp: EXP_EXPIRED, mergeGrant: true, plannerTests: PLANNER_TESTS });

    const makeGh = (ledgerLine, fileBytes = TEST_FILE_BYTES) => async args => {
      const joined = args.join(' ');
      if (joined.includes('rules/contract-grants.json')) return { code: 0, stdout: JSON.stringify({ v: 1, ledgerIssue: 115 }), stderr: '' };
      if (joined.includes('rules/grant-credential.json')) return { code: 0, stdout: JSON.stringify(auth.credential), stderr: '' };
      if (joined.includes('.sdlc/protected-paths')) return { code: 0, stdout: '.github/workflows/**\nbin/grant-valid.mjs\n', stderr: '' };
      if (joined.includes('issues/115/comments')) return { code: 0, stdout: JSON.stringify([{ id: 1, body: ledgerLine }]), stderr: '' };
      if (joined.includes(`commits/${HEAD_SHA}/check-runs`)) {
        return { code: 0, stdout: JSON.stringify({ check_runs: [{ id: 9, name: 'contract-gate-enrolled', status: 'completed', conclusion: 'success', app: { id: 15368 } }] }), stderr: '' };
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

    const okRes = await mp.verifiedContractGrantExists({ gh: makeGh(opted.line), repo: REPO, pr: prGql, head: HEAD_SHA, now: NOW });
    expect(okRes.ok).toBe(true);
    expect(okRes.optedIn).toBe(true);

    const notOptedRes = await mp.verifiedContractGrantExists({ gh: makeGh(notOpted.line), repo: REPO, pr: prGql, head: HEAD_SHA, now: NOW });
    expect(notOptedRes.optedIn).toBe(false);

    const expiredRes = await mp.verifiedContractGrantExists({ gh: makeGh(expired.line), repo: REPO, pr: prGql, head: HEAD_SHA, now: NOW });
    expect(expiredRes.ok).toBe(false);

    const modifiedRes = await mp.verifiedContractGrantExists({ gh: makeGh(opted.line, Buffer.from('edited')), repo: REPO, pr: prGql, head: HEAD_SHA, now: NOW });
    expect(modifiedRes.ok).toBe(false);
  });
});

describe('REQ-CGRANT-8: approval page opt-in UI, relay verification, and JAM-387-safe workflow triggers', () => {
  it('REQ-CGRANT-8 supports 14-day TTL and opt-in mergeGrant in relay/contract-page.js, relays via relay/contract-grants.js, and updates grant-valid.yml triggers', async () => {
    const dir = getPatchedDir();
    const pageSrc = readFileSync(join(dir, 'relay/contract-page.js'), 'utf8');
    expect(pageSrc).toContain('mergeGrant');

    const { relayContractGrant } = await import(pathToFileURL(join(dir, 'relay/contract-grants.js')).href);
    const auth = makeAuthenticator();
    const opted = signContractApproval(auth, { mergeGrant: true, plannerTests: PLANNER_TESTS });
    const posted = [];
    const store = {
      resolve: async () => ({ issue: 115, comments: [] }),
      post: async (repo, issue, body) => { posted.push({ repo, issue, body }); return { id: 888 }; },
    };
    const relayRes = await relayContractGrant(opted.line, auth.credential, store, NOW);
    expect(relayRes.status).toBe('posted');
    expect(posted[0].body).toContain(CONTRACT_GRANT_PREFIX);

    const wfRaw = readFileSync(join(dir, '.github/workflows/grant-valid.yml'), 'utf8');
    const wf = parseDocument(wfRaw).toJS();
    expect(wfRaw).toContain('sdlc-contract-grant-v1 ');
    const wfRunList = wf.on?.workflow_run?.workflows ?? [];
    expect(wfRunList).toContain('SDLC contract gate');
  });
});
