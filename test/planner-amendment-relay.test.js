// @ts-check
import { createHash, generateKeyPairSync } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { makeAuthenticator } from "./fixtures/soft-authenticator.js";
import { parseContract } from "../src/lib/proof-contract.js";
import {
  contractBatchChallenge,
  materializeBatchEntryGrant,
  verifyPlanRecord,
} from "../src/lib/contract-grant.js";
import { evaluateContractGate } from "../src/lib/contract-gate.js";
import { contractGrantStore } from "../relay/contract-store.js";
import { serveRequest } from "../relay/private-page.mjs";
import { resetRateLimits } from "../relay/worker.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const REPO = "JamesMillerBlog/agent-tools";
const TICKET = "JAM-466";
const BASE_SHA = "b".repeat(40);
const HEAD_SHA = "a".repeat(40);
const NOW = Date.parse("2027-01-02T10:00:00.000Z");
const APPROVED_AT = new Date(NOW - 30 * 60 * 1000).toISOString();
const EXP = new Date(NOW + 12 * 3600 * 1000).toISOString();
const TEST_V1_SHA = createHash("sha256").update("planner relay test v1\n").digest("hex");
const TEST_V2_SHA = createHash("sha256").update("planner relay test v2\n").digest("hex");
const FAKE_TOKEN_UUID = "11111111-2222-3333-4444-555555555555";

const cleanups = [];
afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

function makeFakeKeychain() {
  const store = new Map();
  const calls = [];
  const execute = async (command, args, stdin) => {
    calls.push({ command, args, stdin });
    if (command !== "/usr/bin/security") throw new Error(`unexpected command: ${command}`);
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
        claim: `Relay planner amendment check ${suffix}.`,
        check: ["node", "-e", "process.exit(0)"],
      },
    ],
    "allowed-files": ["src/lib/planner-signer.js"],
    plannerTests: [{ path: "test/planner-amendment-relay.test.js", sha256: testSha }],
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
  return { batch, entryLine };
}

function makeRsaPem() {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return privateKey.export({ type: "pkcs8", format: "pem" }).toString();
}

describe("REQ-PLNR-1: relay/contract-store.js resolves rules/planner-credential.json from trusted default branch", () => {
  it("REQ-PLNR-1 keeps default resolve unchanged, fetches & validates rules/planner-credential.json when requested, and fails closed if missing or containing private d", async () => {
    const signerMod = await import("../src/lib/planner-signer.js");
    const kc = makeFakeKeychain();
    const plannerCred = await signerMod.initPlannerKey(kc.execute, {
      keyId: "planner-host-1",
      platform: "darwin",
      env: {},
      exists: () => false,
    });

    const makeApi = (plannerCredPayload, { missingCred = false } = {}) => {
      const seenPaths = [];
      const api = async (_repo, path) => {
        seenPaths.push(path);
        if (path === `/repos/${REPO}`) return { full_name: REPO, default_branch: "main" };
        if (path === `/repos/${REPO}/commits/main`) return { sha: BASE_SHA };
        if (path === `/repos/${REPO}/contents/rules/contract-grants.json?ref=${BASE_SHA}`) {
          return {
            type: "file",
            encoding: "base64",
            content: Buffer.from(JSON.stringify({ v: 1, ledgerIssue: 115 })).toString("base64"),
          };
        }
        if (path === `/repos/${REPO}/contents/rules/planner-credential.json?ref=${BASE_SHA}`) {
          if (missingCred) throw Object.assign(new Error("not_found"), { code: "github_unavailable" });
          return {
            type: "file",
            encoding: "base64",
            content: Buffer.from(JSON.stringify(plannerCredPayload)).toString("base64"),
          };
        }
        if (path === `/repos/${REPO}/issues/115`) return { number: 115 };
        if (path.startsWith(`/repos/${REPO}/issues/115/comments`)) return [];
        throw new Error(`unexpected path: ${path}`);
      };
      return { api, seenPaths };
    };

    // 1. Default resolve(repo) does NOT fetch planner-credential.json (zero extra calls for passkey routes)
    const def = makeApi(plannerCred);
    const baseLedger = await contractGrantStore(def.api).resolve(REPO);
    expect(baseLedger).toEqual({ issue: 115, comments: [] });
    expect(def.seenPaths.some((p) => p.includes("planner-credential.json"))).toBe(false);

    // 2. resolve(repo, { includePlannerCredential: true }) fetches from same trusted commit SHA
    const withCred = makeApi(plannerCred);
    const fullLedger = await contractGrantStore(withCred.api).resolve(REPO, {
      includePlannerCredential: true,
    });
    expect(fullLedger.issue).toBe(115);
    expect(fullLedger.plannerCredential).toEqual(plannerCred);
    expect(withCred.seenPaths).toContain(
      `/repos/${REPO}/contents/rules/planner-credential.json?ref=${BASE_SHA}`,
    );

    // 3. Fails closed when planner-credential.json is missing, malformed, or leaks private field d
    await expect(
      contractGrantStore(makeApi(null, { missingCred: true }).api).resolve(REPO, {
        includePlannerCredential: true,
      }),
    ).rejects.toThrow(/planner_credential|unavailable/i);

    const leakedCred = structuredClone(plannerCred);
    leakedCred.publicKeyJwk.d = "x".repeat(43);
    await expect(
      contractGrantStore(makeApi(leakedCred).api).resolve(REPO, {
        includePlannerCredential: true,
      }),
    ).rejects.toThrow(/planner_credential|unavailable/i);
  });
});

