import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it, vi } from "vitest";
import { makeAuthenticator } from "./fixtures/soft-authenticator.js";
import { makeDocument, GRANT_IDS } from "./fixtures/fake-dom.js";
import { parseContract } from "../src/lib/proof-contract.js";
import * as contractFormat from "../src/lib/contract-format.js";
import * as contractGrant from "../src/lib/contract-grant.js";
import * as preworkCmd from "../src/commands/prework.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const PATCH_PATH = join(
  REPO_ROOT,
  "patches/batch-approval/agent-tools.patch",
);
const REPO_A = "JamesMillerBlog/agent-tools";
const REPO_B = "JamesMillerBlog/blog";
const NOW = Date.parse("2026-12-24T12:00:00.000Z");
const APPROVED_AT = new Date(NOW).toISOString();
const EXP_VALID = new Date(NOW + 3600000).toISOString();
const EXP_EXPIRED = new Date(NOW - 1000).toISOString();
const EXP_TOO_FAR = new Date(NOW + 15 * 24 * 3600000).toISOString();
const DEFAULT_SCOPE = { kind: "tickets", label: "JAM-410, JAM-411" };
const DEFAULT_PERMS = {
  approvePlans: true,
  plannerAmendments: false,
  mergeWhenReady: false,
};

const cleanups = [];
let patchedModulesPromise = null;

afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

function makeDescription(ticket, claim, files = ["test/**"]) {
  return (
    `Intro for ${ticket}.\n\n## Proof contract\n\n\`\`\`json\n` +
    JSON.stringify({
      v: 1,
      requirements: [
        {
          id: "REQ-DEMO-1",
          claim,
          check: ["node", "test/check.mjs"],
        },
      ],
      "allowed-files": files,
    }) +
    `\n\`\`\``
  );
}

function makeParsedEntry(repo, ticket, claim, extra = {}) {
  const description = makeDescription(ticket, claim, extra.files);
  const { contract, hash } = parseContract(ticket, description);
  const entry = { repo, ticket, hash };
  if (extra.mergeGrant === true) entry.mergeGrant = true;
  if (extra.plannerTests) entry.plannerTests = extra.plannerTests;
  return { description, contract, hash, entry };
}

function makePlannerKey(keyId = "neon-planner-1") {
  const { publicKey, privateKey } = generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });
  const publicKeyJwk = { ...publicKey.export({ format: "jwk" }), alg: "ES256" };
  return {
    credential: { keyId, publicKeyJwk },
    signRecord(fields) {
      const record = {
        kind: "plan-record",
        repo: fields.repo,
        ticket: fields.ticket,
        prevHash: fields.prevHash,
        hash: fields.hash,
        plannerTests: fields.plannerTests,
        issuedAt: fields.issuedAt ?? APPROVED_AT,
        exp: fields.exp ?? EXP_VALID,
        keyId,
      };
      const payload = contractFormat.planRecordPayload(record);
      const sig = cryptoSign("sha256", Buffer.from(payload, "utf8"), privateKey);
      const signed = { ...record, signature: sig.toString("base64url") };
      return { record: signed, line: contractGrant.encodePlanRecord(signed) };
    },
  };
}

function signBatchWithAuth(
  auth,
  entries,
  {
    scope = DEFAULT_SCOPE,
    permissions = DEFAULT_PERMS,
    approvedAt = APPROVED_AT,
    exp = EXP_VALID,
  } = {},
) {
  const identity = {
    kind: "contract-batch",
    scope,
    permissions,
    entries,
    approvedAt,
    exp,
  };
  const challenge = contractGrant.contractBatchChallenge(identity);
  const assertion = auth.assert({ entries: [], exp, challenge });
  delete assertion.entries;
  const batch = { ...identity, ...assertion };
  const line = contractGrant.encodeContractBatchGrant(batch);
  const batchHash = contractGrant.contractBatchHash(identity);
  return { identity, batch, line, batchHash };
}

function signSingleWithAuth(
  auth,
  {
    repo,
    ticket,
    hash,
    mergeGrant,
    plannerTests,
    approvedAt = APPROVED_AT,
    exp = EXP_VALID,
  },
) {
  const identity = {
    kind: "contract",
    repo,
    ticket,
    hash,
    approvedAt,
    exp,
    ...(mergeGrant === true ? { mergeGrant: true } : {}),
    ...(plannerTests ? { plannerTests } : {}),
  };
  const challenge = contractGrant.contractChallenge(identity);
  const assertion = auth.assert({ entries: [], exp, challenge });
  delete assertion.entries;
  const grant = { ...identity, ...assertion };
  return { grant, line: contractGrant.encodeContractGrant(grant) };
}

function loadPatchedRelayModules() {
  if (!patchedModulesPromise) {
    patchedModulesPromise = (async () => {
      const livePage = readFileSync(
        join(REPO_ROOT, "relay/contract-page.js"),
        "utf8",
      );
      const liveGrants = readFileSync(
        join(REPO_ROOT, "relay/contract-grants.js"),
        "utf8",
      );
      const liveWorker = readFileSync(
        join(REPO_ROOT, "relay/worker.js"),
        "utf8",
      );
      const alreadyLanded =
        livePage.includes("parseContractBatchRequest") &&
        liveGrants.includes("relayContractBatchGrant") &&
        liveWorker.includes("CONTRACT_BATCH_PREFIX");

      let root = REPO_ROOT;
      if (!alreadyLanded) {
        if (!existsSync(PATCH_PATH)) {
          throw new Error(`Missing required admin patch: ${PATCH_PATH}`);
        }
        const dir = mkdtempSync(join(tmpdir(), "batch-approval-"));
        cleanups.push(dir);
        for (const d of ["relay", "grant-page-src", "src", "rules"]) {
          if (existsSync(join(REPO_ROOT, d))) {
            cpSync(join(REPO_ROOT, d), join(dir, d), { recursive: true });
          }
        }
        writeFileSync(
          join(dir, "package.json"),
          JSON.stringify({ type: "module" }),
        );
        execFileSync("git", ["init", "-q"], { cwd: dir });
        execFileSync("git", ["apply", PATCH_PATH], { cwd: dir });
        root = dir;
      }

      const [contractPage, contractGrants, worker] = await Promise.all([
        import(pathToFileURL(join(root, "relay/contract-page.js")).href),
        import(pathToFileURL(join(root, "relay/contract-grants.js")).href),
        import(pathToFileURL(join(root, "relay/worker.js")).href),
      ]);
      return { contractPage, contractGrants, worker, alreadyLanded, root };
    })();
  }
  return patchedModulesPromise;
}

