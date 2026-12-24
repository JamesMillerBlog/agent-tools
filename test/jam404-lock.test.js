import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { validateContract, validateContractGlob } from '../src/lib/contract-format.js';
import { contractChallenge, encodeContractGrant } from '../src/lib/contract-grant.js';
import { parseContract, scopeContract } from '../src/lib/proof-contract.js';
import { evaluateContractGate } from '../src/lib/contract-gate.js';
import { makeAuthenticator } from './fixtures/soft-authenticator.js';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const REPO = 'JamesMillerBlog/agent-tools';
const TICKET = 'JAM-404';
const BASE_SHA = '1'.repeat(40);
const PLAN_COMMIT_SHA = '2'.repeat(40);
const HEAD_SHA = '3'.repeat(40);
const ROOT_TREE_SHA = '4'.repeat(40);
const TEST_TREE_SHA = '5'.repeat(40);
const BLOB_SHA = '6'.repeat(40);
const ALT_BLOB_SHA = '7'.repeat(40);

const TEST_PATH_JS = 'test/plan-jam-404-lock.test.js';
const TEST_PATH_MJS = 'test/plan-jam-404-extra.test.mjs';
const TEST_CONTENT = Buffer.from(
  "import { describe, expect, it } from 'vitest';\ndescribe('plan', () => { it('ok', () => { expect(1).toBe(1); }); });\n",
);
const TEST_SHA256 = createHash('sha256').update(TEST_CONTENT).digest('hex');

const cleanups = [];
afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

async function loadPlanRecordMod() {
  return import('../src/lib/plan-record.js');
}

async function loadPrCommandMod() {
  return import('../src/commands/pr.js');
}

function makePlanRecord(overrides = {}) {
  return {
    v: 1,
    kind: 'plan-record',
    repo: REPO,
    ticket: TICKET,
    baseSha: BASE_SHA,
    planCommitSha: PLAN_COMMIT_SHA,
    contractHash: 'a'.repeat(64),
    planner: { harness: 'antigravity', model: 'gemini-neon' },
    planSha256: 'b'.repeat(64),
    plannerTests: [
      {
        path: TEST_PATH_JS,
        mode: '100644',
        sha256: TEST_SHA256,
        blobSha: BLOB_SHA,
      },
    ],
    createdAt: '2026-12-24T00:00:00.000Z',
    exp: '2026-12-31T00:00:00.000Z',
    sig: 'fake-sig',
    ...overrides,
  };
}

function makeGitHubTreeApi({
  compareStatus = 'ahead',
  rootTruncated = false,
  testTreeTruncated = false,
  leafEntry = { path: 'plan-jam-404-lock.test.js', mode: '100644', type: 'blob', sha: BLOB_SHA },
  blobContent = TEST_CONTENT,
  blobEncoding = 'base64',
} = {}) {
  return async (path) => {
    if (path === `/repos/${REPO}/compare/${PLAN_COMMIT_SHA}...${HEAD_SHA}`) {
      return { status: compareStatus };
    }
    if (path === `/repos/${REPO}/git/commits/${HEAD_SHA}`) {
      return { sha: HEAD_SHA, tree: { sha: ROOT_TREE_SHA } };
    }
    if (path.startsWith(`/repos/${REPO}/git/trees/${ROOT_TREE_SHA}`)) {
      return {
        sha: ROOT_TREE_SHA,
        truncated: rootTruncated,
        tree: [{ path: 'test', mode: '040000', type: 'tree', sha: TEST_TREE_SHA }],
      };
    }
    if (path.startsWith(`/repos/${REPO}/git/trees/${TEST_TREE_SHA}`)) {
      return {
        sha: TEST_TREE_SHA,
        truncated: testTreeTruncated,
        tree: leafEntry ? [leafEntry] : [],
      };
    }
    if (path.startsWith(`/repos/${REPO}/git/blobs/`)) {
      return {
        sha: leafEntry?.sha ?? BLOB_SHA,
        encoding: blobEncoding,
        content: blobContent.toString('base64'),
      };
    }
    throw new Error(`Unexpected API path: ${path}`);
  };
}

