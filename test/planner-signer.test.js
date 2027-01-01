// @ts-check
import { createHash, createPublicKey } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { makeAuthenticator } from "./fixtures/soft-authenticator.js";
import { parseContract } from "../src/lib/proof-contract.js";
import {
  approvedContract,
  contractBatchChallenge,
  encodeContractBatchGrant,
  materializeBatchEntryGrant,
  verifyPlanRecord,
} from "../src/lib/contract-grant.js";
import { evaluateContractGate } from "../src/lib/contract-gate.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const REPO = "JamesMillerBlog/agent-tools";
const TICKET = "JAM-449";
const BASE_SHA = "b".repeat(40);
const HEAD_SHA = "a".repeat(40);
const NOW = Date.parse("2027-01-01T20:00:00.000Z");
const APPROVED_AT = new Date(NOW - 30 * 60 * 1000).toISOString();
const EXP = new Date(NOW + 12 * 3600 * 1000).toISOString();

const TEST_V1_SHA = createHash("sha256").update("planner test v1\n").digest("hex");
const TEST_V2_SHA = createHash("sha256").update("planner test v2\n").digest("hex");
const TEST_V3_SHA = createHash("sha256").update("planner test v3\n").digest("hex");

const cleanups = [];
afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

function makeFakeKeychain() {
  const store = new Map();
  const calls = [];
  const execute = async (command, args, stdin) => {
    calls.push({ command, args, stdin });
    if (command !== "/usr/bin/security") {
      throw new Error(`unexpected command: ${command}`);
    }
    if (args[0] === "find-generic-password") {
      const sIdx = args.indexOf("-s");
      const aIdx = args.indexOf("-a");
      const key = `${args[sIdx + 1]}:${args[aIdx + 1]}`;
      if (!store.has(key)) throw new Error("SecKeychainSearchCopyNext: item not found");
      return args.includes("-w") ? store.get(key) : "keychain item exists";
    }
    if (args[0] === "-i") {
      const line = String(stdin ?? "").trim();
      const m = /^add-generic-password\s+-s\s+(\S+)\s+-a\s+(\S+)\s+-X\s+([0-9a-fA-F]+)$/.exec(line);
      if (!m) throw new Error("invalid security -i add-generic-password command");
      store.set(`${m[1]}:${m[2]}`, m[3]);
      return "";
    }
    throw new Error(`unsupported security args: ${args.join(" ")}`);
  };
  return { store, calls, execute };
}

function makeContractMarkdown(testSha, suffix = "v1") {
  const schema = {
    v: 1,
    requirements: [
      {
        id: "REQ-DEMO-1",
        claim: `Planner amendment verification ${suffix}.`,
        check: ["node", "-e", "process.exit(0)"],
      },
    ],
    "allowed-files": ["src/lib/planner-signer.js"],
    plannerTests: [{ path: "test/planner-signer.test.js", sha256: testSha }],
  };
  return `Contract ${TICKET} (${suffix}).\n\n## Proof contract\n\n\`\`\`json\n${JSON.stringify(schema, null, 2)}\n\`\`\`\n`;
}

function makeScopedBatchGrant(auth, entry, { plannerAmendments = true } = {}) {
  const batchBase = {
    kind: "contract-batch",
    scope: { kind: "tickets", label: entry.ticket },
    permissions: {
      approvePlans: true,
      plannerAmendments,
      mergeWhenReady: false,
    },
    entries: [entry],
    approvedAt: APPROVED_AT,
    exp: EXP,
  };
  const assertion = auth.assert({
    entries: [],
    exp: EXP,
    challenge: contractBatchChallenge(batchBase),
  });
  delete assertion.entries;
  const batch = { ...batchBase, ...assertion };
  const { line: entryLine } = materializeBatchEntryGrant(batch, entry);
  return { batch, entryLine, batchLine: encodeContractBatchGrant(batch) };
}