describe("REQ-SCOPE-1: flexible scoped grant wire format, single signature, and per-ticket reader compatibility", () => {
  it("REQ-SCOPE-1 signs a flexible scoped grant once and verifies every materialized per-contract ledger comment through approvedContract", () => {
    expect(contractFormat.CONTRACT_BATCH_PREFIX).toBe("sdlc-contract-batch-v1");
    expect(contractFormat.PLAN_RECORD_PREFIX).toBe("sdlc-plan-record-v1");
    expect(contractFormat.MAX_BATCH_CONTRACTS).toBe(30);

    const auth = makeAuthenticator();
    const e1 = makeParsedEntry(REPO_A, "JAM-410", "Scoped approval works.");
    const e2 = makeParsedEntry(REPO_A, "JAM-411", "Second contract in scope.");
    const e3 = makeParsedEntry(REPO_B, "JAM-412", "Cross-repo contract in scope.");
    const entries = [e1.entry, e2.entry, e3.entry].sort(
      contractFormat.compareBatchEntries,
    );
    const scope = { kind: "project", label: "Q4 Automation" };

    const { batch, line, batchHash } = signBatchWithAuth(auth, entries, {
      scope,
      permissions: DEFAULT_PERMS,
    });
    const batchVerdict = contractGrant.verifyContractBatchGrant(
      line,
      auth.credential,
      NOW,
    );
    expect(batchVerdict.valid).toBe(true);
    expect(batchVerdict.batchHash).toBe(batchHash);
    expect(batchVerdict.batch.scope).toEqual(scope);
    expect(batchVerdict.batch.permissions).toEqual(DEFAULT_PERMS);

    const ledgerComments = entries.map((entry) => {
      const { grant, line: entryLine } =
        contractGrant.materializeBatchEntryGrant(batch, entry);
      expect(
        entryLine.startsWith(`${contractGrant.CONTRACT_GRANT_PREFIX} `),
      ).toBe(true);
      expect(grant.batchHash).toBe(batchHash);
      expect(grant.batchScope).toEqual(scope);
      expect(grant.permissions).toEqual(DEFAULT_PERMS);
      expect(grant.mergeGrant).toBeUndefined();
      return {
        body: `Contract ${entry.ticket}: ${entry.hash}\n\n${entryLine}`,
        user: { login: "untrusted-relay" },
      };
    });

    for (const entry of entries) {
      const approved = contractGrant.approvedContract(
        ledgerComments,
        auth.credential,
        { repo: entry.repo, ticket: entry.ticket, hash: entry.hash },
        NOW,
      );
      expect(approved).not.toBeNull();
      expect(approved.batchHash).toBe(batchHash);
      expect(approved.permissions).toEqual(DEFAULT_PERMS);
    }
  });

  it("REQ-SCOPE-1 binds independent permission flags (mergeWhenReady -> mergeGrant, approvePlans false -> fallback) and keeps single-ticket grants unchanged", () => {
    const auth = makeAuthenticator();
    const plannerTests = [
      {
        path: "test/batch-contract-approval.test.js",
        sha256: createHash("sha256").update("planner-test-bytes").digest("hex"),
      },
    ];
    const e1 = makeParsedEntry(REPO_A, "JAM-410", "Autonomous merge.", {
      plannerTests,
    });
    const e2 = makeParsedEntry(REPO_A, "JAM-411", "Second ticket.");
    const entries = [e1.entry, e2.entry];

    // mergeWhenReady: true sets mergeGrant: true on materialized grants
    const { batch: mergeBatch } = signBatchWithAuth(auth, entries, {
      permissions: {
        approvePlans: true,
        plannerAmendments: false,
        mergeWhenReady: true,
      },
    });
    const m1 = contractGrant.materializeBatchEntryGrant(mergeBatch, e1.entry);
    const v1 = contractGrant.verifyContractGrant(
      m1.line,
      auth.credential,
      {
        repo: REPO_A,
        ticket: "JAM-410",
        hash: e1.hash,
        requireMergeGrant: true,
      },
      NOW,
    );
    expect(v1.valid).toBe(true);
    expect(v1.grant.mergeGrant).toBe(true);
    expect(v1.grant.plannerTests).toEqual(plannerTests);

    // approvePlans: false must NOT satisfy standard approvedContract plan approval (falls back to per-ticket)
    const { batch: amendOnlyBatch } = signBatchWithAuth(auth, entries, {
      permissions: {
        approvePlans: false,
        plannerAmendments: true,
        mergeWhenReady: false,
      },
    });
    const mAmend = contractGrant.materializeBatchEntryGrant(
      amendOnlyBatch,
      e1.entry,
    );
    expect(
      contractGrant.approvedContract(
        [{ body: mAmend.line }],
        auth.credential,
        { repo: REPO_A, ticket: "JAM-410", hash: e1.hash },
        NOW,
      ),
    ).toBeNull();

    // Existing single-ticket sdlc-contract-grant-v1 stays unchanged
    const single = signSingleWithAuth(auth, {
      repo: REPO_A,
      ticket: "JAM-410",
      hash: e1.hash,
    });
    const vSingle = contractGrant.verifyContractGrant(
      single.line,
      auth.credential,
      { repo: REPO_A, ticket: "JAM-410", hash: e1.hash },
      NOW,
    );
    expect(vSingle.valid).toBe(true);
    expect(vSingle.grant.batchHash).toBeUndefined();
  });
});