const VALID_WORKFLOW_TEXT = 'jobs:\n  test:\n    steps:\n      - run: npm test\n';
const BASE_REQ = [{ id: 'REQ-J404-1', claim: 'Valid claim', check: ['node_modules/.bin/vitest', 'run', TEST_PATH_JS] }];

function wrapContractMarkdown(obj) {
  return ['# Ticket', 'Summary.', '', '## Proof contract', '```json', JSON.stringify(obj), '```'].join('\n');
}

describe('REQ-J404-1: forbidden-files & plannerTests schema validation and hash binding', () => {
  it('REQ-J404-1 validates forbidden-files and plannerTests, rejects overlap with allowed-files or test/plan-*, and binds them into contract hash', () => {
    const baseObj = {
      v: 1,
      requirements: BASE_REQ,
      'allowed-files': ['src/lib/feature.js'],
    };
    const withForbidden = {
      ...baseObj,
      'forbidden-files': ['src/lib/other.js', 'bin/**', 'relay/**'],
    };
    const withPlannerTests = {
      ...withForbidden,
      plannerTests: [{ path: TEST_PATH_JS, sha256: TEST_SHA256 }],
    };

    const pBase = parseContract(TICKET, wrapContractMarkdown(baseObj), []);
    const pForbid = parseContract(TICKET, wrapContractMarkdown(withForbidden), []);
    const pPlan = parseContract(TICKET, wrapContractMarkdown(withPlannerTests), []);

    expect(pForbid.contract['forbidden-files']).toEqual(['bin/**', 'relay/**', 'src/lib/other.js']);
    expect(pPlan.contract.plannerTests).toEqual([{ path: TEST_PATH_JS, sha256: TEST_SHA256 }]);
    // Signing hash changes whenever forbidden-files or plannerTests changes
    expect(pBase.hash).not.toBe(pForbid.hash);
    expect(pForbid.hash).not.toBe(pPlan.hash);

    // Reject overlap between allowed-files and forbidden-files
    expect(() =>
      validateContract(TICKET, {
        v: 1,
        requirements: BASE_REQ,
        'allowed-files': ['src/lib/feature.js'],
        'forbidden-files': ['src/**'],
      }),
    ).toThrow();
    expect(() =>
      validateContract(TICKET, {
        v: 1,
        requirements: BASE_REQ,
        'allowed-files': ['src/lib/**'],
        'forbidden-files': ['src/lib/feature.js'],
      }),
    ).toThrow();

    // Reject invalid forbidden-files paths (leading /, .., backslash, whole-repo wildcard)
    for (const bad of ['/etc/passwd', '../secret.js', 'src\\a.js', '*', '**']) {
      expect(() =>
        validateContract(TICKET, {
          v: 1,
          requirements: BASE_REQ,
          'allowed-files': ['src/lib/feature.js'],
          'forbidden-files': [bad],
        }),
      ).toThrow();
    }

    // Unconditionally reject explicit test/plan-* globs in allowed-files
    for (const badGlob of ['test/plan-jam-404-lock.test.js', 'test/plan-*', 'test/plan-?.test.js']) {
      expect(() => validateContractGlob(badGlob)).toThrow();
    }

    // Reject broad globs (test/*, test/**) and exact matches when plannerTests is declared
    for (const broadGlob of ['test/*', 'test/**', 'test/plan-*', TEST_PATH_JS]) {
      expect(() => validateContractGlob(broadGlob, undefined, [TEST_PATH_JS])).toThrow();
      expect(() =>
        validateContract(TICKET, {
          v: 1,
          requirements: BASE_REQ,
          'allowed-files': ['src/lib/feature.js', broadGlob],
          plannerTests: [{ path: TEST_PATH_JS, sha256: TEST_SHA256 }],
        }),
      ).toThrow();
    }
    expect(() =>
      validateContract(TICKET, {
        v: 1,
        requirements: BASE_REQ,
        'allowed-files': ['src/lib/feature.js', 'test/custom-suite.test.js'],
        plannerTests: [{ path: 'test/custom-suite.test.js', sha256: TEST_SHA256 }],
      }),
    ).toThrow();

    // Reject malformed plannerTests sha256
    expect(() =>
      validateContract(TICKET, {
        v: 1,
        requirements: BASE_REQ,
        'allowed-files': ['src/lib/feature.js'],
        plannerTests: [{ path: TEST_PATH_JS, sha256: 'not-a-sha256' }],
      }),
    ).toThrow();
  });

  it('REQ-J404-1 preserves legacy contracts with allowed-files ["test/**"] and no plannerTests', () => {
    expect(validateContractGlob('test/**')).toBe('test/**');
    expect(validateContractGlob('test/*')).toBe('test/*');

    const legacyObj = {
      v: 1,
      requirements: [
        {
          id: 'REQ-LEGACY-1',
          claim: 'Legacy suite passes unchanged',
          check: ['node', 'test/check.mjs'],
        },
      ],
      'allowed-files': ['src/lib/feature.js', 'test/**'],
    };
    const parsed = parseContract(TICKET, wrapContractMarkdown(legacyObj), []);
    expect(parsed.contract['allowed-files']).toEqual(['src/lib/feature.js', 'test/**']);
    expect(parsed.contract['forbidden-files']).toBeUndefined();
    expect(parsed.contract.plannerTests).toBeUndefined();

    const scoped = scopeContract(parsed.contract, [
      { filename: 'src/lib/feature.js', status: 'modified' },
      { filename: 'test/feature.test.js', status: 'added' },
    ]);
    expect(scoped.status).toBe('pass');
  });
});

