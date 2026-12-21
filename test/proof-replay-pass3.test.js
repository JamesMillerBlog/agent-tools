// @ts-check
// Regression tests for PR 108 Pass 3 security review (/tmp/review-pr108-pass3.md).
// Covers MUST-1, MUST-2, NICE-1, NICE-3, NICE-4.
import { describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateKeyPair, issueCert } from "../src/lib/attest.js";
import { evaluateResult, recorderKey, signRecord } from "../src/lib/proof-record.js";
import {
  DEFAULT_REPLAY_CONFIG,
  evaluateReplayGate,
  fetchRunManifest,
  verifyReplayRun,
} from "../src/lib/proof-replay-verify.js";
import { prepareReplayInputs } from "../src/lib/proof-replay-prepare.js";

const NOW = 1800000000000;
const REPO = "JamesMillerBlog/agent-tools";
const HEAD = "a".repeat(40);
const MAIN = "b".repeat(40);
const IMAGE = `sha256:${"c".repeat(64)}`;
const CONTRACT_HASH = "d".repeat(64);
const RUN_ID = "12345";
const JOB_ID = "67890";
const REPLAY_URL = `https://github.com/${REPO}/actions/runs/${RUN_ID}/job/${JOB_ID}#step:7:1`;
const WORKFLOW_PATH = ".github/workflows/proof-replay.yml";

const ca = generateKeyPair();
const container = generateKeyPair();
const cert = issueCert({
  caPem: ca.privatePem,
  repo: REPO,
  cid: "e".repeat(64),
  pub: container.publicB64,
  now: NOW,
});
const key = recorderKey(container.privatePem, cert, REPO, ca.publicB64, NOW);

function makeRecord(reqId = "REQ-PROOF-4", { ticket = "JAM-359", contractHash = CONTRACT_HASH } = {}) {
  return signRecord(
    {
      v: 1,
      requirement: { id: reqId, text: `Requirement ${reqId}.` },
      claim: `Check ${reqId} exits 0`,
      repo: REPO,
      head: HEAD,
      image: IMAGE,
      createdAt: NOW,
      command: { argv: ["node", "-e", "process.stdout.write('ok' + String.fromCharCode(10))"], cwd: "." },
      result: evaluateResult({ exitCode: 0, stdout: "ok\n", stderr: "", signal: null }),
      contract: { ticket, hash: contractHash, approvedAt: "2026-12-21T00:00:00.000Z" },
      cert,
    },
    key,
  );
}

function baseApiFetch() {
  return async (url) => {
    if (String(url).includes("/actions/runs/")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          id: Number(RUN_ID),
          path: WORKFLOW_PATH,
          event: "workflow_run",
          head_branch: "main",
          head_sha: MAIN,
          repository: { full_name: REPO },
          status: "completed",
          conclusion: "success",
        }),
      };
    }
    if (String(url).includes("/actions/jobs/")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          id: Number(JOB_ID),
          run_id: Number(RUN_ID),
          name: "replay",
          status: "completed",
          conclusion: "success",
        }),
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
}

const validManifest = (overrides = {}) => ({
  v: 1,
  ok: true,
  pr: 108,
  head: HEAD,
  replayUrl: REPLAY_URL,
  count: 1,
  results: [
    {
      requirementId: "REQ-PROOF-4",
      verdict: "PASS",
      expectedExit: 0,
      observedExit: 0,
      runner: { head: HEAD, replayUrl: REPLAY_URL },
    },
  ],
  ...overrides,
});