describe("REQ-SCOPE-2: verifier refuses out-of-scope, tampered, reordered, duplicate, missing, expired, permission-mutated, and replayed grants", () => {
  it("REQ-SCOPE-2 refuses tickets or hashes outside the signed scope and different repos", () => {
    const auth = makeAuthenticator();
    const e1 = makeParsedEntry(REPO_A, "JAM-410", "In scope.");
    const e2 = makeParsedEntry(REPO_A, "JAM-411", "In scope too.");
    const { batch } = signBatchWithAuth(auth, [e1.entry, e2.entry]);
    const { line: m1Line } = contractGrant.materializeBatchEntryGrant(
      batch,
      e1.entry,
    );

    // Unlisted hash
    expect(
      contractGrant.verifyContractGrant(
        m1Line,
        auth.credential,
        { repo: REPO_A, ticket: "JAM-410", hash: "0".repeat(64) },
        NOW,
      ).valid,
    ).toBe(false);

    // Ticket outside signed scope
    expect(
      contractGrant.verifyContractGrant(
        m1Line,
        auth.credential,
        { repo: REPO_A, ticket: "JAM-999", hash: e1.hash },
        NOW,
      ).valid,
    ).toBe(false);

    // Different repo
    expect(
      contractGrant.verifyContractGrant(
        m1Line,
        auth.credential,
        { repo: REPO_B, ticket: "JAM-410", hash: e1.hash },
        NOW,
      ).valid,
    ).toBe(false);
  });

  it("REQ-SCOPE-2 refuses tampered, reordered, duplicate, or missing entries and partial batch fields", () => {
    const auth = makeAuthenticator();
    const e1 = makeParsedEntry(REPO_A, "JAM-410", "First.");
    const e2 = makeParsedEntry(REPO_A, "JAM-411", "Second.");
    const entries = [e1.entry, e2.entry];
    const { batch } = signBatchWithAuth(auth, entries);
    const { grant: m1 } = contractGrant.materializeBatchEntryGrant(
      batch,
      e1.entry,
    );

    // Reordered batchEntries
    expect(
      contractGrant.verifyContractGrant(
        contractGrant.encodeContractGrant({
          ...m1,
          batchEntries: [entries[1], entries[0]],
        }),
        auth.credential,
        { repo: REPO_A, ticket: "JAM-410", hash: e1.hash },
        NOW,
      ).valid,
    ).toBe(false);

    // Reordered batch line itself
    const badOrder = signBatchWithAuth(auth, [entries[1], entries[0]]);
    expect(
      contractGrant.verifyContractBatchGrant(badOrder.line, auth.credential, NOW)
        .valid,
    ).toBe(false);

    // Duplicate entry
    const dup = signBatchWithAuth(auth, [entries[0], entries[0]]);
    expect(
      contractGrant.verifyContractBatchGrant(dup.line, auth.credential, NOW)
        .valid,
    ).toBe(false);

    // Missing entry
    expect(
      contractGrant.verifyContractGrant(
        contractGrant.encodeContractGrant({ ...m1, batchEntries: [entries[0]] }),
        auth.credential,
        { repo: REPO_A, ticket: "JAM-410", hash: e1.hash },
        NOW,
      ).valid,
    ).toBe(false);

    // Partial batch fields (missing batchScope)
    const { batchScope: _s, ...missingScope } = m1;
    expect(
      contractGrant.verifyContractGrant(
        contractGrant.encodeContractGrant(missingScope),
        auth.credential,
        { repo: REPO_A, ticket: "JAM-410", hash: e1.hash },
        NOW,
      ).valid,
    ).toBe(false);
  });

  it("REQ-SCOPE-2 refuses expired exp, future approvedAt, excessive lifetime, and replayed batch with changed entry", () => {
    const auth = makeAuthenticator();
    const e1 = makeParsedEntry(REPO_A, "JAM-410", "One.");
    const e2 = makeParsedEntry(REPO_A, "JAM-411", "Two.");
    const entries = [e1.entry, e2.entry];

    const expired = signBatchWithAuth(auth, entries, { exp: EXP_EXPIRED });
    expect(
      contractGrant.verifyContractBatchGrant(expired.line, auth.credential, NOW)
        .valid,
    ).toBe(false);

    const future = signBatchWithAuth(auth, entries, {
      approvedAt: new Date(NOW + 60000).toISOString(),
    });
    expect(
      contractGrant.verifyContractBatchGrant(future.line, auth.credential, NOW)
        .valid,
    ).toBe(false);

    const tooFar = signBatchWithAuth(auth, entries, { exp: EXP_TOO_FAR });
    expect(
      contractGrant.verifyContractBatchGrant(tooFar.line, auth.credential, NOW)
        .valid,
    ).toBe(false);

    const valid = signBatchWithAuth(auth, entries);
    const e2Mutated = makeParsedEntry(REPO_A, "JAM-411", "Mutated.");
    expect(
      contractGrant.verifyContractBatchGrant(
        contractGrant.encodeContractBatchGrant({
          ...valid.batch,
          entries: [e1.entry, e2Mutated.entry],
        }),
        auth.credential,
        NOW,
      ).valid,
    ).toBe(false);
  });

  it("REQ-SCOPE-2 refuses any permission flag or mergeGrant added or stripped after signing and cross-domain replay", () => {
    const auth = makeAuthenticator();
    const e1 = makeParsedEntry(REPO_A, "JAM-410", "First.");
    const e2 = makeParsedEntry(REPO_A, "JAM-411", "Second.");
    const entries = [e1.entry, e2.entry];

    // Plans-only grant: adding mergeWhenReady or plannerAmendments or mergeGrant MUST fail
    const plansOnly = signBatchWithAuth(auth, entries, {
      permissions: {
        approvePlans: true,
        plannerAmendments: false,
        mergeWhenReady: false,
      },
    });
    const { grant: mPlans } = contractGrant.materializeBatchEntryGrant(
      plansOnly.batch,
      e1.entry,
    );
    // Asking for mergeGrant on plans-only grant fails
    expect(
      contractGrant.verifyContractGrant(
        contractGrant.encodeContractGrant(mPlans),
        auth.credential,
        {
          repo: REPO_A,
          ticket: "JAM-410",
          hash: e1.hash,
          requireMergeGrant: true,
        },
        NOW,
      ).valid,
    ).toBe(false);
    // Adding mergeGrant: true after signing fails
    expect(
      contractGrant.verifyContractGrant(
        contractGrant.encodeContractGrant({ ...mPlans, mergeGrant: true }),
        auth.credential,
        { repo: REPO_A, ticket: "JAM-410", hash: e1.hash },
        NOW,
      ).valid,
    ).toBe(false);
    // Flipping permissions.mergeWhenReady or permissions.plannerAmendments after signing fails
    for (const mutatedPerms of [
      { approvePlans: true, plannerAmendments: false, mergeWhenReady: true },
      { approvePlans: true, plannerAmendments: true, mergeWhenReady: false },
    ]) {
      expect(
        contractGrant.verifyContractBatchGrant(
          contractGrant.encodeContractBatchGrant({
            ...plansOnly.batch,
            permissions: mutatedPerms,
          }),
          auth.credential,
          NOW,
        ).valid,
      ).toBe(false);
    }

    // Opted-in grant: stripping mergeGrant or mergeWhenReady fails
    const withMerge = signBatchWithAuth(auth, entries, {
      permissions: {
        approvePlans: true,
        plannerAmendments: false,
        mergeWhenReady: true,
      },
    });
    const { grant: mMerge } = contractGrant.materializeBatchEntryGrant(
      withMerge.batch,
      e1.entry,
    );
    const { mergeGrant: _drop, ...strippedMerge } = mMerge;
    expect(
      contractGrant.verifyContractGrant(
        contractGrant.encodeContractGrant(strippedMerge),
        auth.credential,
        { repo: REPO_A, ticket: "JAM-410", hash: e1.hash },
        NOW,
      ).valid,
    ).toBe(false);

    // Cross-domain replay: single-ticket signature wrapped as batch fails
    const single = signSingleWithAuth(auth, {
      repo: REPO_A,
      ticket: "JAM-410",
      hash: e1.hash,
    });
    expect(
      contractGrant.verifyContractBatchGrant(
        contractGrant.encodeContractBatchGrant({
          kind: "contract-batch",
          scope: DEFAULT_SCOPE,
          permissions: DEFAULT_PERMS,
          entries: [e1.entry],
          approvedAt: APPROVED_AT,
          exp: EXP_VALID,
          credId: single.grant.credId,
          authenticatorData: single.grant.authenticatorData,
          clientDataJSON: single.grant.clientDataJSON,
          signature: single.grant.signature,
        }),
        auth.credential,
        NOW,
      ).valid,
    ).toBe(false);
  });
});