describe("REQ-PLNR-2: relayPlanRecord verifies ES256 signature and active plannerAmendments scope grant before posting", () => {
  it("REQ-PLNR-2 posts valid amendment once, skips duplicates idempotently, and refuses rogue keys, expired records, or missing/disabled plannerAmendments scope", async () => {
    const signerMod = await import("../src/lib/planner-signer.js");
    const relayGrants = await import("../relay/contract-grants.js");
    const relayPlanRecord = /** @type {any} */ (relayGrants).relayPlanRecord;
    expect(typeof relayPlanRecord).toBe("function");

    const kc = makeFakeKeychain();
    const rogueKc = makeFakeKeychain();
    const auth = makeAuthenticator();
    const plannerCred = await signerMod.initPlannerKey(kc.execute, {
      keyId: "planner-host-1",
      platform: "darwin",
      env: {},
      exists: () => false,
    });
    await signerMod.initPlannerKey(rogueKc.execute, {
      keyId: "planner-host-1",
      platform: "darwin",
      env: {},
      exists: () => false,
    });

    const v1 = parseContract(TICKET, makeContractMarkdown(TEST_V1_SHA, "v1"));
    const v2 = parseContract(TICKET, makeContractMarkdown(TEST_V2_SHA, "v2"));
    const signed = await signerMod.signPlanRecordFromKeychain(kc.execute, {
      repo: REPO,
      ticket: TICKET,
      prevHash: v1.hash,
      hash: v2.hash,
      plannerTests: v2.contract.plannerTests,
      now: NOW,
      platform: "darwin",
      env: {},
      exists: () => false,
    });
    const rogueSigned = await signerMod.signPlanRecordFromKeychain(rogueKc.execute, {
      repo: REPO,
      ticket: TICKET,
      prevHash: v1.hash,
      hash: v2.hash,
      plannerTests: v2.contract.plannerTests,
      now: NOW,
      platform: "darwin",
      env: {},
      exists: () => false,
    });

    const { entryLine } = makeScopedBatchGrant(auth, {
      repo: REPO,
      ticket: TICKET,
      hash: v1.hash,
      plannerTests: v1.contract.plannerTests,
    });
    const { entryLine: noAmendLine } = makeScopedBatchGrant(
      auth,
      { repo: REPO, ticket: TICKET, hash: v1.hash, plannerTests: v1.contract.plannerTests },
      { plannerAmendments: false },
    );

    // 1. Valid record + active plannerAmendments: true grant -> posts once
    const comments = [{ id: 1001, body: `Contract ${TICKET}: ${v1.hash}\n\n${entryLine}` }];
    const postedBodies = [];
    const store = {
      resolve: vi.fn(async (_repo, opts) => {
        expect(opts?.includePlannerCredential).toBe(true);
        return { issue: 115, comments: [...comments], plannerCredential: plannerCred };
      }),
      post: vi.fn(async (repo, issue, body) => {
        postedBodies.push({ repo, issue, body });
        const id = 2000 + postedBodies.length;
        comments.push({ id, body });
        return { id, body };
      }),
    };

    const res1 = await relayPlanRecord(signed.line, auth.credential, store, NOW);
    expect(res1).toMatchObject({
      status: "posted",
      posted: true,
      repo: REPO,
      ticket: TICKET,
      prevHash: v1.hash,
      hash: v2.hash,
      ledgerIssue: 115,
      commentId: 2001,
    });
    expect(postedBodies).toHaveLength(1);
    expect(postedBodies[0].issue).toBe(115);
    expect(postedBodies[0].body).toContain(signed.line);

    // 2. Duplicate submission -> skipped idempotently, zero additional posts
    const res2 = await relayPlanRecord(signed.line, auth.credential, store, NOW);
    expect(res2).toMatchObject({
      status: "skipped",
      posted: true,
      ledgerIssue: 115,
      commentId: 2001,
    });
    expect(postedBodies).toHaveLength(1);

    // 3. Refuses rogue key, expired record, malformed line, missing grant, and plannerAmendments: false
    const makeIsolatedStore = (ledgerComments, cred = plannerCred) => {
      const post = vi.fn(async () => ({ id: 9999 }));
      return {
        post,
        resolve: async () => ({ issue: 115, comments: ledgerComments, plannerCredential: cred }),
      };
    };

    const rogueStore = makeIsolatedStore([{ id: 1001, body: entryLine }]);
    expect((await relayPlanRecord(rogueSigned.line, auth.credential, rogueStore, NOW)).status).toBe("refused");
    expect(rogueStore.post).not.toHaveBeenCalled();

    const expiredStore = makeIsolatedStore([{ id: 1001, body: entryLine }]);
    expect(
      (await relayPlanRecord(signed.line, auth.credential, expiredStore, NOW + 25 * 3600 * 1000)).status,
    ).toBe("refused");
    expect(expiredStore.post).not.toHaveBeenCalled();

    const noGrantStore = makeIsolatedStore([]);
    expect((await relayPlanRecord(signed.line, auth.credential, noGrantStore, NOW)).status).toBe("refused");
    expect(noGrantStore.post).not.toHaveBeenCalled();

    const noAmendStore = makeIsolatedStore([{ id: 1002, body: noAmendLine }]);
    expect((await relayPlanRecord(signed.line, auth.credential, noAmendStore, NOW)).status).toBe("refused");
    expect(noAmendStore.post).not.toHaveBeenCalled();

    const badLineStore = makeIsolatedStore([{ id: 1001, body: entryLine }]);
    expect((await relayPlanRecord("sdlc-plan-record-v1 not-base64", auth.credential, badLineStore, NOW)).status).toBe("refused");
    expect(badLineStore.post).not.toHaveBeenCalled();

    // Static check: relay/contract-grants.js imports shared verifiers from src/lib/contract-grant.js
    const cgSrc = readFileSync(join(REPO_ROOT, "relay/contract-grants.js"), "utf8");
    expect(cgSrc).toContain("verifyPlanRecord");
    expect(cgSrc).toContain("verifyScopedAmendment");
  });
});

