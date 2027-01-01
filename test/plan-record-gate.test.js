// @ts-check
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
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
import { afterAll, describe, expect, it, vi } from "vitest";
import { makeAuthenticator } from "./fixtures/soft-authenticator.js";
import { parseContract } from "../src/lib/proof-contract.js";
import { planRecordPayload } from "../src/lib/contract-format.js";
import {
  approvedContract,
  contractBatchChallenge,
  encodeContractBatchGrant,
  encodePlanRecord,
  materializeBatchEntryGrant,
} from "../src/lib/contract-grant.js";
import { loadApprovedContract } from "../src/lib/contract-binding.js";
import { evaluateContractGate } from "../src/lib/contract-gate.js";
import { requireApprovedContract } from "../src/lib/contract-authority.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const PATCH_PATH = join(
  REPO_ROOT,
  "patches/plan-record-gate/protected-paths.patch",
);

const REPO = "JamesMillerBlog/agent-tools";
const OTHER_REPO = "JamesMillerBlog/blog";
const TICKET = "JAM-430";
const BASE_SHA = "b".repeat(40);
const HEAD_SHA = "a".repeat(40);
const NOW = Date.parse("2026-12-24T12:00:00.000Z");
const APPROVED_AT = new Date(NOW - 30 * 60 * 1000).toISOString();
const ISSUED_AT = new Date(NOW - 5 * 60 * 1000).toISOString();
const EXP = new Date(NOW + 12 * 3600 * 1000).toISOString();
const EXPIRED = new Date(NOW - 1000).toISOString();

const TEST_V1_BYTES = Buffer.from('import { it, expect } from "vitest";\nit("REQ-PLANREC-1 v1", () => expect(1).toBe(1));\n', "utf8");
const TEST_V2_BYTES = Buffer.from('import { it, expect } from "vitest";\nit("REQ-PLANREC-1 v2", () => expect(2).toBe(2));\n', "utf8");
const TEST_V1_SHA = createHash("sha256").update(TEST_V1_BYTES).digest("hex");
const TEST_V2_SHA = createHash("sha256").update(TEST_V2_BYTES).digest("hex");

const cleanups = [];
afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

function makePlannerKey(keyId = "planner-host-1") {
  const { privateKey, publicKey } = generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });
  const jwk = publicKey.export({ format: "jwk" });
  return {
    privateKey,
    credential: {
      v: 1,
      keyId,
      publicKeyJwk: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, alg: "ES256" },
    },
  };
}

function makeContractDesc(testSha, claimSuffix = "v1") {
  const schema = {
    v: 1,
    requirements: [
      {
        id: "REQ-PLANREC-1",
        claim: `Plan record gate wiring ${claimSuffix}.`,
        check: ["node", "-e", "process.exit(0)"],
      },
    ],
    "allowed-files": ["src/lib/contract-grant.js"],
    plannerTests: [{ path: "test/plan-record-gate.test.js", sha256: testSha }],
  };
  return `Ticket ${TICKET}.\n\n## Proof contract\n\`\`\`json\n${JSON.stringify(schema, null, 2)}\n\`\`\`\n`;
}

function makeScopedBatchGrant(auth, entry, { plannerAmendments = true, exp = EXP, approvedAt = APPROVED_AT } = {}) {
  const batchBase = {
    kind: "contract-batch",
    scope: { kind: "tickets", label: entry.ticket },
    permissions: {
      approvePlans: true,
      plannerAmendments,
      mergeWhenReady: false,
    },
    entries: [entry],
    approvedAt,
    exp,
  };
  const assertion = auth.assert({
    entries: [],
    exp,
    challenge: contractBatchChallenge(batchBase),
  });
  delete assertion.entries;
  const batch = { ...batchBase, ...assertion };
  const batchLine = encodeContractBatchGrant(batch);
  const { line: entryLine } = materializeBatchEntryGrant(batch, entry);
  return { batch, batchLine, entryLine };
}

function makeSignedPlanRecord(planner, { repo = REPO, ticket = TICKET, prevHash, hash, plannerTests, issuedAt = ISSUED_AT, exp = EXP } = {}) {
  const base = {
    kind: "plan-record",
    repo,
    ticket,
    prevHash,
    hash,
    plannerTests,
    issuedAt,
    exp,
    keyId: planner.credential.keyId,
  };
  const sig = sign("sha256", Buffer.from(planRecordPayload(base), "utf8"), planner.privateKey).toString("base64url");
  return encodePlanRecord({ ...base, signature: sig });
}