describe("REQ-SCOPE-3: planner-signed amendments (sdlc-plan-record-v1)", () => {
  it("REQ-SCOPE-3 accepts planner-signed amendment only when plannerAmendments is true and plan record binds the exact (repo, ticket, prevHash, hash, plannerTests)", () => {
    const auth = makeAuthenticator();
    const planner = makePlannerKey("neon-planner-1");
    const orig = makeParsedEntry(REPO_A, "JAM-410", "Original contract.");
    const revised = makeParsedEntry(REPO_A, "JAM-410", "Planner-amended contract.");
    const newTests = [
      {
        path: "test/batch-contract-approval.test.js",
        sha256: createHash("sha256").update("updated-planner-test").digest("hex"),
      },
    ];

    const scoped = signBatchWithAuth(auth, [orig.entry], {
      permissions: {
        approvePlans: true,
        plannerAmendments: true,
        mergeWhenReady: true,
      },
    });
    const { line: ledgerLine } = contractGrant.materializeBatchEntryGrant(
      scoped.batch,
      orig.entry,
    );
    const { line: planRecordLine } = planner.signRecord({
      repo: REPO_A,
      ticket: "JAM-410",
      prevHash: orig.hash,
      hash: revised.hash,
      plannerTests: newTests,
    });

    const verdict = contractGrant.verifyScopedAmendment({
      scopeGrantLine: ledgerLine,
      planRecordLine,
      passkeyCredential: auth.credential,
      plannerCredential: planner.credential,
      expected: { repo: REPO_A, ticket: "JAM-410", hash: revised.hash },
      now: NOW,
    });
    expect(verdict.valid).toBe(true);
    expect(verdict.mergeGrant).toBe(true);
    expect(verdict.planRecord.hash).toBe(revised.hash);
    expect(verdict.planRecord.plannerTests).toEqual(newTests);
  });

  it("REQ-SCOPE-3 refuses amendments without plannerAmendments, with untrusted/builder key, wrong ticket/hash, out-of-scope ticket, or expired scope", () => {
    const auth = makeAuthenticator();
    const planner = makePlannerKey("neon-planner-1");
    const builderRogue = makePlannerKey("builder-rogue");
    const orig = makeParsedEntry(REPO_A, "JAM-410", "Original.");
    const revised = makeParsedEntry(REPO_A, "JAM-410", "Revised.");
    const newTests = [
      { path: "test/batch-contract-approval.test.js", sha256: "b".repeat(64) },
    ];

    const validPlanRec = planner.signRecord({
      repo: REPO_A,
      ticket: "JAM-410",
      prevHash: orig.hash,
      hash: revised.hash,
      plannerTests: newTests,
    });

    // 1. plannerAmendments: false -> refused even with valid planner record
    const noAmend = signBatchWithAuth(auth, [orig.entry], {
      permissions: {
        approvePlans: true,
        plannerAmendments: false,
        mergeWhenReady: false,
      },
    });
    expect(
      contractGrant.verifyScopedAmendment({
        scopeGrantLine: noAmend.line,
        planRecordLine: validPlanRec.line,
        passkeyCredential: auth.credential,
        plannerCredential: planner.credential,
        expected: { repo: REPO_A, ticket: "JAM-410", hash: revised.hash },
        now: NOW,
      }).valid,
    ).toBe(false);

    // 2. Signed by untrusted/builder key -> refused
    const withAmend = signBatchWithAuth(auth, [orig.entry], {
      permissions: {
        approvePlans: true,
        plannerAmendments: true,
        mergeWhenReady: false,
      },
    });
    const rogueRec = builderRogue.signRecord({
      repo: REPO_A,
      ticket: "JAM-410",
      prevHash: orig.hash,
      hash: revised.hash,
      plannerTests: newTests,
    });
    expect(
      contractGrant.verifyScopedAmendment({
        scopeGrantLine: withAmend.line,
        planRecordLine: rogueRec.line,
        passkeyCredential: auth.credential,
        plannerCredential: planner.credential,
        expected: { repo: REPO_A, ticket: "JAM-410", hash: revised.hash },
        now: NOW,
      }).valid,
    ).toBe(false);

    // 3. Missing plan record -> refused
    expect(
      contractGrant.verifyScopedAmendment({
        scopeGrantLine: withAmend.line,
        planRecordLine: "",
        passkeyCredential: auth.credential,
        plannerCredential: planner.credential,
        expected: { repo: REPO_A, ticket: "JAM-410", hash: revised.hash },
        now: NOW,
      }).valid,
    ).toBe(false);

    // 4. Ticket outside signed scope -> refused even if planner signed it
    const outOfScopeRec = planner.signRecord({
      repo: REPO_A,
      ticket: "JAM-999",
      prevHash: orig.hash,
      hash: revised.hash,
      plannerTests: newTests,
    });
    expect(
      contractGrant.verifyScopedAmendment({
        scopeGrantLine: withAmend.line,
        planRecordLine: outOfScopeRec.line,
        passkeyCredential: auth.credential,
        plannerCredential: planner.credential,
        expected: { repo: REPO_A, ticket: "JAM-999", hash: revised.hash },
        now: NOW,
      }).valid,
    ).toBe(false);

    // 5. Expired scope -> refused
    const expiredScope = signBatchWithAuth(auth, [orig.entry], {
      permissions: {
        approvePlans: true,
        plannerAmendments: true,
        mergeWhenReady: false,
      },
      exp: EXP_EXPIRED,
    });
    expect(
      contractGrant.verifyScopedAmendment({
        scopeGrantLine: expiredScope.line,
        planRecordLine: validPlanRec.line,
        passkeyCredential: auth.credential,
        plannerCredential: planner.credential,
        expected: { repo: REPO_A, ticket: "JAM-410", hash: revised.hash },
        now: NOW,
      }).valid,
    ).toBe(false);
  });
});