describe("REQ-PLNR-3: POST /api/plan-record relay route and Cloudflare Access service-token config", () => {
  it("REQ-PLNR-3 enforces origin/method/content-type/size/rate-limit on /api/plan-record and renders plan_record_application Access config", async () => {
    resetRateLimits();
    const workerMod = await import("../relay/worker.js");
    const accessMod = await import("../relay/access-config.mjs");
    const handlePlanRecordRequest = /** @type {any} */ (workerMod).handlePlanRecordRequest;
    expect(typeof handlePlanRecordRequest).toBe("function");

    const auth = makeAuthenticator();
    const env = {
      ALLOWED_ORIGIN: "https://grant.jamesmiller.blog",
      CREDENTIAL_JSON: JSON.stringify(auth.credential),
      APP_ID: "6317207",
      INSTALLATIONS_JSON: JSON.stringify({ [REPO]: 195383939 }),
      RELAY_APP_PRIVATE_KEY: makeRsaPem(),
    };

    const callRoute = (url, init, deps = {}) =>
      serveRequest(new Request(url, init), env, {
        grant: workerMod.handleRequest,
        planRecord: (req, e) => handlePlanRecordRequest(req, e, deps),
      });

    // Wrong host -> 404
    expect((await callRoute("https://evil.workers.dev/api/plan-record", { method: "POST" })).status).toBe(404);
    // Wrong method -> 405
    expect((await callRoute("https://grant.jamesmiller.blog/api/plan-record", { method: "GET" })).status).toBe(405);
    // Wrong content-type -> 415
    expect(
      (await callRoute("https://grant.jamesmiller.blog/api/plan-record", {
        method: "POST",
        headers: { "Content-Type": "text/plain" },
        body: "hi",
      })).status,
    ).toBe(415);
    // Non-plan-record line -> 400 (note: no browser Origin header required!)
    const badRes = await callRoute("https://grant.jamesmiller.blog/api/plan-record", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ line: "sdlc-grant-v2 not-a-plan-record" }),
    });
    expect(badRes.status).toBe(400);
    expect(badRes.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(badRes.headers.get("Cache-Control")).toBe("no-store");
    expect(badRes.headers.get("Access-Control-Allow-Origin")).toBeNull();

    // Oversized body -> 413
    const bigRes = await callRoute("https://grant.jamesmiller.blog/api/plan-record", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ line: `sdlc-plan-record-v1 ${"a".repeat(20 * 1024)}` }),
    });
    expect(bigRes.status).toBe(413);

    // Cloudflare Access service-token config in relay/access.json + relay/access-config.mjs
    const accessJson = JSON.parse(readFileSync(join(REPO_ROOT, "relay/access.json"), "utf8"));
    expect(accessJson.plan_record_application).toBeTruthy();
    expect(accessJson.plan_record_application.domain).toBe("grant.jamesmiller.blog/api/plan-record");
    expect(typeof /** @type {any} */ (accessMod).planRecordAccessApplication).toBe("function");
    expect(() => /** @type {any} */ (accessMod).planRecordAccessApplication({})).toThrow(
      /ACCESS_PLAN_RECORD_SERVICE_TOKEN_ID/i,
    );
    const rendered = /** @type {any} */ (accessMod).planRecordAccessApplication({
      ACCESS_PLAN_RECORD_SERVICE_TOKEN_ID: FAKE_TOKEN_UUID,
    });
    expect(rendered.domain).toBe("grant.jamesmiller.blog/api/plan-record");
    expect(rendered.policies).toHaveLength(1);
    expect(rendered.policies[0].decision).toBe("non_identity");
    expect(rendered.policies[0].include).toEqual([{ service_token: { token_id: FAKE_TOKEN_UUID } }]);

    const cliOut = spawnSync(
      process.execPath,
      [join(REPO_ROOT, "relay/access-config.mjs"), "--plan-record"],
      {
        encoding: "utf8",
        env: { ...process.env, ACCESS_PLAN_RECORD_SERVICE_TOKEN_ID: FAKE_TOKEN_UUID },
      },
    );
    expect(cliOut.status, cliOut.stderr).toBe(0);
    expect(JSON.parse(cliOut.stdout).domain).toBe("grant.jamesmiller.blog/api/plan-record");
  });
});