describe("plan-record gate wiring (REQ-PLANREC)", () => {
  it("REQ-PLANREC-1: approvedContract accepts amended hash when scoped grant has plannerAmendments=true and valid planner-signed plan record exists", () => {
    const auth = makeAuthenticator();
    const planner = makePlannerKey();
    const v1 = parseContract(TICKET, makeContractDesc(TEST_V1_SHA, "v1"));
    const v2 = parseContract(TICKET, makeContractDesc(TEST_V2_SHA, "v2"));

    const { entryLine } = makeScopedBatchGrant(auth, {
      repo: REPO,
      ticket: TICKET,
      hash: v1.hash,
      plannerTests: v1.contract.plannerTests,
    });
    const planLine = makeSignedPlanRecord(planner, {
      prevHash: v1.hash,
      hash: v2.hash,
      plannerTests: v2.contract.plannerTests,
    });

    const comments = [
      { body: `Contract ${TICKET}: ${v1.hash}\n\n${entryLine}` },
      { body: `Plan amendment ${TICKET}: ${v2.hash}\n\n${planLine}` },
    ];

    const approval = approvedContract(
      comments,
      auth.credential,
      { repo: REPO, ticket: TICKET, hash: v2.hash, plannerTests: v2.contract.plannerTests },
      NOW,
      { plannerCredential: planner.credential },
    );
    expect(approval).not.toBeNull();
    expect(approval.hash).toBe(v2.hash);
    expect(approval.amended).toBe(true);
    expect(approval.amendedFrom).toBe(v1.hash);
  });

  it("REQ-PLANREC-2: fails closed when plannerAmendments=false, plan record missing, wrong bindings, expired scope/record, or wrong/builder signer key", () => {
    const auth = makeAuthenticator();
    const planner = makePlannerKey("planner-host-1");
    const rogue = makePlannerKey("planner-host-1"); // same keyId, different private key (builder forgery)
    const v1 = parseContract(TICKET, makeContractDesc(TEST_V1_SHA, "v1"));
    const v2 = parseContract(TICKET, makeContractDesc(TEST_V2_SHA, "v2"));

    const entry = {
      repo: REPO,
      ticket: TICKET,
      hash: v1.hash,
      plannerTests: v1.contract.plannerTests,
    };
    const expected = {
      repo: REPO,
      ticket: TICKET,
      hash: v2.hash,
      plannerTests: v2.contract.plannerTests,
    };

    const validPlan = makeSignedPlanRecord(planner, {
      prevHash: v1.hash,
      hash: v2.hash,
      plannerTests: v2.contract.plannerTests,
    });

    // 1) plannerAmendments: false -> null
    const noAmend = makeScopedBatchGrant(auth, entry, { plannerAmendments: false });
    expect(
      approvedContract([{ body: noAmend.entryLine }, { body: validPlan }], auth.credential, expected, NOW, { plannerCredential: planner.credential }),
    ).toBeNull();

    // 2) No plan record -> null
    const yesAmend = makeScopedBatchGrant(auth, entry, { plannerAmendments: true });
    expect(
      approvedContract([{ body: yesAmend.entryLine }], auth.credential, expected, NOW, { plannerCredential: planner.credential }),
    ).toBeNull();

    // 3) Missing plannerCredential trust anchor -> null
    expect(
      approvedContract([{ body: yesAmend.entryLine }, { body: validPlan }], auth.credential, expected, NOW),
    ).toBeNull();

    // 4) Builder/rogue key signed plan record -> null
    const roguePlan = makeSignedPlanRecord(rogue, {
      prevHash: v1.hash,
      hash: v2.hash,
      plannerTests: v2.contract.plannerTests,
    });
    expect(
      approvedContract([{ body: yesAmend.entryLine }, { body: roguePlan }], auth.credential, expected, NOW, { plannerCredential: planner.credential }),
    ).toBeNull();

    // 5) Wrong prevHash -> null
    const badPrev = makeSignedPlanRecord(planner, {
      prevHash: "0".repeat(64),
      hash: v2.hash,
      plannerTests: v2.contract.plannerTests,
    });
    expect(
      approvedContract([{ body: yesAmend.entryLine }, { body: badPrev }], auth.credential, expected, NOW, { plannerCredential: planner.credential }),
    ).toBeNull();

    // 6) Mismatched plannerTests in plan record vs contract -> null
    const badTests = makeSignedPlanRecord(planner, {
      prevHash: v1.hash,
      hash: v2.hash,
      plannerTests: v1.contract.plannerTests,
    });
    expect(
      approvedContract([{ body: yesAmend.entryLine }, { body: badTests }], auth.credential, expected, NOW, { plannerCredential: planner.credential }),
    ).toBeNull();

    // 7) Expired scope grant -> null
    const expiredScope = makeScopedBatchGrant(auth, entry, {
      plannerAmendments: true,
      approvedAt: new Date(NOW - 20 * 3600 * 1000).toISOString(),
      exp: EXPIRED,
    });
    expect(
      approvedContract([{ body: expiredScope.entryLine }, { body: validPlan }], auth.credential, expected, NOW, { plannerCredential: planner.credential }),
    ).toBeNull();

    // 8) Wrong repo -> null
    const otherRepoPlan = makeSignedPlanRecord(planner, {
      repo: OTHER_REPO,
      prevHash: v1.hash,
      hash: v2.hash,
      plannerTests: v2.contract.plannerTests,
    });
    expect(
      approvedContract([{ body: yesAmend.entryLine }, { body: otherRepoPlan }], auth.credential, expected, NOW, { plannerCredential: planner.credential }),
    ).toBeNull();
  });

  it("REQ-PLANREC-3: loadApprovedContract, evaluateContractGate, and requireApprovedContract accept valid amended contract without new passkey tap", async () => {
    const auth = makeAuthenticator();
    const planner = makePlannerKey();
    const descV1 = makeContractDesc(TEST_V1_SHA, "v1");
    const descV2 = makeContractDesc(TEST_V2_SHA, "v2");
    const v1 = parseContract(TICKET, descV1);
    const v2 = parseContract(TICKET, descV2);

    const { entryLine } = makeScopedBatchGrant(auth, {
      repo: REPO,
      ticket: TICKET,
      hash: v1.hash,
      plannerTests: v1.contract.plannerTests,
    });
    const planLine = makeSignedPlanRecord(planner, {
      prevHash: v1.hash,
      hash: v2.hash,
      plannerTests: v2.contract.plannerTests,
    });

    const authorityObj = {
      base: BASE_SHA,
      credential: auth.credential,
      plannerCredential: planner.credential,
      locked: undefined,
      comments: [{ body: entryLine }, { body: planLine }],
    };

    // 1) loadApprovedContract
    const loaded = await loadApprovedContract(
      { repo: REPO, ticket: TICKET, trustedSha: BASE_SHA, now: NOW },
      {
        readLinear: async () => descV2,
        authority: async () => authorityObj,
      },
    );
    expect(loaded.ok).toBe(true);
    expect(loaded.hash).toBe(v2.hash);
    expect(loaded.amended).toBe(true);

    // 2) requireApprovedContract
    const reqLoaded = await requireApprovedContract(
      { repo: REPO, ticket: TICKET, env: {} },
      {
        readLinear: async () => descV2,
        authority: async () => authorityObj,
        now: () => NOW,
      },
    );
    expect(reqLoaded.hash).toBe(v2.hash);

    // 3) evaluateContractGate with amended contract + verified planner test
    const proofRecord = {
      repo: REPO,
      head: HEAD_SHA,
      requirement: { id: "REQ-PLANREC-1", text: v2.contract.requirements[0].claim },
      command: { argv: v2.contract.requirements[0].check, cwd: "." },
      contract: { ticket: TICKET, hash: v2.hash, approvedAt: loaded.approvedAt },
      result: { status: "PASS", exitCode: 0 },
    };
    const gateRes = await evaluateContractGate(
      {
        repo: REPO,
        ticket: TICKET,
        prNumber: 200,
        baseSha: BASE_SHA,
        headSha: HEAD_SHA,
        files: [
          { filename: "src/lib/contract-grant.js", status: "modified" },
          { filename: "test/plan-record-gate.test.js", status: "added" },
        ],
        now: NOW,
      },
      {
        readLinear: async () => descV2,
        authority: async () => authorityObj,
        loadProofs: vi.fn(async () => [proofRecord]),
        verifyRecord: vi.fn(async () => ({ ok: true, message: "ok" })),
        verifyPlannerTestsUnchanged: vi.fn(async () => ({
          ok: true,
          verifiedPlannerTests: ["test/plan-record-gate.test.js"],
        })),
      },
    );
    expect(gateRes.ok).toBe(true);
    expect(gateRes.exitCode).toBe(0);
  });

  it("REQ-PLANREC-4: admin patch protects rules/planner-credential.json in .sdlc/protected-paths (dual-mode) and fails closed when missing", () => {
    expect(existsSync(PATCH_PATH)).toBe(true);
    const dir = mkdtempSync(join(tmpdir(), "planrec-patch-"));
    cleanups.push(dir);
    cpSync(join(REPO_ROOT, ".sdlc"), join(dir, ".sdlc"), { recursive: true });
    execFileSync("git", ["init", "-q"], { cwd: dir });

    const canApply =
      spawnSync("git", ["apply", "--check", PATCH_PATH], { cwd: dir }).status === 0;
    if (canApply) {
      execFileSync("git", ["apply", PATCH_PATH], { cwd: dir });
    } else {
      const canReverse =
        spawnSync("git", ["apply", "--reverse", "--check", PATCH_PATH], { cwd: dir })
          .status === 0;
      const liveLines = readFileSync(join(dir, ".sdlc/protected-paths"), "utf8")
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith("#"));
      const alreadyLanded =
        liveLines.includes("rules/planner-credential.json") &&
        readFileSync(PATCH_PATH, "utf8").includes("+rules/planner-credential.json");
      expect(canReverse || alreadyLanded).toBe(true);
    }
    const protectedText = readFileSync(join(dir, ".sdlc/protected-paths"), "utf8");
    expect(protectedText).toContain("rules/planner-credential.json");
  });
});