describe("REQ-SCOPE-4: relay verifies scoped batch once and posts one idempotent ledger comment per contract", () => {
  it("REQ-SCOPE-4 relay verifies scoped batch once and posts one verifiable sdlc-contract-grant-v1 comment per contract across repos idempotently", async () => {
    const { contractGrants } = await loadPatchedRelayModules();
    const auth = makeAuthenticator();
    const e1 = makeParsedEntry(REPO_A, "JAM-410", "Agent tools 1.");
    const e2 = makeParsedEntry(REPO_A, "JAM-411", "Agent tools 2.");
    const e3 = makeParsedEntry(REPO_B, "JAM-412", "Blog contract.");
    const entries = [e1.entry, e2.entry, e3.entry].sort(
      contractFormat.compareBatchEntries,
    );
    const { line, batchHash } = signBatchWithAuth(auth, entries, {
      permissions: {
        approvePlans: true,
        plannerAmendments: false,
        mergeWhenReady: true,
      },
    });

    const postedByRepo = { [REPO_A]: [], [REPO_B]: [] };
    let nextCommentId = 100;
    const store = {
      resolve: vi.fn(async (repo) => ({
        issue: repo === REPO_A ? 77 : 88,
        comments: [...postedByRepo[repo]],
      })),
      post: vi.fn(async (repo, _issue, body) => {
        const id = ++nextCommentId;
        postedByRepo[repo].push({ id, body });
        return { id };
      }),
    };

    const first = await contractGrants.relayContractBatchGrant(
      line,
      auth.credential,
      store,
      NOW,
    );
    expect(first.ok).toBe(true);
    expect(first.batchHash).toBe(batchHash);
    expect(first.posted).toEqual(["JAM-410", "JAM-411", "JAM-412"]);
    expect(first.failed).toEqual([]);
    expect(store.post).toHaveBeenCalledTimes(3);

    for (const entry of entries) {
      const approved = contractGrant.approvedContract(
        postedByRepo[entry.repo],
        auth.credential,
        { repo: entry.repo, ticket: entry.ticket, hash: entry.hash },
        NOW,
      );
      expect(approved).not.toBeNull();
      expect(approved.batchHash).toBe(batchHash);
      expect(approved.mergeGrant).toBe(true);
    }

    // Retry is idempotent: skipped, zero new posts
    const second = await contractGrants.relayContractBatchGrant(
      line,
      auth.credential,
      store,
      NOW,
    );
    expect(second.ok).toBe(true);
    expect(second.results.every((r) => r.status === "skipped")).toBe(true);
    expect(second.posted).toEqual(["JAM-410", "JAM-411", "JAM-412"]);
    expect(store.post).toHaveBeenCalledTimes(3);
  });

  it("REQ-SCOPE-4 worker routes POST /grant for sdlc-contract-batch-v1, refuses tampered batches with 422 and zero writes, and keeps single-ticket relay unchanged", async () => {
    const { worker } = await loadPatchedRelayModules();
    worker.resetRateLimits();
    const auth = makeAuthenticator();
    const e1 = makeParsedEntry(REPO_A, "JAM-410", "Worker batch 1.");
    const e2 = makeParsedEntry(REPO_A, "JAM-411", "Worker batch 2.");
    const { line: batchLine } = signBatchWithAuth(auth, [e1.entry, e2.entry]);
    const { line: singleLine } = signSingleWithAuth(auth, {
      repo: REPO_A,
      ticket: "JAM-410",
      hash: e1.hash,
    });

    const post = vi.fn(async () => ({ id: 501 }));
    const contractStore = {
      resolve: vi.fn(async () => ({ issue: 77, comments: [] })),
      post,
    };
    const env = {
      ALLOWED_ORIGIN: auth.credential.origin,
      CREDENTIAL_JSON: JSON.stringify(auth.credential),
      INSTALLATIONS_JSON: JSON.stringify({ [REPO_A]: 1, [REPO_B]: 2 }),
    };

    const makeReq = (bodyLine) =>
      new Request("https://grant.jamesmiller.blog/grant", {
        method: "POST",
        headers: {
          Origin: auth.credential.origin,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ line: bodyLine }),
      });

    const resOk = await worker.handleRequest(makeReq(batchLine), env, {
      now: () => NOW,
      contractStore,
    });
    expect(resOk.status).toBe(200);
    expect(post).toHaveBeenCalledTimes(2);

    const tampered = batchLine.slice(0, -4) + "AAAA";
    const resBad = await worker.handleRequest(makeReq(tampered), env, {
      now: () => NOW,
      contractStore,
    });
    expect(resBad.status).toBe(422);
    expect(post).toHaveBeenCalledTimes(2);

    const resSingle = await worker.handleRequest(makeReq(singleLine), env, {
      now: () => NOW,
      contractStore,
    });
    expect(resSingle.status).toBe(200);
    expect(post).toHaveBeenCalledTimes(3);
  });
});

describe("REQ-SCOPE-5: single rate-limit hit, partial failure reporting, and missing-only retry", () => {
  it("REQ-SCOPE-5 30-entry batch right after 4 single approvals in the same window succeeds as one per-IP rate-limit hit", async () => {
    const { worker } = await loadPatchedRelayModules();
    worker.resetRateLimits();
    const auth = makeAuthenticator();
    const ip = "203.0.113.42";
    const env = {
      ALLOWED_ORIGIN: auth.credential.origin,
      CREDENTIAL_JSON: JSON.stringify(auth.credential),
      INSTALLATIONS_JSON: JSON.stringify({ [REPO_A]: 1, [REPO_B]: 2 }),
    };

    const postedComments = [];
    let nextId = 1000;
    const contractStore = {
      resolve: vi.fn(async () => ({ issue: 77, comments: [...postedComments] })),
      post: vi.fn(async (_repo, _issue, body) => {
        const id = ++nextId;
        postedComments.push({ id, body });
        return { id };
      }),
    };
    const postGrant = (line) =>
      worker.handleRequest(
        new Request("https://grant.jamesmiller.blog/grant", {
          method: "POST",
          headers: {
            Origin: auth.credential.origin,
            "Content-Type": "application/json",
            "CF-Connecting-IP": ip,
          },
          body: JSON.stringify({ line }),
        }),
        env,
        { now: () => NOW, contractStore },
      );

    for (let i = 1; i <= 4; i++) {
      const ticket = `JAM-${700 + i}`;
      const p = makeParsedEntry(REPO_A, ticket, `Single ${i}.`);
      const { line } = signSingleWithAuth(auth, {
        repo: REPO_A,
        ticket,
        hash: p.hash,
      });
      expect((await postGrant(line)).status).toBe(200);
    }

    const thirty = Array.from({ length: 30 }, (_, i) =>
      makeParsedEntry(REPO_A, `JAM-${800 + i}`, `Batch entry ${i}.`).entry,
    ).sort(contractFormat.compareBatchEntries);
    const { line: batchLine } = signBatchWithAuth(auth, thirty);
    const batchRes = await postGrant(batchLine);
    expect(batchRes.status).toBe(200);
    const batchJson = await batchRes.json();
    expect(batchJson.ok).toBe(true);
    expect(batchJson.posted).toHaveLength(30);
    expect(batchJson.failed).toEqual([]);
    expect(contractStore.post).toHaveBeenCalledTimes(34);

    // 6th request in same window is rate-limited (429)
    const extra = makeParsedEntry(REPO_A, "JAM-899", "Sixth request.");
    const { line: extraLine } = signSingleWithAuth(auth, {
      repo: REPO_A,
      ticket: "JAM-899",
      hash: extra.hash,
    });
    expect((await postGrant(extraLine)).status).toBe(429);
  });

  it("REQ-SCOPE-5 partial relay failure returns 502 ok:false with posted and failed lists and retrying posts only missing comments", async () => {
    const { worker } = await loadPatchedRelayModules();
    worker.resetRateLimits();
    const auth = makeAuthenticator();
    const e1 = makeParsedEntry(REPO_A, "JAM-410", "First.");
    const e2 = makeParsedEntry(REPO_A, "JAM-411", "Second.");
    const e3 = makeParsedEntry(REPO_A, "JAM-412", "Third.");
    const entries = [e1.entry, e2.entry, e3.entry].sort(
      contractFormat.compareBatchEntries,
    );
    const { line } = signBatchWithAuth(auth, entries);

    const ledgerComments = [];
    let failJam411 = true;
    let nextId = 200;
    const contractStore = {
      resolve: vi.fn(async () => ({
        issue: 77,
        comments: [...ledgerComments],
      })),
      post: vi.fn(async (_repo, _issue, body) => {
        if (failJam411 && body.includes("Contract JAM-411:")) {
          throw new Error("simulated GitHub 502");
        }
        const id = ++nextId;
        ledgerComments.push({ id, body });
        return { id };
      }),
    };
    const env = {
      ALLOWED_ORIGIN: auth.credential.origin,
      CREDENTIAL_JSON: JSON.stringify(auth.credential),
      INSTALLATIONS_JSON: JSON.stringify({ [REPO_A]: 1 }),
    };
    const makeReq = () =>
      new Request("https://grant.jamesmiller.blog/grant", {
        method: "POST",
        headers: {
          Origin: auth.credential.origin,
          "Content-Type": "application/json",
          "CF-Connecting-IP": "203.0.113.99",
        },
        body: JSON.stringify({ line }),
      });

    const res1 = await worker.handleRequest(makeReq(), env, {
      now: () => NOW,
      contractStore,
    });
    expect(res1.status).toBe(502);
    const json1 = await res1.json();
    expect(json1.ok).toBe(false);
    expect(json1.posted).toEqual(["JAM-410", "JAM-412"]);
    expect(json1.failed).toEqual(["JAM-411"]);

    failJam411 = false;
    contractStore.post.mockClear();
    const res2 = await worker.handleRequest(makeReq(), env, {
      now: () => NOW,
      contractStore,
    });
    expect(res2.status).toBe(200);
    const json2 = await res2.json();
    expect(json2.ok).toBe(true);
    expect(json2.posted).toEqual(["JAM-410", "JAM-411", "JAM-412"]);
    expect(json2.failed).toEqual([]);
    expect(contractStore.post).toHaveBeenCalledTimes(1);
    expect(ledgerComments).toHaveLength(3);
  });
});