describe("REQ-PLNR-4: host CLI bin/planner-sign.mjs posts via relay without SDLC_GH_TOKEN and redacts Access secret", () => {
  it("REQ-PLNR-4 posts signed record to relay with CF-Access service token headers, rejects HTTP relay URLs, fails closed without creds, and never echoes secrets", async () => {
    const signerMod = await import("../src/lib/planner-signer.js");
    const cli = await import("../bin/planner-sign.mjs");
    const postPlanRecordToRelay = /** @type {any} */ (signerMod).postPlanRecordToRelay;
    expect(typeof postPlanRecordToRelay).toBe("function");

    const kc = makeFakeKeychain();
    const plannerCred = await signerMod.initPlannerKey(kc.execute, {
      keyId: "planner-host-1",
      platform: "darwin",
      env: {},
      exists: () => false,
    });

    const tmpDir = mkdtempSync(join(tmpdir(), "plnr-cli-"));
    cleanups.push(tmpDir);
    const v1 = parseContract(TICKET, makeContractMarkdown(TEST_V1_SHA, "v1"));
    const v2Md = makeContractMarkdown(TEST_V2_SHA, "v2");
    const v2 = parseContract(TICKET, v2Md);
    const contractFile = join(tmpDir, "contract.md");
    writeFileSync(contractFile, v2Md, "utf8");

    // 1. postPlanRecordToRelay rejects non-HTTPS relay URL and missing Access creds
    await expect(
      postPlanRecordToRelay({
        relayUrl: "http://grant.jamesmiller.blog/api/plan-record",
        line: "sdlc-plan-record-v1 abc",
        accessClientId: "id-1",
        accessClientSecret: "sec-1",
        fetcher: async () => new Response("{}"),
      }),
    ).rejects.toThrow(/https/i);
    await expect(
      postPlanRecordToRelay({
        relayUrl: "https://grant.jamesmiller.blog/api/plan-record",
        line: "sdlc-plan-record-v1 abc",
        accessClientId: "",
        accessClientSecret: "",
        fetcher: async () => new Response("{}"),
      }),
    ).rejects.toThrow(/SDLC_ACCESS_CLIENT/i);

    // 2. CLI --post with SDLC_ACCESS_CLIENT_ID + SDLC_ACCESS_CLIENT_SECRET (NO SDLC_GH_TOKEN) posts to relay
    const fakeId = "synthetic-cf-client-id-466";
    const fakeSecret = "synthetic-cf-client-secret-never-echo-466";
    const requests = [];
    let outText = "";
    const code = await cli.runCli(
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
        env: {
          SDLC_ACCESS_CLIENT_ID: fakeId,
          SDLC_ACCESS_CLIENT_SECRET: fakeSecret,
        },
        exists: () => false,
        now: () => NOW,
        fetcher: async (url, init) => {
          requests.push({ url, init });
          return new Response(
            JSON.stringify({
              ok: true,
              status: "posted",
              repo: REPO,
              ticket: TICKET,
              prevHash: v1.hash,
              hash: v2.hash,
              ledgerIssue: 115,
              commentId: 445566,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        },
        stdout: (t) => { outText += t; },
        stderr: () => {},
      },
    );
    expect(code).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe("https://grant.jamesmiller.blog/api/plan-record");
    expect(requests[0].init.headers["CF-Access-Client-Id"]).toBe(fakeId);
    expect(requests[0].init.headers["CF-Access-Client-Secret"]).toBe(fakeSecret);
    expect(outText).not.toContain(fakeSecret);
    expect(outText).not.toContain("PRIVATE KEY");
    const parsedOut = JSON.parse(outText);
    expect(parsedOut.ledgerIssue).toBe(115);
    expect(parsedOut.commentId).toBe(445566);
    expect(parsedOut.status).toBe("posted");
    expect(
      verifyPlanRecord(
        JSON.parse(requests[0].init.body).line,
        plannerCred,
        { repo: REPO, ticket: TICKET, prevHash: v1.hash, hash: v2.hash },
        NOW,
      ).valid,
    ).toBe(true);

    // 3. --post-relay never falls back to SDLC_GH_TOKEN and redacts SDLC_ACCESS_CLIENT_SECRET on failure
    let errText = "";
    const noAccessCode = await cli.runCli(
      [
        "sign",
        "--repo", REPO,
        "--ticket", TICKET,
        "--prev-hash", v1.hash,
        "--contract-file", contractFile,
        "--post-relay",
      ],
      {
        execute: kc.execute,
        platform: "darwin",
        env: { SDLC_GH_TOKEN: "ghp_must_not_be_used" },
        exists: () => false,
        now: () => NOW,
        stdout: () => {},
        stderr: (t) => { errText += t; },
      },
    );
    expect(noAccessCode).not.toBe(0);
    expect(errText).toMatch(/SDLC_ACCESS_CLIENT/i);

    let err403 = "";
    const failCode = await cli.runCli(
      [
        "sign",
        "--repo", REPO,
        "--ticket", TICKET,
        "--prev-hash", v1.hash,
        "--contract-file", contractFile,
        "--post-relay",
      ],
      {
        execute: kc.execute,
        platform: "darwin",
        env: {
          SDLC_ACCESS_CLIENT_ID: fakeId,
          SDLC_ACCESS_CLIENT_SECRET: fakeSecret,
        },
        exists: () => false,
        now: () => NOW,
        fetcher: async () => new Response(`denied ${fakeSecret}`, { status: 403 }),
        stdout: () => {},
        stderr: (t) => { err403 += t; },
      },
    );
    expect(failCode).not.toBe(0);
    expect(err403).not.toContain(fakeSecret);
  });
});

describe("REQ-PLNR-5: end-to-end amendment without human tap passes evaluateContractGate and updates docs", () => {
  it("REQ-PLNR-5 signs on host -> POSTs /api/plan-record -> relay writes ledger issue 115 -> evaluateContractGate passes with zero human tap", async () => {
    resetRateLimits();
    const signerMod = await import("../src/lib/planner-signer.js");
    const cli = await import("../bin/planner-sign.mjs");
    const workerMod = await import("../relay/worker.js");
    const handlePlanRecordRequest = /** @type {any} */ (workerMod).handlePlanRecordRequest;

    const kc = makeFakeKeychain();
    const auth = makeAuthenticator();
    const plannerCred = await signerMod.initPlannerKey(kc.execute, {
      keyId: "planner-host-1",
      platform: "darwin",
      env: {},
      exists: () => false,
    });

    const v1Md = makeContractMarkdown(TEST_V1_SHA, "v1");
    const v2Md = makeContractMarkdown(TEST_V2_SHA, "v2");
    const v1 = parseContract(TICKET, v1Md);
    const v2 = parseContract(TICKET, v2Md);

    const tmpDir = mkdtempSync(join(tmpdir(), "plnr-e2e-"));
    cleanups.push(tmpDir);
    const contractFile = join(tmpDir, "contract.md");
    writeFileSync(contractFile, v2Md, "utf8");

    // Initial ledger issue 115 has ONLY James's v1 batch grant (plannerAmendments: true)
    const { entryLine } = makeScopedBatchGrant(auth, {
      repo: REPO,
      ticket: TICKET,
      hash: v1.hash,
      plannerTests: v1.contract.plannerTests,
    });
    const ledgerComments = [
      { id: 1001, body: `Contract ${TICKET}: ${v1.hash}\n\n${entryLine}` },
    ];

    const relayEnv = {
      ALLOWED_ORIGIN: "https://grant.jamesmiller.blog",
      CREDENTIAL_JSON: JSON.stringify(auth.credential),
      APP_ID: "6317207",
      INSTALLATIONS_JSON: JSON.stringify({ [REPO]: 195383939 }),
      RELAY_APP_PRIVATE_KEY: makeRsaPem(),
    };

    const relayStore = {
      resolve: async () => ({
        issue: 115,
        comments: [...ledgerComments],
        plannerCredential: plannerCred,
      }),
      post: async (_repo, issue, body) => {
        expect(issue).toBe(115);
        const id = 3000 + ledgerComments.length;
        ledgerComments.push({ id, body });
        return { id, body };
      },
    };

    // Host CLI signs amended v2 contract and posts to relay (NO SDLC_GH_TOKEN, NO human tap)
    let cliOut = "";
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
        env: {
          SDLC_ACCESS_CLIENT_ID: "cf-id-e2e",
          SDLC_ACCESS_CLIENT_SECRET: "cf-sec-e2e",
        },
        exists: () => false,
        now: () => NOW,
        fetcher: async (url, init) =>
          serveRequest(new Request(url, init), relayEnv, {
            grant: workerMod.handleRequest,
            planRecord: (req, e) =>
              handlePlanRecordRequest(req, e, { contractStore: relayStore, now: () => NOW }),
          }),
        stdout: (t) => { cliOut += t; },
        stderr: () => {},
      },
    );
    expect(postCode).toBe(0);
    expect(JSON.parse(cliOut).status).toBe("posted");
    expect(ledgerComments).toHaveLength(2);

    // Gate evaluates PR for amended v2 contract against updated ledger issue 115 -> PASSES with zero human tap
    const proofRecord = {
      repo: REPO,
      head: HEAD_SHA,
      requirement: { id: "REQ-DEMO-1", text: v2.contract.requirements[0].claim },
      command: { argv: v2.contract.requirements[0].check, cwd: "." },
      contract: { ticket: TICKET, hash: v2.hash, approvedAt: APPROVED_AT },
      result: { status: "PASS", exitCode: 0 },
    };
    const gateRes = await evaluateContractGate(
      {
        repo: REPO,
        ticket: TICKET,
        prNumber: 214,
        baseSha: BASE_SHA,
        headSha: HEAD_SHA,
        files: [
          { filename: "src/lib/planner-signer.js", status: "modified" },
          { filename: "test/planner-amendment-relay.test.js", status: "added" },
        ],
        now: NOW,
      },
      {
        readLinear: async () => v2Md,
        authority: async () => ({
          base: BASE_SHA,
          credential: auth.credential,
          plannerCredential: plannerCred,
          locked: undefined,
          comments: ledgerComments,
        }),
        loadProofs: vi.fn(async () => [proofRecord]),
        verifyRecord: vi.fn(async () => ({ ok: true, message: "ok" })),
        verifyPlannerTestsUnchanged: vi.fn(async () => ({
          ok: true,
          verifiedPlannerTests: ["test/planner-amendment-relay.test.js"],
        })),
      },
    );
    expect(gateRes.ok, JSON.stringify(gateRes.checks)).toBe(true);
    expect(gateRes.contractSummary?.hash).toBe(v2.hash);

    // Docs updated with relay endpoint and Access service-token posting flow
    const docPath = join(REPO_ROOT, "docs/planner-amendments.md");
    expect(existsSync(docPath)).toBe(true);
    const doc = readFileSync(docPath, "utf8");
    expect(doc).toContain("/api/plan-record");
    expect(doc).toContain("SDLC_ACCESS_CLIENT_ID");
    expect(doc).toContain("SDLC_ACCESS_CLIENT_SECRET");
  });
});