describe("REQ-PLNSIGN-1: ES256 key generation into macOS Keychain via stdin only (public JWK only, no overwrite)", () => {
  it("REQ-PLNSIGN-1 generates ES256 P-256 key via security -i stdin, refuses overwrite, and returns public JWK without d", async () => {
    const mod = await import("../src/lib/planner-signer.js");
    const kc = makeFakeKeychain();

    const cred = await mod.initPlannerKey(kc.execute, {
      keyId: "planner-host-1",
      platform: "darwin",
      env: {},
      exists: () => false,
    });

    expect(cred.v).toBe(1);
    expect(cred.keyId).toBe("planner-host-1");
    expect(cred.publicKeyJwk.kty).toBe("EC");
    expect(cred.publicKeyJwk.crv).toBe("P-256");
    expect(cred.publicKeyJwk.alg).toBe("ES256");
    expect(cred.publicKeyJwk.x).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(cred.publicKeyJwk.y).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect("d" in cred.publicKeyJwk).toBe(false);
    expect(() => createPublicKey({ key: cred.publicKeyJwk, format: "jwk" })).not.toThrow();

    // Private key piped ONLY via `security -i` stdin (hex), never in argv
    const addCall = kc.calls.find((c) => c.args[0] === "-i");
    expect(addCall).toBeTruthy();
    expect(JSON.stringify(addCall.args)).not.toContain("PRIVATE KEY");
    expect(addCall.stdin).toMatch(/^add-generic-password -s sdlc-planner-key -a JamesMillerBlog -X [0-9a-f]+\n$/);

    // Refuses to overwrite an existing Keychain key
    await expect(
      mod.initPlannerKey(kc.execute, {
        keyId: "planner-host-1",
        platform: "darwin",
        env: {},
        exists: () => false,
      }),
    ).rejects.toThrow(/already exists|overwrite/i);

    // readPlannerPublicCredential derives identical public credential from hex Keychain output (no d)
    const pubAgain = await mod.readPlannerPublicCredential(kc.execute, {
      keyId: "planner-host-1",
      platform: "darwin",
      env: {},
      exists: () => false,
    });
    expect(pubAgain).toEqual(cred);
    expect("d" in pubAgain.publicKeyJwk).toBe(false);
  });
});

describe("REQ-PLNSIGN-2: host-only enforcement refuses containers and non-macOS before touching Keychain", () => {
  it("REQ-PLNSIGN-2 fails closed on Linux or container indicators with zero Keychain calls", async () => {
    const mod = await import("../src/lib/planner-signer.js");
    const cli = await import("../bin/planner-sign.mjs");

    const kc = makeFakeKeychain();
    await expect(
      mod.initPlannerKey(kc.execute, { platform: "linux", env: {}, exists: () => false }),
    ).rejects.toThrow(/host|macOS|container/i);
    await expect(
      mod.readPlannerPublicCredential(kc.execute, {
        platform: "darwin",
        env: {},
        exists: (p) => p === "/.dockerenv",
      }),
    ).rejects.toThrow(/container|host/i);
    await expect(
      mod.signPlanRecordFromKeychain(kc.execute, {
        repo: REPO,
        ticket: TICKET,
        prevHash: "1".repeat(64),
        hash: "2".repeat(64),
        plannerTests: [{ path: "test/planner-signer.test.js", sha256: TEST_V2_SHA }],
        platform: "darwin",
        env: { SDLC_CONTAINER: "1" },
        exists: () => false,
      }),
    ).rejects.toThrow(/container|host/i);
    expect(kc.calls).toHaveLength(0);

    let errText = "";
    const exitCode = await cli.runCli(["pub"], {
      execute: kc.execute,
      platform: "darwin",
      env: { ORCA_CONTAINER: "1" },
      exists: () => false,
      stdout: () => {},
      stderr: (t) => { errText += t; },
    });
    expect(exitCode).not.toBe(0);
    expect(errText).toMatch(/container|host/i);
    expect(kc.calls).toHaveLength(0);
  });
});