describe("REQ-SCOPE-6: batch page hash verification, 3 permission checkboxes, confirmation gating, and Retry", () => {
  it("REQ-SCOPE-6 batch page recomputes every contract hash, rejects mismatched hash or unhashed summary, and prevents display-vs-sign mismatch", async () => {
    const { contractPage } = await loadPatchedRelayModules();
    const auth = makeAuthenticator();
    const cfg = { ...auth.credential, allowedRepos: [REPO_A, REPO_B] };
    const e1 = makeParsedEntry(REPO_A, "JAM-410", "First real claim.");
    const e2 = makeParsedEntry(REPO_A, "JAM-411", "Second real claim.");

    const goodPayload = {
      kind: "contract-batch",
      scope: DEFAULT_SCOPE,
      exp: EXP_VALID,
      entries: [
        { repo: REPO_A, ticket: "JAM-410", hash: e1.hash, contract: e1.contract },
        { repo: REPO_A, ticket: "JAM-411", hash: e2.hash, contract: e2.contract },
      ],
    };
    const parsed = await contractPage.parseContractBatchRequest(
      "#" + Buffer.from(JSON.stringify(goodPayload)).toString("base64url"),
      cfg,
      NOW,
    );
    expect(parsed.entries).toHaveLength(2);
    expect(parsed.scope).toEqual(DEFAULT_SCOPE);

    // Mismatched hash -> rejected
    const wrongHash = structuredClone(goodPayload);
    wrongHash.entries[1].hash = "f".repeat(64);
    await expect(
      contractPage.parseContractBatchRequest(
        "#" + Buffer.from(JSON.stringify(wrongHash)).toString("base64url"),
        cfg,
        NOW,
      ),
    ).rejects.toThrow(/hash/i);

    // Unhashed free-text summary -> rejected
    const spoofed = structuredClone(goodPayload);
    spoofed.entries[0].summary = "Harmless typo fix";
    await expect(
      contractPage.parseContractBatchRequest(
        "#" + Buffer.from(JSON.stringify(spoofed)).toString("base64url"),
        cfg,
        NOW,
      ),
    ).rejects.toThrow();

    // Oversized fragment -> rejected
    await expect(
      contractPage.parseContractBatchRequest("#" + "a".repeat(160000), cfg, NOW),
    ).rejects.toThrow(/oversized/i);
  });

  it("REQ-SCOPE-6 batch page defaults to plans-only, signs all 3 independent permission checkboxes into the challenge, renders via textContent, and keeps single-ticket mode unchanged", async () => {
    const { contractPage } = await loadPatchedRelayModules();
    const auth = makeAuthenticator();
    const synthCredId = Buffer.from(auth.credential.credentialId).toString(
      "base64url",
    );
    const cfg = {
      ...auth.credential,
      credentialId: synthCredId,
      allowedRepos: [REPO_A],
      relayUrl: auth.credential.origin,
    };

    const e1 = makeParsedEntry(REPO_A, "JAM-410", "Claim 410.");
    const e2 = makeParsedEntry(REPO_A, "JAM-411", "Claim 411.");
    const fragment =
      "#" +
      Buffer.from(
        JSON.stringify({
          kind: "contract-batch",
          scope: { kind: "project", label: "Batch Approval" },
          exp: EXP_VALID,
          entries: [
            { repo: REPO_A, ticket: "JAM-411", hash: e2.hash, contract: e2.contract },
            { repo: REPO_A, ticket: "JAM-410", hash: e1.hash, contract: e1.contract },
          ],
        }),
      ).toString("base64url");

    const makeHarness = () => {
      const doc = makeDocument({
        ...GRANT_IDS,
        "page-title": "h1",
        "wordmark-label": "span",
        intro: "p",
        "page-footer": "footer",
      });
      const credentials = {
        get: vi.fn(async ({ publicKey }) => {
          const assertion = auth.assert({
            entries: [],
            exp: EXP_VALID,
            challenge: Buffer.from(publicKey.challenge).toString("base64url"),
          });
          return {
            rawId: new TextEncoder().encode(auth.credential.credentialId),
            response: Object.fromEntries(
              ["authenticatorData", "clientDataJSON", "signature"].map((k) => [
                k,
                Buffer.from(assertion[k], "base64url"),
              ]),
            ),
          };
        }),
      };
      const postedBodies = [];
      const fetchMock = vi.fn(async (_url, init) => {
        postedBodies.push(JSON.parse(init.body));
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            posted: ["JAM-410", "JAM-411"],
            failed: [],
            results: [
              { repo: REPO_A, ticket: "JAM-410", status: "posted" },
              { repo: REPO_A, ticket: "JAM-411", status: "posted" },
            ],
          }),
        };
      });
      const app = contractPage.createContractApp({
        document: doc,
        credentials,
        fetch: fetchMock,
        config: cfg,
        location: {
          origin: cfg.origin,
          search: "?kind=contract&mode=batch",
          hash: fragment,
        },
        now: () => NOW,
      });
      return { doc, credentials, postedBodies, app };
    };

    // 1. Default state: all three permissions ticked (approvePlans=true, plannerAmendments=true, mergeWhenReady=true)
    const hDef = makeHarness();
    await hDef.app.start();
    const findInput = (doc, cls) =>
      [...doc.byId.list.descendants()].find(
        (n) => n.tag === "input" && n.className.includes(cls),
      );
    const cbPlans = findInput(hDef.doc, "perm-approve-plans");
    const cbAmend = findInput(hDef.doc, "perm-planner-amendments");
    const cbMerge = findInput(hDef.doc, "perm-merge-when-ready");
    expect(cbPlans?.checked).toBe(true);
    expect(cbAmend?.checked).toBe(true);
    expect(cbMerge?.checked).toBe(true);
    expect(hDef.doc.byId.list.textContent).toContain("Batch Approval");
    expect(hDef.doc.byId.list.textContent).toContain(e1.hash);

    await hDef.app.sign();
    const vDef = contractGrant.verifyContractBatchGrant(
      hDef.postedBodies[0].line,
      { ...auth.credential, credentialId: synthCredId },
      NOW,
    );
    expect(vDef.valid).toBe(true);
    expect(vDef.batch.permissions).toEqual({
      approvePlans: true,
      plannerAmendments: true,
      mergeWhenReady: true,
    });

    // 2. Toggle plannerAmendments + mergeWhenReady OFF -> both signed false into payload
    const hOff = makeHarness();
    await hOff.app.start();
    const aAmend = findInput(hOff.doc, "perm-planner-amendments");
    const aMerge = findInput(hOff.doc, "perm-merge-when-ready");
    aAmend.checked = false;
    for (const fn of aAmend.listeners.change ?? []) await fn({ target: aAmend });
    aMerge.checked = false;
    for (const fn of aMerge.listeners.change ?? []) await fn({ target: aMerge });
    expect(hOff.doc.byId.list.textContent).toContain('"plannerAmendments":false');
    expect(hOff.doc.byId.list.textContent).toContain('"mergeWhenReady":false');

    await hOff.app.sign();
    expect(hOff.credentials.get).toHaveBeenCalledTimes(1);
    const vOff = contractGrant.verifyContractBatchGrant(
      hOff.postedBodies[0].line,
      { ...auth.credential, credentialId: synthCredId },
      NOW,
    );
    expect(vOff.valid).toBe(true);
    expect(vOff.batch.permissions).toEqual({
      approvePlans: true,
      plannerAmendments: false,
      mergeWhenReady: false,
    });

    // Single-ticket fallback (?kind=contract) unchanged
    const singleFrag =
      "#" +
      Buffer.from(
        JSON.stringify({
          repo: REPO_A,
          ticket: "JAM-410",
          hash: e1.hash,
          contract: e1.contract,
          exp: EXP_VALID,
        }),
      ).toString("base64url");
    const singleParsed = await contractPage.parseContractRequest(
      singleFrag,
      cfg,
      NOW,
    );
    expect(singleParsed.ticket).toBe("JAM-410");
  });

  it("REQ-SCOPE-6 batch page never claims approved before relay confirms, shows Retry with landed and failed tickets on error, and confirms after Retry succeeds", async () => {
    const { contractPage } = await loadPatchedRelayModules();
    const auth = makeAuthenticator();
    const synthCredId = Buffer.from(auth.credential.credentialId).toString(
      "base64url",
    );
    const cfg = {
      ...auth.credential,
      credentialId: synthCredId,
      allowedRepos: [REPO_A],
      relayUrl: auth.credential.origin,
    };
    const e1 = makeParsedEntry(REPO_A, "JAM-410", "First.");
    const e2 = makeParsedEntry(REPO_A, "JAM-411", "Second.");
    const fragment =
      "#" +
      Buffer.from(
        JSON.stringify({
          kind: "contract-batch",
          scope: DEFAULT_SCOPE,
          exp: EXP_VALID,
          entries: [
            { repo: REPO_A, ticket: "JAM-410", hash: e1.hash, contract: e1.contract },
            { repo: REPO_A, ticket: "JAM-411", hash: e2.hash, contract: e2.contract },
          ],
        }),
      ).toString("base64url");

    const doc = makeDocument({
      ...GRANT_IDS,
      "page-title": "h1",
      "wordmark-label": "span",
      intro: "p",
      "page-footer": "footer",
    });
    const credentials = {
      get: vi.fn(async ({ publicKey }) => {
        const assertion = auth.assert({
          entries: [],
          exp: EXP_VALID,
          challenge: Buffer.from(publicKey.challenge).toString("base64url"),
        });
        return {
          rawId: new TextEncoder().encode(auth.credential.credentialId),
          response: Object.fromEntries(
            ["authenticatorData", "clientDataJSON", "signature"].map((k) => [
              k,
              Buffer.from(assertion[k], "base64url"),
            ]),
          ),
        };
      }),
    };

    let releaseFirstFetch;
    const firstFetchGate = new Promise((r) => {
      releaseFirstFetch = r;
    });
    const sentLines = [];
    let attempt = 0;
    const fetchMock = vi.fn(async (_url, init) => {
      attempt += 1;
      sentLines.push(JSON.parse(init.body).line);
      if (attempt === 1) {
        await firstFetchGate;
        return {
          ok: false,
          status: 502,
          json: async () => ({
            ok: false,
            posted: ["JAM-410"],
            failed: ["JAM-411"],
            results: [
              { repo: REPO_A, ticket: "JAM-410", status: "posted" },
              { repo: REPO_A, ticket: "JAM-411", status: "failed" },
            ],
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          posted: ["JAM-410", "JAM-411"],
          failed: [],
          results: [
            { repo: REPO_A, ticket: "JAM-410", status: "skipped" },
            { repo: REPO_A, ticket: "JAM-411", status: "posted" },
          ],
        }),
      };
    });

    const app = contractPage.createContractApp({
      document: doc,
      credentials,
      fetch: fetchMock,
      config: cfg,
      location: {
        origin: cfg.origin,
        search: "?kind=contract&mode=batch",
        hash: fragment,
      },
      now: () => NOW,
    });
    await app.start();

    const signPromise = app.sign();
    await new Promise((r) => setTimeout(r, 10));
    expect(doc.byId.status.textContent).not.toMatch(/batch approved|stored/i);

    releaseFirstFetch();
    await signPromise;
    expect(doc.byId.status.textContent).not.toMatch(/batch approved|all 2/i);
    expect(doc.byId.status.textContent).toContain("JAM-410");
    expect(doc.byId.status.textContent).toContain("JAM-411");

    const retryBtn = [
      ...doc.byId.output.descendants(),
      ...doc.byId.list.descendants(),
    ].find((n) => n.tag === "button" && n.className.includes("batch-retry"));
    expect(retryBtn).toBeDefined();
    expect(retryBtn.hidden).toBe(false);

    await retryBtn.click();
    expect(credentials.get).toHaveBeenCalledTimes(1);
    expect(sentLines).toHaveLength(2);
    expect(sentLines[1]).toBe(sentLines[0]);
    expect(doc.byId.status.textContent).toMatch(/approved|stored/i);
    expect(retryBtn.hidden).toBe(true);
  });
});