describe("PR 108 Pass 3 security review regressions", () => {
  it("MUST-1: prepareReplayInputs rejects invalid req IDs, extra/missing/duplicate records, wrong contract hash, and wrong ticket", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sdlc-p3-prep-"));
    try {
      const r4 = makeRecord("REQ-PROOF-4");
      const r5 = makeRecord("REQ-PROOF-5");
      const url4 = `https://github.com/${REPO}/blob/${MAIN}/108/r4.json`;
      const url5 = `https://github.com/${REPO}/blob/${MAIN}/108/r5.json`;

      // Invalid req ID must FAIL (never silently filter!)
      const invalidReq = await prepareReplayInputs(
        {
          repo: REPO,
          prNumber: 108,
          ticket: "JAM-359",
          contractHash: CONTRACT_HASH,
          recordsDir: dir,
          recordUrls: [url4],
          contractRequirements: ["REQ-PROOF-4", "not-valid-id"],
        },
        { downloadRecord: async () => r4 },
      );
      expect(invalidReq.ok).toBe(false);

      // Missing record for contract requirement -> FAIL
      const missing = await prepareReplayInputs(
        {
          repo: REPO,
          prNumber: 108,
          ticket: "JAM-359",
          contractHash: CONTRACT_HASH,
          recordsDir: dir,
          recordUrls: [url4],
          contractRequirements: ["REQ-PROOF-4", "REQ-PROOF-5"],
        },
        { downloadRecord: async () => r4 },
      );
      expect(missing.ok).toBe(false);

      // Extra record not in contract -> FAIL
      const extra = await prepareReplayInputs(
        {
          repo: REPO,
          prNumber: 108,
          ticket: "JAM-359",
          contractHash: CONTRACT_HASH,
          recordsDir: dir,
          recordUrls: [url4, url5],
          contractRequirements: ["REQ-PROOF-4"],
        },
        { downloadRecord: async (u) => (u === url4 ? r4 : r5) },
      );
      expect(extra.ok).toBe(false);

      // Duplicate record for same req -> FAIL
      const dup = await prepareReplayInputs(
        {
          repo: REPO,
          prNumber: 108,
          ticket: "JAM-359",
          contractHash: CONTRACT_HASH,
          recordsDir: dir,
          recordUrls: [url4, url5],
          contractRequirements: ["REQ-PROOF-4"],
        },
        { downloadRecord: async () => r4 },
      );
      expect(dup.ok).toBe(false);

      // Wrong contract hash -> FAIL
      const badHash = await prepareReplayInputs(
        {
          repo: REPO,
          prNumber: 108,
          ticket: "JAM-359",
          contractHash: CONTRACT_HASH,
          recordsDir: dir,
          recordUrls: [url4],
          contractRequirements: ["REQ-PROOF-4"],
        },
        { downloadRecord: async () => makeRecord("REQ-PROOF-4", { contractHash: "f".repeat(64) }) },
      );
      expect(badHash.ok).toBe(false);

      // Wrong ticket -> FAIL
      const badTicket = await prepareReplayInputs(
        {
          repo: REPO,
          prNumber: 108,
          ticket: "JAM-359",
          contractHash: CONTRACT_HASH,
          recordsDir: dir,
          recordUrls: [url4],
          contractRequirements: ["REQ-PROOF-4"],
        },
        { downloadRecord: async () => makeRecord("REQ-PROOF-4", { ticket: "JAM-999" }) },
      );
      expect(badTicket.ok).toBe(false);

      // Exact 1:1 match with valid ticket and contract hash -> PASS
      const good = await prepareReplayInputs(
        {
          repo: REPO,
          prNumber: 108,
          ticket: "JAM-359",
          contractHash: CONTRACT_HASH,
          recordsDir: dir,
          recordUrls: [url4],
          contractRequirements: ["REQ-PROOF-4"],
        },
        { downloadRecord: async () => r4 },
      );
      expect(good.ok).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("MUST-2: verifyReplayRun rejects duplicate req IDs and unknown verdicts; evaluateReplayGate evaluates verified manifest results and rejects local mismatch", async () => {
    const opts = {
      repo: REPO,
      prNumber: 108,
      headSha: HEAD,
      trustedRef: "refs/heads/main",
      workflowPath: WORKFLOW_PATH,
      jobNamePrefix: "replay",
      token: "t",
    };

    // Duplicate req IDs in manifest -> FAIL
    const dupRes = await verifyReplayRun(REPLAY_URL, opts, {
      fetch: baseApiFetch(),
      fetchManifest: async () =>
        validManifest({
          results: [
            { requirementId: "REQ-PROOF-4", verdict: "PASS", runner: { head: HEAD, replayUrl: REPLAY_URL } },
            { requirementId: "REQ-PROOF-4", verdict: "PASS", runner: { head: HEAD, replayUrl: REPLAY_URL } },
          ],
        }),
    });
    expect(dupRes.ok).toBe(false);

    // Unknown verdict -> FAIL
    const unknownVerdict = await verifyReplayRun(REPLAY_URL, opts, {
      fetch: baseApiFetch(),
      fetchManifest: async () =>
        validManifest({
          results: [
            { requirementId: "REQ-PROOF-4", verdict: "MAYBE", runner: { head: HEAD, replayUrl: REPLAY_URL } },
          ],
        }),
    });
    expect(unknownVerdict.ok).toBe(false);

    // Local forged replayResults differing from verified manifest -> FAIL
    const forgedLocal = await evaluateReplayGate(
      {
        repo: REPO,
        prNumber: 108,
        headSha: HEAD,
        requirements: ["REQ-PROOF-4", "REQ-FORGED-9"],
        replayUrl: REPLAY_URL,
        replayResults: [
          { requirementId: "REQ-PROOF-4", verdict: "PASS", expectedExit: 0, observedExit: 0 },
          { requirementId: "REQ-FORGED-9", verdict: "PASS", expectedExit: 0, observedExit: 0 },
        ],
        config: { ...DEFAULT_REPLAY_CONFIG, enabled: true },
        token: "t",
      },
      { fetch: baseApiFetch(), fetchManifest: async () => validManifest() },
    );
    expect(forgedLocal.status).toBe("fail");
  });

  it("NICE-1: fetchRunManifest paginates artifact list and enforces size cap before download", async () => {
    const pagesSeen = [];
    let downloaded = false;
    const res = await fetchRunManifest(
      REPO,
      RUN_ID,
      { token: "t" },
      {
        fetch: async (url) => {
          const u = new URL(String(url));
          if (u.pathname.endsWith("/artifacts")) {
            const page = Number(u.searchParams.get("page") || "1");
            pagesSeen.push(page);
            if (page === 1) {
              return {
                ok: true,
                status: 200,
                json: async () => ({
                  total_count: 2,
                  artifacts: [{ id: 1, name: "other", expired: false, size_in_bytes: 10 }],
                }),
              };
            }
            return {
              ok: true,
              status: 200,
              json: async () => ({
                total_count: 2,
                artifacts: [{ id: 42, name: "sdlc-proof-replay-manifest", expired: false, size_in_bytes: 120 }],
              }),
            };
          }
          downloaded = true;
          return {
            ok: true,
            status: 200,
            arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
          };
        },
        extractZipJson: () => validManifest(),
      },
    );
    expect(pagesSeen.length).toBeGreaterThanOrEqual(2);
    expect(downloaded).toBe(true);
    expect(res.ok).toBe(true);

    // Oversized artifact rejected BEFORE download
    let oversizeDownloaded = false;
    await expect(
      fetchRunManifest(
        REPO,
        RUN_ID,
        { token: "t" },
        {
          fetch: async (url) => {
            if (String(url).includes("/artifacts")) {
              return {
                ok: true,
                status: 200,
                json: async () => ({
                  total_count: 1,
                  artifacts: [
                    { id: 99, name: "sdlc-proof-replay-manifest", expired: false, size_in_bytes: 500 * 1024 * 1024 },
                  ],
                }),
              };
            }
            oversizeDownloaded = true;
            return { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(0) };
          },
          extractZipJson: () => validManifest(),
        },
      ),
    ).rejects.toThrow(/size/i);
    expect(oversizeDownloaded).toBe(false);
  });

  it("NICE-3: verifyReplayRun requires prNumber (no optional inference)", async () => {
    const res = await verifyReplayRun(
      REPLAY_URL,
      {
        repo: REPO,
        headSha: HEAD,
        trustedRef: "refs/heads/main",
        workflowPath: WORKFLOW_PATH,
        jobNamePrefix: "replay",
        token: "t",
      },
      { fetch: baseApiFetch(), fetchManifest: async () => validManifest() },
    );
    expect(res.ok).toBe(false);
    expect(res.message).toMatch(/PR number/i);
  });

  it("NICE-4: evaluateReplayGate re-checks signal and stdoutDigest for EXCUSED", async () => {
    const res = await evaluateReplayGate(
      {
        repo: REPO,
        prNumber: 108,
        headSha: HEAD,
        requirements: ["REQ-PROOF-4"],
        replayUrl: REPLAY_URL,
        config: { ...DEFAULT_REPLAY_CONFIG, enabled: true },
        token: "t",
      },
      {
        fetch: baseApiFetch(),
        fetchManifest: async () =>
          validManifest({
            results: [
              {
                requirementId: "REQ-PROOF-4",
                verdict: "EXCUSED",
                expectedExit: 0,
                observedExit: 1,
                signal: null,
                observedStdoutDigest: "sha256:" + "1".repeat(64),
                mainComparison: {
                  ran: true,
                  failedOnMain: true,
                  truncated: false,
                  error: false,
                  exitCode: 1,
                  signal: "SIGTERM",
                  stdoutDigest: "sha256:" + "2".repeat(64),
                },
                runner: { head: HEAD, replayUrl: REPLAY_URL },
              },
            ],
          }),
      },
    );
    expect(res.status).toBe("fail");
    expect(res.message).toMatch(/signal|stdoutDigest/i);
  });
});