describe("REQ-PLNSIGN-3: signed sdlc-plan-record-v1 passes approvedContract and evaluateContractGate and fails closed on forgery/drift", () => {
  it("REQ-PLNSIGN-3 signs an amendment accepted by verifyPlanRecord, approvedContract, and evaluateContractGate, and rejects wrong key, stale hash, or changed test sha", async () => {
    const mod = await import("../src/lib/planner-signer.js");
    const kc = makeFakeKeychain();
    const rogueKc = makeFakeKeychain();
    const auth = makeAuthenticator();

    const plannerCred = await mod.initPlannerKey(kc.execute, {
      keyId: "planner-host-1",
      platform: "darwin",
      env: {},
      exists: () => false,
    });
    await mod.initPlannerKey(rogueKc.execute, {
      keyId: "planner-host-1",
      platform: "darwin",
      env: {},
      exists: () => false,
    });

    const v1Desc = makeContractMarkdown(TEST_V1_SHA, "v1");
    const v2Desc = makeContractMarkdown(TEST_V2_SHA, "v2");
    const v1 = parseContract(TICKET, v1Desc);
    const v2 = parseContract(TICKET, v2Desc);

    const signed = await mod.signPlanRecordFromKeychain(kc.execute, {
      repo: REPO,
      ticket: TICKET,
      prevHash: v1.hash,
      hash: v2.hash,
      plannerTests: v2.contract.plannerTests,
      keyId: "planner-host-1",
      now: NOW,
      platform: "darwin",
      env: {},
      exists: () => false,
    });

    expect(signed.line).toMatch(/^sdlc-plan-record-v1 /);
    expect(signed.commentBody).toContain(signed.line);
    expect(signed.commentBody).not.toContain("PRIVATE KEY");

    // 1. verifyPlanRecord passes
    const vRes = verifyPlanRecord(
      signed.line,
      plannerCred,
      { repo: REPO, ticket: TICKET, prevHash: v1.hash, hash: v2.hash },
      NOW,
    );
    expect(vRes.valid).toBe(true);

    // 2. approvedContract + evaluateContractGate accept amendment without a new passkey tap
    const { entryLine } = makeScopedBatchGrant(auth, {
      repo: REPO,
      ticket: TICKET,
      hash: v1.hash,
      plannerTests: v1.contract.plannerTests,
    });
    const comments = [
      { body: `Contract ${TICKET}: ${v1.hash}\n\n${entryLine}` },
      { body: signed.commentBody },
    ];
    const approval = approvedContract(
      comments,
      auth.credential,
      { repo: REPO, ticket: TICKET, hash: v2.hash, plannerTests: v2.contract.plannerTests },
      NOW,
      { plannerCredential: plannerCred },
    );
    expect(approval).not.toBeNull();
    expect(approval.amended).toBe(true);
    expect(approval.hash).toBe(v2.hash);

    const proofRecord = {
      repo: REPO,
      head: HEAD_SHA,
      requirement: { id: "REQ-DEMO-1", text: v2.contract.requirements[0].claim },
      command: { argv: v2.contract.requirements[0].check, cwd: "." },
      contract: { ticket: TICKET, hash: v2.hash, approvedAt: approval.approvedAt },
      result: { status: "PASS", exitCode: 0 },
    };
    const gateRes = await evaluateContractGate(
      {
        repo: REPO,
        ticket: TICKET,
        prNumber: 210,
        baseSha: BASE_SHA,
        headSha: HEAD_SHA,
        files: [
          { filename: "src/lib/planner-signer.js", status: "modified" },
          { filename: "test/planner-signer.test.js", status: "added" },
        ],
        now: NOW,
      },
      {
        readLinear: async () => v2Desc,
        authority: async () => ({
          base: BASE_SHA,
          credential: auth.credential,
          plannerCredential: plannerCred,
          locked: undefined,
          comments,
        }),
        loadProofs: vi.fn(async () => [proofRecord]),
        verifyRecord: vi.fn(async () => ({ ok: true, message: "ok" })),
        verifyPlannerTestsUnchanged: vi.fn(async () => ({
          ok: true,
          verifiedPlannerTests: ["test/planner-signer.test.js"],
        })),
      },
    );
    expect(gateRes.ok).toBe(true);

    // 3. Fail closed: wrong signer key
    const rogueSigned = await mod.signPlanRecordFromKeychain(rogueKc.execute, {
      repo: REPO,
      ticket: TICKET,
      prevHash: v1.hash,
      hash: v2.hash,
      plannerTests: v2.contract.plannerTests,
      keyId: "planner-host-1",
      now: NOW,
      platform: "darwin",
      env: {},
      exists: () => false,
    });
    expect(
      approvedContract(
        [{ body: entryLine }, { body: rogueSigned.commentBody }],
        auth.credential,
        { repo: REPO, ticket: TICKET, hash: v2.hash, plannerTests: v2.contract.plannerTests },
        NOW,
        { plannerCredential: plannerCred },
      ),
    ).toBeNull();

    // 4. Fail closed: stale contract hash or changed test sha
    expect(
      approvedContract(
        comments,
        auth.credential,
        { repo: REPO, ticket: TICKET, hash: "9".repeat(64), plannerTests: v2.contract.plannerTests },
        NOW,
        { plannerCredential: plannerCred },
      ),
    ).toBeNull();
    expect(
      approvedContract(
        comments,
        auth.credential,
        {
          repo: REPO,
          ticket: TICKET,
          hash: v2.hash,
          plannerTests: [{ path: "test/planner-signer.test.js", sha256: TEST_V3_SHA }],
        },
        NOW,
        { plannerCredential: plannerCred },
      ),
    ).toBeNull();

    // 5. Fail closed: prevHash === hash or TTL > 24h refused at signing time
    await expect(
      mod.signPlanRecordFromKeychain(kc.execute, {
        repo: REPO,
        ticket: TICKET,
        prevHash: v1.hash,
        hash: v1.hash,
        plannerTests: v1.contract.plannerTests,
        now: NOW,
        platform: "darwin",
        env: {},
        exists: () => false,
      }),
    ).rejects.toThrow(/prevHash|differ/i);
    await expect(
      mod.signPlanRecordFromKeychain(kc.execute, {
        repo: REPO,
        ticket: TICKET,
        prevHash: v1.hash,
        hash: v2.hash,
        plannerTests: v2.contract.plannerTests,
        ttlSeconds: 25 * 3600,
        now: NOW,
        platform: "darwin",
        env: {},
        exists: () => false,
      }),
    ).rejects.toThrow(/ttl|24/i);
  });
});