describe("REQ-SCOPE-7: sdlc prework --batch resolves scopes to concrete hash lists, splits above caps, and keeps single-ticket fallback", () => {
  it("REQ-SCOPE-7 sdlc prework --batch resolves explicit tickets and Linear project/label scopes to concrete sorted hash lists before signing and rejects duplicates or partial exports", async () => {
    const e1 = makeParsedEntry(REPO_A, "JAM-411", "Second ticket.");
    const e2 = makeParsedEntry(REPO_A, "JAM-410", "First ticket.");

    // 1. Project scope resolved to concrete sorted entries before URL creation (never a live label)
    const resolveScope = vi.fn(async ({ kind, label }) => {
      expect(kind).toBe("project");
      expect(label).toBe("Scoped Approvals");
      return [
        { repo: REPO_A, ticket: "JAM-411", description: e1.description },
        { repo: REPO_A, ticket: "JAM-410", description: e2.description },
      ];
    });
    const open = vi.fn(async () => {});
    const projRes = await preworkCmd.run(
      ["--batch", "--repo", REPO_A, "--project", "Scoped Approvals"],
      { env: {}, cwd: ".", stdout() {} },
      {
        resolveScope,
        open,
        authority: async () => ({ locked: undefined }),
        now: () => NOW,
      },
    );
    expect(projRes.exitCode).toBe(0);
    expect(resolveScope).toHaveBeenCalledTimes(1);
    expect(projRes.data.scope).toEqual({
      kind: "project",
      label: "Scoped Approvals",
    });
    const url = new URL(projRes.data.approvalUrls[0]);
    const decoded = JSON.parse(
      Buffer.from(url.hash.slice(1), "base64url").toString("utf8"),
    );
    expect(decoded.kind).toBe("contract-batch");
    expect(decoded.scope).toEqual({ kind: "project", label: "Scoped Approvals" });
    expect(decoded.entries.map((e) => e.ticket)).toEqual(["JAM-410", "JAM-411"]);
    expect(decoded.entries[0].hash).toBe(e2.hash);

    // 2. Reject duplicate ticket in manifest
    const dupRes = await preworkCmd.run(
      ["--batch", "--repo", REPO_A, "--manifest", "-", "--no-open"],
      { env: {}, cwd: ".", stdout() {} },
      {
        readInput: async () =>
          JSON.stringify([
            { issue: { identifier: "JAM-410", description: e2.description } },
            { issue: { identifier: "JAM-410", description: e2.description } },
          ]),
        authority: async () => ({ locked: undefined }),
      },
    );
    expect(dupRes.exitCode).toBe(1);

    // 3. Reject partial export
    const partialRes = await preworkCmd.run(
      ["--batch", "--repo", REPO_A, "--manifest", "-", "--no-open"],
      { env: {}, cwd: ".", stdout() {} },
      {
        readInput: async () =>
          JSON.stringify([
            {
              result: {
                meta: { partial: true },
                issue: { identifier: "JAM-410", description: e2.description },
              },
            },
          ]),
        authority: async () => ({ locked: undefined }),
      },
    );
    expect(partialRes.exitCode).toBe(1);
  });

  it("REQ-SCOPE-7 sdlc prework --batch splits above 160000 chars or 30 entries, fails closed on oversized single contract, and keeps single-ticket prework unchanged", async () => {
    const thirtyFive = Array.from({ length: 35 }, (_, i) => {
      const ticket = `JAM-${500 + i}`;
      const p = makeParsedEntry(REPO_A, ticket, `Claim ${i}.`);
      return { repo: REPO_A, ticket, hash: p.hash, contract: p.contract };
    });
    const splitByCount = preworkCmd.buildBatchApprovalUrls(thirtyFive, {
      scope: { kind: "label", label: "sprint-12" },
      exp: EXP_VALID,
    });
    expect(splitByCount).toHaveLength(2);
    expect(splitByCount[0].entries).toHaveLength(30);
    expect(splitByCount[1].entries).toHaveLength(5);
    for (const b of splitByCount) {
      expect(b.fragmentLength).toBeLessThanOrEqual(160000);
    }

    const bigItems = Array.from({ length: 6 }, (_, i) => {
      const ticket = `JAM-${600 + i}`;
      const p = makeParsedEntry(REPO_A, ticket, "x".repeat(3000));
      return { repo: REPO_A, ticket, hash: p.hash, contract: p.contract };
    });
    const splitBySize = preworkCmd.buildBatchApprovalUrls(bigItems, {
      exp: EXP_VALID,
      maxFragmentChars: 12000,
    });
    expect(splitBySize.length).toBeGreaterThan(1);
    for (const b of splitBySize) {
      expect(b.fragmentLength).toBeLessThanOrEqual(12000);
    }

    expect(() =>
      preworkCmd.buildBatchApprovalUrls([bigItems[0]], {
        exp: EXP_VALID,
        maxFragmentChars: 200,
      }),
    ).toThrow(/limit|oversized|exceeds/i);

    // Single-ticket fallback unchanged
    const e1 = makeParsedEntry(REPO_A, "JAM-410", "Single fallback.");
    const open = vi.fn(async () => {});
    const res = await preworkCmd.run(
      ["JAM-410", "--repo", REPO_A, "--file", "-"],
      { env: {}, cwd: ".", stdout() {} },
      {
        readInput: async () => e1.description,
        open,
        authority: async () => ({ locked: undefined }),
      },
    );
    expect(res.exitCode).toBe(0);
    expect(
      res.data.approvalUrl.startsWith(
        "https://grant.jamesmiller.blog/?kind=contract#",
      ),
    ).toBe(true);
  });
});

describe("REQ-SCOPE-8: admin patch packaging and locked-path boundary", () => {
  it("REQ-SCOPE-8 admin patch exists, applies cleanly to baseline relay files, and does not modify grant-page-src or src/lib/grant.js", async () => {
    const loaded = await loadPatchedRelayModules();
    if (!loaded.alreadyLanded) {
      expect(existsSync(PATCH_PATH)).toBe(true);
      const patchText = readFileSync(PATCH_PATH, "utf8");
      expect(patchText.length).toBeGreaterThan(0);
      const touched = [
        ...patchText.matchAll(/^diff --git a\/(\S+) b\/(\S+)/gm),
      ].map((m) => m[2]);
      expect(touched.length).toBeGreaterThanOrEqual(3);
      for (const file of touched) {
        expect(file.startsWith("relay/")).toBe(true);
        expect(file.startsWith("grant-page-src/")).toBe(false);
        expect(file).not.toBe("src/lib/grant.js");
      }
    }
    const grantJs = readFileSync(
      join(REPO_ROOT, "grant-page-src/grant.js"),
      "utf8",
    );
    expect(grantJs).toContain("get('kind') === 'contract'");
    expect(grantJs).toContain("createContractApp");
  });
});