describe('REQ-J404-2: scopeContract enforces forbidden-files and contract-referenced test files', () => {
  it('REQ-J404-2 scopeContract fails closed on forbidden-files matches (including renames) and unallowed contract-referenced test files', () => {
    const contract = validateContract(TICKET, {
      v: 1,
      requirements: [
        {
          id: 'REQ-J404-2',
          claim: 'Existing suite stays intact',
          check: ['node_modules/.bin/vitest', 'run', 'test/existing-suite.test.js'],
        },
      ],
      'allowed-files': ['src/lib/feature.js'],
      'forbidden-files': ['src/lib/security.js', 'bin/**'],
    });

    // Direct touch of forbidden file -> fail
    const hitDirect = scopeContract(contract, [
      { filename: 'src/lib/feature.js', status: 'modified' },
      { filename: 'bin/grant-valid.mjs', status: 'modified' },
    ]);
    expect(hitDirect.status).toBe('fail');
    expect(hitDirect.message).toMatch(/forbidden/i);

    // Rename from forbidden previous_filename -> fail
    const hitRename = scopeContract(contract, [
      { filename: 'src/lib/feature.js', previous_filename: 'src/lib/security.js', status: 'renamed' },
    ]);
    expect(hitRename.status).toBe('fail');
    expect(hitRename.message).toMatch(/forbidden/i);

    // Touching contract-referenced test file not in allowed-files -> fail
    const hitTest = scopeContract(contract, [
      { filename: 'src/lib/feature.js', status: 'modified' },
      { filename: 'test/existing-suite.test.js', status: 'modified' },
    ]);
    expect(hitTest.status).toBe('fail');

    // Clean allowed-only diff -> pass
    const clean = scopeContract(contract, [{ filename: 'src/lib/feature.js', status: 'modified' }]);
    expect(clean.status).toBe('pass');
  });
});