describe("REQ-PLNSIGN-4: host CLI init/pub/sign/--post posts to ledger issue 115 without leaking secrets", () => {
  it("REQ-PLNSIGN-4 runs init, pub, dry-run sign, and --post to ledger issue 115 while never echoing tokens or private keys", async () => {
    const cli = await import("../bin/planner-sign.mjs");
    const kc = makeFakeKeychain();
    const tmpDir = mkdtempSync(join(tmpdir(), "plnsign-cli-"));
    cleanups.push(tmpDir);

    const v1 = parseContract(TICKET, makeContractMarkdown(TEST_V1_SHA, "v1"));
    const v2Md = makeContractMarkdown(TEST_V2_SHA, "v2");
    const v2 = parseContract(TICKET, v2Md);
    const contractFile = join(tmpDir, "contract.md");
    writeFileSync(contractFile, v2Md, "utf8");

    // 1. init prints ONLY public JWK JSON
    let initOut = "";
    const initCode = await cli.runCli(["init", "--key-id", "planner-host-1"], {
      execute: kc.execute,
      platform: "darwin",
      env: {},
      exists: () => false,
      stdout: (t) => { initOut += t; },
      stderr: () => {},
    });
    expect(initCode).toBe(0);
    expect(initOut).not.toContain("PRIVATE KEY");
    const initCred = JSON.parse(initOut);
    expect(initCred.v).toBe(1);
    expect(initCred.keyId).toBe("planner-host-1");
    expect("d" in initCred.publicKeyJwk).toBe(false);

    // 2. pub matches init output
    let pubOut = "";
    const pubCode = await cli.runCli(["pub", "--key-id", "planner-host-1"], {
      execute: kc.execute,
      platform: "darwin",
      env: {},
      exists: () => false,
      stdout: (t) => { pubOut += t; },
      stderr: () => {},
    });
    expect(pubCode).toBe(0);
    expect(JSON.parse(pubOut)).toEqual(initCred);

    // 3. Dry-run sign prints signed line without calling fetch
    let fetchCalls = 0;
    let signOut = "";
    const signCode = await cli.runCli(
      [
        "sign",
        "--repo", REPO,
        "--ticket", TICKET,
        "--prev-hash", v1.hash,
        "--contract-file", contractFile,
      ],
      {
        execute: kc.execute,
        platform: "darwin",
        env: {},
        exists: () => false,
        now: () => NOW,
        fetcher: async () => { fetchCalls += 1; throw new Error("should not fetch"); },
        stdout: (t) => { signOut += t; },
        stderr: () => {},
      },
    );
    expect(signCode).toBe(0);
    expect(fetchCalls).toBe(0);
    const signResult = JSON.parse(signOut);
    expect(signResult.hash).toBe(v2.hash);
    expect(signResult.line).toMatch(/^sdlc-plan-record-v1 /);

    // 4. --post requires SDLC_GH_TOKEN
    let missingErr = "";
    const missingCode = await cli.runCli(
      [
        "sign",
        "--repo", REPO,
        "--ticket", TICKET,
        "--prev-hash", v1.hash,
        "--contract-file", contractFile,
        "--post",
      ],
      {
        execute: kc.execute,
        platform: "darwin",
        env: {},
        exists: () => false,
        now: () => NOW,
        stdout: () => {},
        stderr: (t) => { missingErr += t; },
      },
    );
    expect(missingCode).not.toBe(0);
    expect(missingErr).toMatch(/SDLC_GH_TOKEN/i);

    // 5. --post with SDLC_GH_TOKEN posts comment to ledger issue 115 and never leaks token
    const fakeToken = "synthetic-gh-token-never-echo-44901";
    const posted = [];
    let postOut = "";
    const postCode = await cli.runCli(
      [
        "sign",
        "--repo", REPO,
        "--ticket", TICKET,
        "--prev-hash", v1.hash,
        "--contract-file", contractFile,
        "--post",
      ],
      {
        execute: kc.execute,
        platform: "darwin",
        env: { SDLC_GH_TOKEN: fakeToken },
        exists: () => false,
        now: () => NOW,
        fetcher: async (url, init) => {
          posted.push({ url, init });
          return new Response(
            JSON.stringify({ id: 987654, html_url: "https://github.com/JamesMillerBlog/agent-tools/issues/115#issuecomment-987654" }),
            { status: 201, headers: { "Content-Type": "application/json" } },
          );
        },
        stdout: (t) => { postOut += t; },
        stderr: () => {},
      },
    );
    expect(postCode).toBe(0);
    expect(posted).toHaveLength(1);
    expect(posted[0].url).toBe(`https://api.github.com/repos/${REPO}/issues/115/comments`);
    expect(posted[0].init.headers.Authorization).toBe(`Bearer ${fakeToken}`);
    expect(postOut).not.toContain(fakeToken);
    expect(postOut).not.toContain("PRIVATE KEY");
    const postResult = JSON.parse(postOut);
    expect(postResult.line).toMatch(/^sdlc-plan-record-v1 /);
    expect(JSON.parse(posted[0].init.body).body).toContain(postResult.line);
    expect(
      verifyPlanRecord(
        postResult.line,
        initCred,
        { repo: REPO, ticket: TICKET, prevHash: v1.hash, hash: v2.hash },
        NOW,
      ).valid,
    ).toBe(true);
    expect(postResult.commentId).toBe(987654);

    // 6. --post HTTP 401 failure never echoes SDLC_GH_TOKEN
    let err401 = "";
    const code401 = await cli.runCli(
      [
        "sign",
        "--repo", REPO,
        "--ticket", TICKET,
        "--prev-hash", v1.hash,
        "--contract-file", contractFile,
        "--post",
      ],
      {
        execute: kc.execute,
        platform: "darwin",
        env: { SDLC_GH_TOKEN: fakeToken },
        exists: () => false,
        now: () => NOW,
        fetcher: async () => new Response('{"message":"Bad credentials"}', { status: 401 }),
        stdout: () => {},
        stderr: (t) => { err401 += t; },
      },
    );
    expect(code401).not.toBe(0);
    expect(err401).not.toContain(fakeToken);
  });
});

describe("REQ-PLNSIGN-5: docs/planner-amendments.md documents key provisioning, restricted-files anchor, and signing flow", () => {
  it("REQ-PLNSIGN-5 documents planner provisioning, plan-record signing, rules/planner-credential.json anchor, and fail-closed checks", () => {
    const docPath = join(REPO_ROOT, "docs/planner-amendments.md");
    expect(existsSync(docPath)).toBe(true);
    const doc = readFileSync(docPath, "utf8");
    expect(doc).toContain("rules/planner-credential.json");
    expect(doc).toContain("sdlc-plan-record-v1");
    expect(doc).toContain("planner-sign.mjs");
    expect(doc).toContain("Keychain");
    expect(doc).toContain("115");
  });
});
