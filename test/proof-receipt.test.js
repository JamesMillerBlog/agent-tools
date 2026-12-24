// @ts-check
import { execFileSync } from "node:child_process";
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
import { parse as parseYaml } from "yaml";
import { generateKeyPair, issueCert, CERT_TTL_SECONDS } from "../src/lib/attest.js";
import {
  canonical,
  evaluateResult,
  recorderKey,
  recordId,
  signRecord,
} from "../src/lib/proof-record.js";
import {
  PROOF_RECEIPT_ARTIFACT_PREFIX,
  PROOF_RECEIPT_FILENAME,
  PROOF_RECEIPT_WORKFLOW_PATH,
  buildProofReceipt,
  createReceiptResolver,
  parseProofReceipt,
  proofReceiptArtifactName,
  resolveProofReceipts,
} from "../src/lib/proof-receipt.js";
import {
  productionContractProofAdapters,
  runContractGate,
} from "../src/lib/contract-gate.js";
import { productionDependencies, snapshotDigest } from "../src/lib/proof-transport.js";
import { proofLayoutCheck } from "../src/lib/proof-layout-gate.js";
import { replayRecord } from "../src/lib/proof-replay-runner.js";
import { parseContract } from "../src/lib/proof-contract.js";
import { contractChallenge, encodeContractGrant } from "../src/lib/contract-grant.js";
import { run as runProofCommand } from "../src/commands/proof.js";
import { makeAuthenticator } from "./fixtures/soft-authenticator.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const WORKFLOWS_PATCH = join(REPO_ROOT, "patches/proof-receipt/workflows.patch");

const REPO = "JamesMillerBlog/agent-tools";
const TICKET = "JAM-414";
const BASE = "b".repeat(40);
const HEAD = "a".repeat(40);
const OTHER_HEAD = "f".repeat(40);
const PROOFS_COMMIT = "e".repeat(40);
const IMAGE = `sha256:${"c".repeat(64)}`;

// Cert issued at T0, valid for 12h (CERT_TTL_SECONDS = 43200s).
// Proof recorded at T0 + 10m; artifact published at T0 + 12m; re-verified at T0 + 24h (12h past expiry).
const T0 = Date.parse("2026-12-23T00:00:00.000Z");
const RECORD_AT = T0 + 10 * 60 * 1000;
const RECEIPT_AT = T0 + 12 * 60 * 1000;
const AFTER_EXPIRY = T0 + (CERT_TTL_SECONDS + 12 * 3600) * 1000; // +24h
const LATE_UPLOAD_AT = T0 + (CERT_TTL_SECONDS + 3600) * 1000; // +13h (after 12h cert exp)
const BEFORE_NBF = T0 - 60 * 1000;

const cleanups = [];
afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

function makeCertFixture({ now = T0, repo = REPO } = {}) {
  const ca = generateKeyPair();
  const container = generateKeyPair();
  const cert = issueCert({
    caPem: ca.privatePem,
    repo,
    cid: "d".repeat(64),
    pub: container.publicB64,
    now,
  });
  const key = recorderKey(container.privatePem, cert, repo, ca.publicB64, now);
  return { ca, container, cert, key };
}

function makeSignedRecord(
  fixture,
  {
    reqId = "REQ-RECEIPT-1",
    reqText = "Trusted receipt keeps proof valid after 12 h cert expiry.",
    claim = "Verified against trusted Actions artifact receipt.",
    repo = REPO,
    head = HEAD,
    image = IMAGE,
    createdAt = RECORD_AT,
    argv = ["node", "-e", "process.exit(0)"],
    contract = undefined,
    presentation = undefined,
  } = {},
) {
  return signRecord(
    {
      v: 1,
      requirement: { id: reqId, text: reqText },
      claim,
      repo,
      head,
      image,
      createdAt,
      command: { argv, cwd: "." },
      result: evaluateResult({
        exitCode: 0,
        stdout: "ok\n",
        stderr: "",
        signal: null,
      }),
      cert: fixture.cert,
      ...(contract ? { contract } : {}),
      ...(presentation ? { presentation } : {}),
    },
    fixture.key,
  );
}