describe('REQ-J404-3: tree/blob/mode/sha256/ancestry verification fails closed', () => {
  it('REQ-J404-3 verifies tree/blob regular-file mode, sha256, and ancestry while failing closed on truncation, symlinks, gitlinks, and deletes', async () => {
    const { verifyContractPlannerTests, verifyPlannerTestsUnchanged } = await loadPlanRecordMod();
    expect(typeof verifyContractPlannerTests).toBe('function');
    expect(typeof verifyPlannerTestsUnchanged).toBe('function');

    const contract = {
      v: 1,
      ticket: TICKET,
      requirements: BASE_REQ,
      'allowed-files': ['src/lib/feature.js'],
      plannerTests: [{ path: TEST_PATH_JS, sha256: TEST_SHA256 }],
    };

    // Valid contract plannerTests check
    const ok = await verifyContractPlannerTests({
      plannerTests: contract.plannerTests,
      headSha: HEAD_SHA,
      files: [
        { filename: TEST_PATH_JS, status: 'added' },
        { filename: 'src/lib/feature.js', status: 'modified' },
      ],
      api: makeGitHubTreeApi(),
      repo: REPO,
      contract,
      testWorkflowText: VALID_WORKFLOW_TEXT,
    });
    expect(ok.ok).toBe(true);
    expect(ok.verifiedPlannerTests).toEqual([TEST_PATH_JS]);

    // Truncated tree -> fail
    const truncated = await verifyContractPlannerTests({
      plannerTests: contract.plannerTests,
      headSha: HEAD_SHA,
      files: [{ filename: TEST_PATH_JS, status: 'added' }],
      api: makeGitHubTreeApi({ testTreeTruncated: true }),
      repo: REPO,
      contract,
      testWorkflowText: VALID_WORKFLOW_TEXT,
    });
    expect(truncated.ok).toBe(false);

    // Symlink (120000) -> fail
    const symlink = await verifyContractPlannerTests({
      plannerTests: contract.plannerTests,
      headSha: HEAD_SHA,
      files: [{ filename: TEST_PATH_JS, status: 'added' }],
      api: makeGitHubTreeApi({
        leafEntry: { path: 'plan-jam-404-lock.test.js', mode: '120000', type: 'blob', sha: BLOB_SHA },
      }),
      repo: REPO,
      contract,
      testWorkflowText: VALID_WORKFLOW_TEXT,
    });
    expect(symlink.ok).toBe(false);

    // Gitlink (160000) -> fail
    const gitlink = await verifyContractPlannerTests({
      plannerTests: contract.plannerTests,
      headSha: HEAD_SHA,
      files: [{ filename: TEST_PATH_JS, status: 'added' }],
      api: makeGitHubTreeApi({
        leafEntry: { path: 'plan-jam-404-lock.test.js', mode: '160000', type: 'commit', sha: BLOB_SHA },
      }),
      repo: REPO,
      contract,
      testWorkflowText: VALID_WORKFLOW_TEXT,
    });
    expect(gitlink.ok).toBe(false);

    // Deleted -> fail
    const deleted = await verifyContractPlannerTests({
      plannerTests: contract.plannerTests,
      headSha: HEAD_SHA,
      files: [{ filename: TEST_PATH_JS, status: 'removed' }],
      api: makeGitHubTreeApi({ leafEntry: null }),
      repo: REPO,
      contract,
      testWorkflowText: VALID_WORKFLOW_TEXT,
    });
    expect(deleted.ok).toBe(false);

    // Rebased-away planCommitSha -> fail via verifyPlannerTestsUnchanged
    const diverged = await verifyPlannerTestsUnchanged({
      planRecord: makePlanRecord(),
      headSha: HEAD_SHA,
      files: [{ filename: TEST_PATH_JS, status: 'added' }],
      api: makeGitHubTreeApi({ compareStatus: 'diverged' }),
      repo: REPO,
      contract,
      testWorkflowText: VALID_WORKFLOW_TEXT,
    });
    expect(diverged.ok).toBe(false);
  });
});

describe('REQ-J404-4: tamper detection (.skip/.only/.todo/early-return) & .mjs execution binding', () => {
  it('REQ-J404-4 rejects byte-mismatched planner tests, .skip/.only/.todo/skipIf/early-return tampering, and unexecuted .mjs planner tests', async () => {
    const { detectTestTampering, verifyContractPlannerTests } = await loadPlanRecordMod();
    expect(typeof detectTestTampering).toBe('function');

    // Clean test passes tamper scan
    expect(detectTestTampering(TEST_CONTENT.toString('utf8')).ok).toBe(true);

    // .skip, .only, .todo, skipIf, early-return bypass -> all rejected
    for (const badSrc of [
      "describe.skip('x', () => { it('a', () => {}); });",
      "it.only('a', () => {});",
      "it.todo('a');",
      "describe.skipIf(true)('x', () => {});",
      "it('a', () => { if (!live.includes('x')) return; expect(1).toBe(1); });",
    ]) {
      expect(detectTestTampering(badSrc).ok, `must reject: ${badSrc}`).toBe(false);
    }

    // Byte mismatch against pinned sha256 -> rejected
    const badBytes = await verifyContractPlannerTests({
      plannerTests: [{ path: TEST_PATH_JS, sha256: TEST_SHA256 }],
      headSha: HEAD_SHA,
      files: [{ filename: TEST_PATH_JS, status: 'added' }],
      api: makeGitHubTreeApi({ blobContent: Buffer.from('// edited\n') }),
      repo: REPO,
      contract: { v: 1, ticket: TICKET, requirements: BASE_REQ, 'allowed-files': ['src/lib/feature.js'] },
      testWorkflowText: VALID_WORKFLOW_TEXT,
    });
    expect(badBytes.ok).toBe(false);

    // Unexecuted .mjs planner test -> rejected
    const unexecutedMjs = await verifyContractPlannerTests({
      plannerTests: [{ path: TEST_PATH_MJS, sha256: TEST_SHA256 }],
      headSha: HEAD_SHA,
      files: [{ filename: TEST_PATH_MJS, status: 'added' }],
      api: makeGitHubTreeApi({
        leafEntry: { path: 'plan-jam-404-extra.test.mjs', mode: '100644', type: 'blob', sha: BLOB_SHA },
      }),
      repo: REPO,
      contract: {
        v: 1,
        ticket: TICKET,
        requirements: [{ id: 'REQ-J404-4', claim: 'Unrelated', check: ['node', '-e', 'process.exit(0)'] }],
        'allowed-files': ['src/lib/feature.js'],
      },
      testWorkflowText: 'jobs:\n  test:\n    steps:\n      - run: node --test "test/*.test.js"\n',
    });
    expect(unexecutedMjs.ok).toBe(false);
  });
});

describe('REQ-J404-5: scopeContract verifiedPlannerTests reconciliation', () => {
  it('REQ-J404-5 scopeContract exempts only verified added planner tests and rejects modified, deleted, renamed, or unverified planner tests', () => {
    const contract = validateContract(TICKET, {
      v: 1,
      requirements: BASE_REQ,
      'allowed-files': ['src/lib/feature.js'],
      plannerTests: [{ path: TEST_PATH_JS, sha256: TEST_SHA256 }],
    });

    const pass = scopeContract(
      contract,
      [
        { filename: TEST_PATH_JS, status: 'added' },
        { filename: 'src/lib/feature.js', status: 'modified' },
      ],
      { verifiedPlannerTests: [TEST_PATH_JS] },
    );
    expect(pass.status).toBe('pass');

    // Unverified -> fail
    expect(
      scopeContract(
        contract,
        [
          { filename: TEST_PATH_JS, status: 'added' },
          { filename: 'src/lib/feature.js', status: 'modified' },
        ],
        { verifiedPlannerTests: [] },
      ).status,
    ).toBe('fail');

    // Modified, deleted, or renamed -> fail even if in verifiedPlannerTests
    for (const badFile of [
      { filename: TEST_PATH_JS, status: 'modified' },
      { filename: TEST_PATH_JS, status: 'removed' },
      { filename: 'test/other.test.js', previous_filename: TEST_PATH_JS, status: 'renamed' },
    ]) {
      expect(scopeContract(contract, [badFile], { verifiedPlannerTests: [TEST_PATH_JS] }).status).toBe('fail');
    }
  });
});