/** Build a fake GitHub API fetch function for Actions artifacts, runs, and zip downloads. */
function makeFakeGitHubFetch({
  repo = REPO,
  artifacts = [],
  runs = {},
  zips = {},
  failListStatus = 0,
} = {}) {
  return vi.fn(async (url) => {
    const href = String(url);
    if (href.includes(`/repos/${repo}/actions/artifacts?`)) {
      if (failListStatus) {
        return new Response(JSON.stringify({ message: "error" }), {
          status: failListStatus,
          headers: { "content-type": "application/json" },
        });
      }
      const parsedUrl = new URL(href);
      const nameFilter = parsedUrl.searchParams.get("name");
      const filtered = nameFilter
        ? artifacts.filter((a) => a.name === nameFilter)
        : artifacts;
      return new Response(
        JSON.stringify({ total_count: filtered.length, artifacts: filtered }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    const runMatch = href.match(new RegExp(`/repos/${repo}/actions/runs/(\\d+)$`));
    if (runMatch) {
      const run = runs[runMatch[1]];
      if (!run) {
        return new Response(JSON.stringify({ message: "not found" }), {
          status: 404,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify(run), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    const zipMatch = href.match(
      new RegExp(`/repos/${repo}/actions/artifacts/(\\d+)/zip$`),
    );
    if (zipMatch) {
      const payload = zips[zipMatch[1]];
      if (!payload) {
        return new Response("missing", { status: 404 });
      }
      const bytes =
        typeof payload === "string"
          ? Buffer.from(payload, "utf8")
          : Buffer.from(JSON.stringify(payload), "utf8");
      return new Response(bytes, {
        status: 200,
        headers: { "content-type": "application/zip" },
      });
    }
    return new Response(JSON.stringify({ message: `unexpected ${href}` }), {
      status: 404,
      headers: { "content-type": "application/json" },
    });
  });
}

const jsonFromFakeZip = (buf) => JSON.parse(Buffer.from(buf).toString("utf8"));

describe("JAM-414 proof receipt verification after 12 h cert expiry", () => {
  it("REQ-RECEIPT-1: resolves earliest trusted pr-artifacts.yml receipt per recordId and ignores untrusted/fork/expired artifacts", async () => {
    const fx = makeCertFixture();
    const rec1 = makeSignedRecord(fx, { reqId: "REQ-RECEIPT-1" });
    const rec2 = makeSignedRecord(fx, { reqId: "REQ-RECEIPT-2" });
    const id1 = recordId(rec1);
    const id2 = recordId(rec2);

    const receiptEarly = buildProofReceipt({
      head: HEAD,
      pr: 139,
      proofsCommit: PROOFS_COMMIT,
      records: [rec1],
    });
    const receiptLater = buildProofReceipt({
      head: HEAD,
      pr: 139,
      proofsCommit: PROOFS_COMMIT,
      records: [rec1, rec2],
    });
    expect(receiptEarly).not.toBeNull();
    expect(parseProofReceipt(Buffer.from(JSON.stringify(receiptEarly)), HEAD)).toEqual(
      receiptEarly,
    );

    const artName = proofReceiptArtifactName(HEAD);
    expect(artName).toBe(`${PROOF_RECEIPT_ARTIFACT_PREFIX}${HEAD}`);

    const fakeFetch = makeFakeGitHubFetch({
      artifacts: [
        // Untrusted workflow (e.g. test.yml running PR code) claiming an even earlier time — must be ignored.
        {
          id: 100,
          name: artName,
          size_in_bytes: 256,
          created_at: new Date(T0 + 60_000).toISOString(),
          expired: false,
          workflow_run: {
            id: 900,
            repository_id: 1,
            head_repository_id: 1,
            head_sha: HEAD,
          },
        },
        // Fork artifact — must be ignored.
        {
          id: 101,
          name: artName,
          size_in_bytes: 256,
          created_at: new Date(T0 + 120_000).toISOString(),
          expired: false,
          workflow_run: {
            id: 901,
            repository_id: 1,
            head_repository_id: 2,
            head_sha: HEAD,
          },
        },
        // Expired artifact — must be ignored.
        {
          id: 102,
          name: artName,
          size_in_bytes: 256,
          created_at: new Date(T0 + 180_000).toISOString(),
          expired: true,
          workflow_run: {
            id: 902,
            repository_id: 1,
            head_repository_id: 1,
            head_sha: HEAD,
          },
        },
        // Later valid artifact (after cert expiry) containing both rec1 and rec2.
        {
          id: 202,
          name: artName,
          size_in_bytes: 256,
          created_at: new Date(LATE_UPLOAD_AT).toISOString(),
          expired: false,
          workflow_run: {
            id: 904,
            repository_id: 1,
            head_repository_id: 1,
            head_sha: HEAD,
          },
        },
        // Earlier valid artifact (within cert window) containing rec1 only.
        {
          id: 201,
          name: artName,
          size_in_bytes: 256,
          created_at: new Date(RECEIPT_AT).toISOString(),
          expired: false,
          workflow_run: {
            id: 903,
            repository_id: 1,
            head_repository_id: 1,
            head_sha: HEAD,
          },
        },
      ],
      runs: {
        900: {
          id: 900,
          path: ".github/workflows/test.yml",
          event: "pull_request",
          head_sha: HEAD,
          head_repository: { full_name: REPO },
        },
        901: {
          id: 901,
          path: PROOF_RECEIPT_WORKFLOW_PATH,
          event: "pull_request",
          head_sha: HEAD,
          head_repository: { full_name: "attacker/agent-tools" },
        },
        902: {
          id: 902,
          path: PROOF_RECEIPT_WORKFLOW_PATH,
          event: "pull_request",
          head_sha: HEAD,
          head_repository: { full_name: REPO },
        },
        903: {
          id: 903,
          path: PROOF_RECEIPT_WORKFLOW_PATH,
          event: "pull_request",
          head_sha: HEAD,
          head_repository: { full_name: REPO },
        },
        904: {
          id: 904,
          path: PROOF_RECEIPT_WORKFLOW_PATH,
          event: "pull_request",
          head_sha: HEAD,
          head_repository: { full_name: REPO },
        },
      },
      zips: {
        100: receiptLater,
        101: receiptLater,
        102: receiptLater,
        201: receiptEarly,
        202: receiptLater,
      },
    });

    const receipts = await resolveProofReceipts(
      { repo: REPO, head: HEAD, token: "fake-token" },
      { fetch: fakeFetch, extractZipJson: jsonFromFakeZip },
    );

    // rec1 gets the EARLIEST trusted receipt (RECEIPT_AT), not the untrusted/fork/expired or later one.
    expect(receipts.get(id1)).toBe(RECEIPT_AT);
    // rec2 was only witnessed in the later artifact, so it gets LATE_UPLOAD_AT (never inherits rec1's earlier receipt).
    expect(receipts.get(id2)).toBe(LATE_UPLOAD_AT);
  });

  it("REQ-RECEIPT-2: proof signed while cert was valid stays valid after 12 h expiry in contract-gate, proof-layout-gate, and proof-replay-runner", async () => {
    const fx = makeCertFixture();
    const rec = makeSignedRecord(fx, {
      reqId: "REQ-RECEIPT-2",
      presentation: {
        evidence: ["vitest run passes"],
        whyItProves: "Exercises receipt verification after cert expiry.",
        notCovered: "Live GitHub network calls.",
        sources: [{ path: "src/lib/proof-receipt.js", start: 1, end: 10 }],
        media: [],
        visual: false,
        expectedFail: false,
      },
    });
    const receipt = buildProofReceipt({
      head: HEAD,
      pr: 139,
      proofsCommit: PROOFS_COMMIT,
      records: [rec],
    });
    const fakeFetch = makeFakeGitHubFetch({
      artifacts: [
        {
          id: 301,
          name: proofReceiptArtifactName(HEAD),
          size_in_bytes: 200,
          created_at: new Date(RECEIPT_AT).toISOString(),
          expired: false,
          workflow_run: {
            id: 910,
            repository_id: 1,
            head_repository_id: 1,
            head_sha: HEAD,
          },
        },
      ],
      runs: {
        910: {
          id: 910,
          path: PROOF_RECEIPT_WORKFLOW_PATH,
          event: "pull_request",
          head_sha: HEAD,
          head_repository: { full_name: REPO },
        },
      },
      zips: { 301: receipt },
    });

    const proofUrl = `https://github.com/${REPO}/blob/${PROOFS_COMMIT}/139/req.json`;
    const prBody = [
      "<!-- sdlc:pr v1 -->",
      `Ticket: [${TICKET}]`,
      "REQs: REQ-RECEIPT-2",
      "Proofs:",
      `- ${proofUrl}`,
      "<!-- /sdlc:pr -->",
    ].join("\n");

    // 1) contract-gate productionContractProofAdapters verifies at AFTER_EXPIRY using trusted receiptAt
    const adapters = productionContractProofAdapters(prBody, {
      token: "fake-token",
      fetcher: fakeFetch,
      extractZipJson: jsonFromFakeZip,
      now: () => AFTER_EXPIRY,
      anchor: async () => fx.ca.publicB64,
    });
    const cgVerdict = await adapters.verifyRecord(rec, { repo: REPO, head: HEAD });
    expect(cgVerdict.ok).toBe(true);

    // 2) proof-layout-gate verifies at AFTER_EXPIRY using trusted receiptAt
    const tmp = mkdtempSync(join(tmpdir(), "proof-receipt-layout-"));
    cleanups.push(tmp);
    const eventPath = join(tmp, "event.json");
    writeFileSync(
      eventPath,
      JSON.stringify({
        pull_request: {
          body: prBody,
          base: { repo: { full_name: REPO } },
          head: { sha: HEAD },
        },
      }),
    );
    const layoutRes = await proofLayoutCheck(
      { cwd: tmp, env: { GITHUB_EVENT_PATH: eventPath, GITHUB_REPOSITORY: REPO, GH_TOKEN: "fake-token" } },
      {
        download: async () => rec,
        fileLines: async () => 50,
        anchor: async () => fx.ca.publicB64,
        now: () => AFTER_EXPIRY,
        fetcher: fakeFetch,
        extractZipJson: jsonFromFakeZip,
      },
    );
    expect(layoutRes.status).toBe("pass");

    // 3) proof-replay-runner verifies at AFTER_EXPIRY when resolveReceiptAt supplies trusted receiptAt
    const resolver = createReceiptResolver(
      { repo: REPO, head: HEAD, token: "fake-token" },
      { fetch: fakeFetch, extractZipJson: jsonFromFakeZip },
    );
    const replayRes = await replayRecord(
      rec,
      {
        anchor: fx.ca.publicB64,
        at: AFTER_EXPIRY,
        repo: REPO,
        head: HEAD,
        image: IMAGE,
        headDir: tmp,
      },
      {
        resolveReceiptAt: resolver,
        runCommand: async () => ({
          exitCode: 0,
          signal: null,
          stdout: "ok\n",
          stderr: "",
          truncated: false,
          error: false,
        }),
        now: () => AFTER_EXPIRY,
      },
    );
    expect(replayRes.verdict).toBe("PASS");

    // 4) proof-transport productionDependencies verifies at AFTER_EXPIRY using trusted receiptAt
    const transportReqs = { "REQ-RECEIPT-2": rec.requirement.text };
    const { adapters: transportAdapters } = await productionDependencies(
      { cwd: tmp, env: { SDLC_PROOF_IMAGE: IMAGE, GH_TOKEN: "fake-token" } },
      { base: { sha: BASE, repo: { full_name: REPO } }, head: { sha: HEAD } },
      { ticket: TICKET },
      {
        readTrustedBase: async (path) =>
          path === "image.lock"
            ? `digest: ${IMAGE}\n`
            : JSON.stringify({
                v: 1,
                tickets: {
                  [TICKET]: {
                    source: "linear",
                    requirements: transportReqs,
                    snapshotDigest: snapshotDigest(transportReqs),
                    commands: [["node"]],
                  },
                },
              }),
        trustedDiff: async () => [],
        loadAnchor: async () => fx.ca.publicB64,
        fetcher: fakeFetch,
        extractZipJson: jsonFromFakeZip,
        now: () => AFTER_EXPIRY,
      },
    );
    expect((await transportAdapters.verifyRecord(rec)).ok).toBe(true);
  });

  it("REQ-RECEIPT-3: fails closed on missing receipt after expiry, late upload after expiry, receipt before nbf, createdAt > receiptAt, stale head, and tampered record", async () => {
    const fx = makeCertFixture();
    const rec = makeSignedRecord(fx, { reqId: "REQ-RECEIPT-3" });
    const recLate = makeSignedRecord(fx, {
      reqId: "REQ-RECEIPT-3",
      claim: "Uploaded after cert expired",
    });

    // 1) Missing receipt after expiry (empty artifact list) -> FAIL
    const emptyFetch = makeFakeGitHubFetch({ artifacts: [] });
    const adaptersNoReceipt = productionContractProofAdapters("", {
      token: "fake-token",
      fetcher: emptyFetch,
      extractZipJson: jsonFromFakeZip,
      now: () => AFTER_EXPIRY,
      anchor: async () => fx.ca.publicB64,
    });
    expect(
      (await adaptersNoReceipt.verifyRecord(rec, { repo: REPO, head: HEAD })).ok,
    ).toBe(false);

    // 2) Record uploaded AFTER cert expiry (even though an earlier artifact exists for HEAD with a different record) -> FAIL
    const lateFetch = makeFakeGitHubFetch({
      artifacts: [
        {
          id: 401,
          name: proofReceiptArtifactName(HEAD),
          size_in_bytes: 200,
          created_at: new Date(RECEIPT_AT).toISOString(),
          expired: false,
          workflow_run: { id: 920, repository_id: 1, head_repository_id: 1, head_sha: HEAD },
        },
        {
          id: 402,
          name: proofReceiptArtifactName(HEAD),
          size_in_bytes: 200,
          created_at: new Date(LATE_UPLOAD_AT).toISOString(),
          expired: false,
          workflow_run: { id: 921, repository_id: 1, head_repository_id: 1, head_sha: HEAD },
        },
      ],
      runs: {
        920: { id: 920, path: PROOF_RECEIPT_WORKFLOW_PATH, event: "pull_request", head_sha: HEAD, head_repository: { full_name: REPO } },
        921: { id: 921, path: PROOF_RECEIPT_WORKFLOW_PATH, event: "pull_request", head_sha: HEAD, head_repository: { full_name: REPO } },
      },
      zips: {
        401: buildProofReceipt({ head: HEAD, pr: 139, proofsCommit: PROOFS_COMMIT, records: [rec] }),
        402: buildProofReceipt({ head: HEAD, pr: 139, proofsCommit: PROOFS_COMMIT, records: [recLate] }),
      },
    });
    const adaptersLate = productionContractProofAdapters("", {
      token: "fake-token",
      fetcher: lateFetch,
      extractZipJson: jsonFromFakeZip,
      now: () => AFTER_EXPIRY,
      anchor: async () => fx.ca.publicB64,
    });
    expect(
      (await adaptersLate.verifyRecord(recLate, { repo: REPO, head: HEAD })).ok,
    ).toBe(false);

    // 3) Receipt before cert.nbf -> FAIL
    const adaptersBeforeNbf = productionContractProofAdapters("", {
      resolveReceiptAt: async () => BEFORE_NBF,
      now: () => AFTER_EXPIRY,
      anchor: async () => fx.ca.publicB64,
    });
    expect(
      (await adaptersBeforeNbf.verifyRecord(rec, { repo: REPO, head: HEAD })).ok,
    ).toBe(false);

    // 4) record.createdAt > receiptAt -> FAIL
    const adaptersBeforeCreated = productionContractProofAdapters("", {
      resolveReceiptAt: async () => RECORD_AT - 1000,
      now: () => AFTER_EXPIRY,
      anchor: async () => fx.ca.publicB64,
    });
    expect(
      (await adaptersBeforeCreated.verifyRecord(rec, { repo: REPO, head: HEAD })).ok,
    ).toBe(false);

    // 5) Stale head -> FAIL
    const adaptersValid = productionContractProofAdapters("", {
      resolveReceiptAt: async () => RECEIPT_AT,
      now: () => AFTER_EXPIRY,
      anchor: async () => fx.ca.publicB64,
    });
    expect(
      (await adaptersValid.verifyRecord(rec, { repo: REPO, head: OTHER_HEAD })).ok,
    ).toBe(false);

    // 6) Tampered record -> FAIL
    const tampered = { ...rec, claim: "tampered claim" };
    expect(
      (await adaptersValid.verifyRecord(tampered, { repo: REPO, head: HEAD })).ok,
    ).toBe(false);
  });

  it("REQ-RECEIPT-4: sdlc proof verify/replay rejects --receipt-at flags and enforces live clock on expired certs", async () => {
    const fx = makeCertFixture();
    const rec = makeSignedRecord(fx, { reqId: "REQ-RECEIPT-4" });
    const tmp = mkdtempSync(join(tmpdir(), "proof-receipt-cli-"));
    cleanups.push(tmp);
    const recPath = join(tmp, "rec.json");
    writeFileSync(recPath, canonical(rec));

    const ctx = {
      cwd: tmp,
      env: {},
      json: true,
      stdout: () => {},
      stderr: () => {},
    };
    const deps = {
      now: () => AFTER_EXPIRY,
      loadAnchor: async () => fx.ca.publicB64,
      repository: async () => ({
        repo: REPO,
        head: HEAD,
        image: IMAGE,
        demoOnly: false,
      }),
    };

    // Passing --receipt-at to verify or replay must be rejected as usage error (exitCode 2).
    const verifyWithFlag = await runProofCommand(
      ["verify", "--record", recPath, "--receipt-at", String(RECEIPT_AT)],
      ctx,
      deps,
    );
    expect(verifyWithFlag.exitCode).toBe(2);
    expect(verifyWithFlag.data).toBeNull();
    expect(verifyWithFlag.errors.length).toBeGreaterThan(0);

    const replayWithFlag = await runProofCommand(
      ["replay", "--record", recPath, "--head-dir", tmp, "--receipt-at", String(RECEIPT_AT)],
      ctx,
      deps,
    );
    expect(replayWithFlag.exitCode).toBe(2);
    expect(replayWithFlag.data).toBeNull();
    expect(replayWithFlag.errors.length).toBeGreaterThan(0);

    // Normal local verify after cert expiry fails closed.
    const verifyExpired = await runProofCommand(["verify", "--record", recPath], ctx, deps);
    expect(verifyExpired.exitCode).toBe(1);
    expect(verifyExpired.data).toBeNull();
    expect(verifyExpired.errors.length).toBeGreaterThan(0);
  });

  it("REQ-RECEIPT-5: runContractGate passes on close/reopen/edit more than 12 h after proof recording when trusted receipt exists", async () => {
    const fx = makeCertFixture();
    const auth = makeAuthenticator();
    const contractSchema = {
      v: 1,
      requirements: [
        {
          id: "REQ-RECEIPT-5",
          claim: "Contract gate stays green after 12 h cert expiry.",
          check: ["node", "-e", "process.exit(0)"],
        },
      ],
      "allowed-files": ["src/lib/proof-receipt.js", "test/proof-receipt.test.js"],
    };
    const description = `Ticket.\n\n## Proof contract\n\`\`\`json\n${JSON.stringify(contractSchema, null, 2)}\n\`\`\``;
    const parsed = parseContract(TICKET, description);
    // Keep grant lifetime within MAX_GRANT_LIFETIME_MS (24 h) around the re-run time AFTER_EXPIRY.
    const approvedAt = new Date(AFTER_EXPIRY - 60 * 60 * 1000).toISOString();
    const grantExp = new Date(AFTER_EXPIRY + 60 * 60 * 1000).toISOString();
    const identity = {
      kind: "contract",
      repo: REPO,
      ticket: TICKET,
      hash: parsed.hash,
      approvedAt,
      exp: grantExp,
    };
    const assertion = auth.assert({
      entries: [],
      exp: grantExp,
      challenge: contractChallenge(identity),
    });
    delete assertion.entries;
    const grantComment = encodeContractGrant({ ...assertion, ...identity });

    const rec = makeSignedRecord(fx, {
      reqId: "REQ-RECEIPT-5",
      reqText: contractSchema.requirements[0].claim,
      argv: contractSchema.requirements[0].check,
      contract: { ticket: TICKET, hash: parsed.hash, approvedAt },
    });
    const proofUrl = `https://github.com/${REPO}/blob/${PROOFS_COMMIT}/139/req5.json`;
    const prBody = [
      "<!-- sdlc:pr v1 -->",
      `Ticket: [${TICKET}]`,
      "REQs: REQ-RECEIPT-5",
      "Proofs:",
      `- ${proofUrl}`,
      "<!-- /sdlc:pr -->",
    ].join("\n");

    const tmp = mkdtempSync(join(tmpdir(), "proof-receipt-cg-"));
    cleanups.push(tmp);
    const eventPath = join(tmp, "event.json");
    writeFileSync(
      eventPath,
      JSON.stringify({
        action: "reopened",
        repository: { default_branch: "main" },
        pull_request: {
          number: 139,
          base: { ref: "main", repo: { full_name: REPO } },
          head: { sha: HEAD, ref: `sdlc/${TICKET}/receipt-fix`, repo: { full_name: REPO } },
        },
      }),
    );

    const fakeReceiptFetch = makeFakeGitHubFetch({
      artifacts: [
        {
          id: 501,
          name: proofReceiptArtifactName(HEAD),
          size_in_bytes: 200,
          created_at: new Date(RECEIPT_AT).toISOString(),
          expired: false,
          workflow_run: { id: 930, repository_id: 1, head_repository_id: 1, head_sha: HEAD },
        },
      ],
      runs: {
        930: {
          id: 930,
          path: PROOF_RECEIPT_WORKFLOW_PATH,
          event: "pull_request",
          head_sha: HEAD,
          head_repository: { full_name: REPO },
        },
      },
      zips: {
        501: buildProofReceipt({ head: HEAD, pr: 139, proofsCommit: PROOFS_COMMIT, records: [rec] }),
      },
    });

    const api = async (path) => {
      if (path === `/repos/${REPO}/pulls/139`) {
        return {
          number: 139,
          body: prBody,
          user: { login: "agent-sdlc-tools[bot]", type: "Bot" },
          base: { ref: "main", repo: { full_name: REPO } },
          head: { sha: HEAD, ref: `sdlc/${TICKET}/receipt-fix`, repo: { full_name: REPO } },
        };
      }
      if (path.startsWith(`/repos/${REPO}/pulls/139/files`)) {
        return [{ filename: "src/lib/proof-receipt.js", status: "added" }];
      }
      if (path === `/repos/${REPO}/commits/${HEAD}`) {
        return { commit: { message: `feat: receipt verification\n\nTicket: ${TICKET}` } };
      }
      if (path.startsWith(`/repos/${REPO}/contents/rules/contract-grants.json`)) {
        return {
          type: "file",
          encoding: "base64",
          content: Buffer.from(JSON.stringify({ v: 1, ledgerIssue: 1 })).toString("base64"),
        };
      }
      if (path.startsWith(`/repos/${REPO}/contents/rules/grant-credential.json`)) {
        return {
          type: "file",
          encoding: "base64",
          content: Buffer.from(JSON.stringify(auth.credential)).toString("base64"),
        };
      }
      if (path.startsWith(`/repos/${REPO}/contents/.sdlc/protected-paths`)) {
        return {
          type: "file",
          encoding: "base64",
          content: Buffer.from(".github/workflows/**\nsrc/lib/attest.js\n").toString("base64"),
        };
      }
      if (path === `/repos/${REPO}/issues/1`) {
        return { number: 1 };
      }
      if (path.startsWith(`/repos/${REPO}/issues/1/comments`)) {
        return [{ body: grantComment }];
      }
      throw new Error(`unexpected api path: ${path}`);
    };

    const result = await runContractGate(
      {
        env: {
          GITHUB_EVENT_PATH: eventPath,
          GITHUB_SHA: BASE,
          GITHUB_REPOSITORY: REPO,
          GH_TOKEN: "fake-token",
          LINEAR_READ_KEY: "fake-linear-key",
        },
      },
      {
        api,
        fetcher: fakeReceiptFetch,
        extractZipJson: jsonFromFakeZip,
        readLinear: async () => description,
        loadProofs: async () => [rec],
        anchor: async () => fx.ca.publicB64,
        now: AFTER_EXPIRY,
      },
    );

    expect(result.enrolled).toBe(true);
    expect(result.ok).toBe(true);
    expect(result.exitCode).toBe(0);
    expect(result.checks.find((c) => c.name === "proof:REQ-RECEIPT-5")?.status).toBe("pass");
  });

  it("REQ-RECEIPT-6: admin patch applies cleanly to workflows (uploads proof receipt, keeps run_replay token-free) and docs/attestation.md documents 12 h TTL and receipt verification", () => {
    expect(existsSync(WORKFLOWS_PATCH)).toBe(true);
    const dir = mkdtempSync(join(tmpdir(), "proof-receipt-patch-"));
    cleanups.push(dir);
    cpSync(join(REPO_ROOT, ".github/workflows"), join(dir, ".github/workflows"), {
      recursive: true,
    });
    execFileSync("git", ["init", "-q"], { cwd: dir });
    execFileSync("git", ["apply", WORKFLOWS_PATCH], { cwd: dir });

    // Verify patched pr-artifacts.yml
    const prArtText = readFileSync(join(dir, ".github/workflows/pr-artifacts.yml"), "utf8");
    const prArt = parseYaml(prArtText);
    const uploadStep = prArt.jobs.publish.steps.find(
      (s) => typeof s.uses === "string" && s.uses.startsWith("actions/upload-artifact@"),
    );
    expect(uploadStep).toBeDefined();
    expect(uploadStep.with?.name).toContain(PROOF_RECEIPT_ARTIFACT_PREFIX);
    expect(uploadStep.with?.name).toContain("github.event.pull_request.head.sha");
    expect(uploadStep.with?.path).toContain(PROOF_RECEIPT_FILENAME);
    expect(uploadStep.with?.["if-no-files-found"]).toBe("ignore");

    // Verify patched proof-replay.yml
    const replayText = readFileSync(join(dir, ".github/workflows/proof-replay.yml"), "utf8");
    const replayWf = parseYaml(replayText);
    const prepareStep = replayWf.jobs.replay.steps.find((s) => s.id === "prepare");
    expect(prepareStep?.run).toContain("resolveProofReceipts");
    const runReplayStep = replayWf.jobs.replay.steps.find((s) => s.id === "run_replay");
    expect(runReplayStep?.env?.GH_TOKEN).toBeUndefined();

    // Verify docs/attestation.md documents 12 h TTL and receipt-time verification
    const doc = readFileSync(join(REPO_ROOT, "docs/attestation.md"), "utf8");
    expect(doc).toMatch(/12\s*h/i);
    expect(doc).toMatch(/receiptAt|receipt/i);
    expect(doc).toMatch(/sdlc-proof-receipt-/);
  });
});