describe('REQ-J404-6: evaluateContractGate enforces plannerTests and forbidden-files', () => {
  it('REQ-J404-6 evaluateContractGate enforces plannerTests immutability and forbidden-files before proofs', async () => {
    const auth = makeAuthenticator();
    const now = Date.parse('2026-12-24T12:00:00.000Z');
    const approvedAt = '2026-12-24T11:00:00.000Z';
    const exp = '2026-12-24T23:00:00.000Z';
    const contractDesc = wrapContractMarkdown({
      v: 1,
      requirements: BASE_REQ,
      'allowed-files': ['src/lib/feature.js'],
      'forbidden-files': ['bin/**'],
      plannerTests: [{ path: TEST_PATH_JS, sha256: TEST_SHA256 }],
    });
    const parsed = parseContract(TICKET, contractDesc, []);
    const grantBase = { kind: 'contract', repo: REPO, ticket: TICKET, hash: parsed.hash, approvedAt, exp };
    const asserted = auth.assert({ entries: [], exp, challenge: contractChallenge(grantBase) });
    const commentLine = encodeContractGrant({
      ...grantBase,
      credId: asserted.credId,
      authenticatorData: asserted.authenticatorData,
      clientDataJSON: asserted.clientDataJSON,
      signature: asserted.signature,
    });
    const commentBody = `Contract ${TICKET}: ${parsed.hash}\nApproved by James at ${approvedAt}; expires ${exp}.\n\n${commentLine}`;
    const baseAuthority = async () => ({
      base: BASE_SHA,
      locked: [],
      credential: auth.credential,
      comments: [{ id: 1, body: commentBody, created_at: approvedAt }],
    });

    // 1. Tampered planner test -> fails closed with exitCode 1
    const failTampered = await evaluateContractGate(
      {
        repo: REPO,
        ticket: TICKET,
        prNumber: 42,
        baseSha: BASE_SHA,
        headSha: HEAD_SHA,
        now,
        files: [
          { filename: TEST_PATH_JS, status: 'added' },
          { filename: 'src/lib/feature.js', status: 'modified' },
        ],
      },
      {
        readLinear: async () => contractDesc,
        authority: baseAuthority,
        api: makeGitHubTreeApi({ blobContent: Buffer.from('it.skip("x", () => {});\n') }),
        testWorkflowText: VALID_WORKFLOW_TEXT,
        loadProofs: async () => [],
        verifyRecord: async () => ({ ok: true }),
      },
    );
    expect(failTampered.ok).toBe(false);
    expect(failTampered.exitCode).toBe(1);
    expect(failTampered.checks.find(c => c.name === 'planner-tests')?.status).toBe('fail');

    // 2. Clean planner test + forbidden file touched -> scope fails
    const failForbidden = await evaluateContractGate(
      {
        repo: REPO,
        ticket: TICKET,
        prNumber: 42,
        baseSha: BASE_SHA,
        headSha: HEAD_SHA,
        now,
        files: [
          { filename: TEST_PATH_JS, status: 'added' },
          { filename: 'src/lib/feature.js', status: 'modified' },
          { filename: 'bin/grant-valid.mjs', status: 'modified' },
        ],
      },
      {
        readLinear: async () => contractDesc,
        authority: baseAuthority,
        api: makeGitHubTreeApi(),
        testWorkflowText: VALID_WORKFLOW_TEXT,
        loadProofs: async () => [],
        verifyRecord: async () => ({ ok: true }),
      },
    );
    expect(failForbidden.ok).toBe(false);
    expect(failForbidden.exitCode).toBe(1);
    expect(failForbidden.checks.find(c => c.name === 'planner-tests')?.status).toBe('pass');
    expect(failForbidden.checks.find(c => c.name === 'scope')?.status).toBe('fail');

    // 3. Clean planner test + clean allowed file -> planner-tests & scope pass
    const passGate = await evaluateContractGate(
      {
        repo: REPO,
        ticket: TICKET,
        prNumber: 42,
        baseSha: BASE_SHA,
        headSha: HEAD_SHA,
        now,
        files: [
          { filename: TEST_PATH_JS, status: 'added' },
          { filename: 'src/lib/feature.js', status: 'modified' },
        ],
      },
      {
        readLinear: async () => contractDesc,
        authority: baseAuthority,
        api: makeGitHubTreeApi(),
        testWorkflowText: VALID_WORKFLOW_TEXT,
        loadProofs: async () => [],
        verifyRecord: async () => ({ ok: true }),
      },
    );
    expect(passGate.checks.find(c => c.name === 'planner-tests')?.status).toBe('pass');
    expect(passGate.checks.find(c => c.name === 'scope')?.status).toBe('pass');
  });
});

describe('REQ-J404-7: local sdlc pr open pre-check exits 25 on planner test, forbidden-files, or protected paths', () => {
  it('REQ-J404-7 checkBuilderDiffImmutable exits 25 on planner test, forbidden-files, or protected path edits and 0 on clean diffs', async () => {
    const { checkBuilderDiffImmutable, GATE5_EXIT_CODE } = await loadPrCommandMod();
    expect(GATE5_EXIT_CODE).toBe(25);
    expect(typeof checkBuilderDiffImmutable).toBe('function');

    // Touched planner test -> exit 25
    const touchedPlan = await checkBuilderDiffImmutable({
      planCommitSha: PLAN_COMMIT_SHA,
      plannerTests: [TEST_PATH_JS],
      forbiddenFiles: ['bin/**'],
      protectedPaths: ['.sdlc/**'],
      changedPathsFn: async () => ['src/lib/feature.js', TEST_PATH_JS],
      cwd: REPO_ROOT,
      env: {},
    });
    expect(touchedPlan.ok).toBe(false);
    expect(touchedPlan.exitCode).toBe(25);

    // Touched forbidden file -> exit 25
    const touchedForbidden = await checkBuilderDiffImmutable({
      planCommitSha: PLAN_COMMIT_SHA,
      plannerTests: [TEST_PATH_JS],
      forbiddenFiles: ['bin/**'],
      protectedPaths: ['.sdlc/**'],
      changedPathsFn: async () => ['bin/grant-valid.mjs'],
      cwd: REPO_ROOT,
      env: {},
    });
    expect(touchedForbidden.ok).toBe(false);
    expect(touchedForbidden.exitCode).toBe(25);

    // Touched protected path -> exit 25
    const touchedProtected = await checkBuilderDiffImmutable({
      planCommitSha: PLAN_COMMIT_SHA,
      plannerTests: [TEST_PATH_JS],
      forbiddenFiles: ['bin/**'],
      protectedPaths: ['.sdlc/**'],
      changedPathsFn: async () => ['.sdlc/protected-paths'],
      cwd: REPO_ROOT,
      env: {},
    });
    expect(touchedProtected.ok).toBe(false);
    expect(touchedProtected.exitCode).toBe(25);

    // Clean diff -> exit 0
    const clean = await checkBuilderDiffImmutable({
      planCommitSha: PLAN_COMMIT_SHA,
      plannerTests: [TEST_PATH_JS],
      forbiddenFiles: ['bin/**'],
      protectedPaths: ['.sdlc/**'],
      changedPathsFn: async () => ['src/lib/feature.js'],
      cwd: REPO_ROOT,
      env: {},
    });
    expect(clean.ok).toBe(true);
    expect(clean.exitCode).toBe(0);
  });
});

describe('REQ-J404-8: admin patches for locked files under patches/jam404-lock/', () => {
  it('REQ-J404-8 admin patches under patches/jam404-lock/ apply cleanly before landing or match landed state after, lock src/lib/plan-record.js without breaking ts-gate-s2 or legacy patch tests, and keep contract-gate.yml pinned', () => {
    const ciPatch = join(REPO_ROOT, 'patches/jam404-lock/ci-gate-immutable.patch');
    const ppPatch = join(REPO_ROOT, 'patches/jam404-lock/protected-paths-plan-record.patch');
    const removedWfPatch = join(REPO_ROOT, 'patches/jam404-lock/contract-gate-workflow.patch');

    // Workflow patch intentionally dropped so .github/workflows/contract-gate.yml stays byte-identical to its SHA-256 pin
    expect(existsSync(removedWfPatch), 'contract-gate-workflow.patch must not exist (workflow is SHA-256 pinned)').toBe(false);

    const liveCi = readFileSync(join(REPO_ROOT, 'src/commands/ci.js'), 'utf8');
    const livePp = readFileSync(join(REPO_ROOT, '.sdlc/protected-paths'), 'utf8');
    const ciLanded = /checkLocalImmutability/.test(liveCi);
    const ppLanded = /^src\/lib\/plan-record\.js$/m.test(livePp);

    const dir = mkdtempSync(join(tmpdir(), 'jam404-lock-'));
    cleanups.push(dir);
    for (const d of ['.github', '.sdlc', 'src', 'patches/ts-gate-s2', 'patches/proofs-activation-v3']) {
      if (existsSync(join(REPO_ROOT, d))) {
        cpSync(join(REPO_ROOT, d), join(dir, d), { recursive: true });
      }
    }
    execFileSync('git', ['init', '-q'], { cwd: dir });

    if (!ciLanded) {
      expect(existsSync(ciPatch), `Missing required admin patch: ${ciPatch}`).toBe(true);
      execFileSync('git', ['apply', '--check', ciPatch], { cwd: dir });
      execFileSync('git', ['apply', ciPatch], { cwd: dir });
    }
    if (!ppLanded) {
      expect(existsSync(ppPatch), `Missing required admin patch: ${ppPatch}`).toBe(true);
      execFileSync('git', ['apply', '--check', ppPatch], { cwd: dir });
      execFileSync('git', ['apply', ppPatch], { cwd: dir });
    }

    const protectedPaths = readFileSync(join(dir, '.sdlc/protected-paths'), 'utf8');
    expect(protectedPaths).toMatch(/^src\/lib\/plan-record\.js$/m);

    // Must not break patches/ts-gate-s2/01-protected-paths.patch (used by existing ts-gate and legacy patch bundle tests)
    const tsGatePatch = join(dir, 'patches/ts-gate-s2/01-protected-paths.patch');
    if (existsSync(tsGatePatch)) {
      execFileSync('git', ['apply', '--check', tsGatePatch], { cwd: dir });
    }

    const ciSrc = readFileSync(join(dir, 'src/commands/ci.js'), 'utf8');
    expect(ciSrc).toMatch(/checkLocalImmutability/);
    expect(ciSrc).toMatch(/planner|forbidden|25/i);

    const wfSrc = readFileSync(join(dir, '.github/workflows/contract-gate.yml'), 'utf8');
    const tplSrc = readFileSync(join(dir, 'patches/proofs-activation-v3/contract-gate.yml.txt'), 'utf8');
    expect(wfSrc).toBe(tplSrc);
    expect(wfSrc).toMatch(/contract-gate-enrolled/);
  });
});
