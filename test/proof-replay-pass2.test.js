// @ts-check
// Regression tests for PR 108 Pass 2 security review (/tmp/review-pr108-pass2.md).
// One test per item: MUST-1, MUST-2, NICE-1, NICE-2, NICE-3, NICE-4.
import { describe, expect, it } from "vitest";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateKeyPair, issueCert } from "../src/lib/attest.js";
import { evaluateResult, recorderKey, signRecord } from "../src/lib/proof-record.js";
import {
  buildDockerReplayArgs,
  defaultDockerRunner,
  validateDockerReplayArgs,
} from "../src/lib/proof-replay-runner.js";
import {
  DEFAULT_REPLAY_CONFIG,
  evaluateReplayGate,
  loadReplayConfig,
  verifyReplayRun,
} from "../src/lib/proof-replay-verify.js";
import { prepareReplayInputs } from "../src/lib/proof-replay-prepare.js";

const NOW = 1800000000000;
const REPO = "JamesMillerBlog/agent-tools";
const HEAD = "a".repeat(40);
const MAIN = "b".repeat(40);
const IMAGE = `sha256:${"c".repeat(64)}`;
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

function makeRecord() {
  return signRecord(
    {
      v: 1,
      requirement: { id: "REQ-PROOF-4", text: "Trusted CI replays every check in isolation." },
      claim: "Fixture check exits 0",
      repo: REPO,
      head: HEAD,
      image: IMAGE,
      createdAt: NOW,
      command: { argv: ["node", "-e", "process.stdout.write('ok' + String.fromCharCode(10))"], cwd: "." },
      result: evaluateResult({ exitCode: 0, stdout: "ok\n", stderr: "", signal: null }),
      cert,
    },
    key,
  );
}

function baseApiFetch(run = {}, job = {}) {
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
          ...run,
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
          ...job,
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
      runner: { head: HEAD, replayUrl: REPLAY_URL },
    },
  ],
  ...overrides,
});

describe("PR 108 Pass 2 security review regressions", () => {
  it("MUST-1: binds run to live PR head via GitHub run artifact manifest and rejects missing artifact/field, wrong head/pr, ok:false, or tampered per-REQ url", async () => {
    const opts = {
      repo: REPO,
      prNumber: 108,
      headSha: HEAD,
      trustedRef: "refs/heads/main",
      workflowPath: WORKFLOW_PATH,
      jobNamePrefix: "replay",
      token: "t",
    };

    // Valid manifest from run artifact -> PASS
    const ok = await verifyReplayRun(REPLAY_URL, opts, {
      fetch: baseApiFetch(),
      fetchManifest: async () => validManifest(),
    });
    expect(ok.ok).toBe(true);

    // Missing artifact -> FAIL
    const missingArtifact = await verifyReplayRun(REPLAY_URL, opts, {
      fetch: baseApiFetch(),
      fetchManifest: async () => {
        throw new Error("artifact not found");
      },
    });
    expect(missingArtifact.ok).toBe(false);

    // Missing field (no pr) -> FAIL
    const missingField = await verifyReplayRun(REPLAY_URL, opts, {
      fetch: baseApiFetch(),
      fetchManifest: async () => {
        const m = validManifest();
        delete m.pr;
        return m;
      },
    });
    expect(missingField.ok).toBe(false);

    // Wrong head -> FAIL
    const wrongHead = await verifyReplayRun(REPLAY_URL, opts, {
      fetch: baseApiFetch(),
      fetchManifest: async () => validManifest({ head: "f".repeat(40) }),
    });
    expect(wrongHead.ok).toBe(false);

    // Wrong PR number -> FAIL
    const wrongPr = await verifyReplayRun(REPLAY_URL, opts, {
      fetch: baseApiFetch(),
      fetchManifest: async () => validManifest({ pr: 999 }),
    });
    expect(wrongPr.ok).toBe(false);

    // ok: false -> FAIL
    const notOk = await verifyReplayRun(REPLAY_URL, opts, {
      fetch: baseApiFetch(),
      fetchManifest: async () => validManifest({ ok: false }),
    });
    expect(notOk.ok).toBe(false);

    // Tampered per-REQ url -> FAIL
    const tamperedReqUrl = await verifyReplayRun(REPLAY_URL, opts, {
      fetch: baseApiFetch(),
      fetchManifest: async () =>
        validManifest({
          results: [
            {
              requirementId: "REQ-PROOF-4",
              verdict: "PASS",
              runner: { head: HEAD, replayUrl: `https://github.com/${REPO}/actions/runs/999/job/888#step:1:1` },
            },
          ],
        }),
    });
    expect(tamperedReqUrl.ok).toBe(false);
  });

  it("MUST-2: exact-matches --mount and --tmpfs values, rejecting comma injection and tampered tmpfs", () => {
    const valid = () =>
      buildDockerReplayArgs({
        image: IMAGE,
        sourceDir: "/work/pr-head",
        argv: ["node", "-e", "process.exit(0)"],
        containerName: "sdlc-replay-exact",
      });

    // Comma injection attacks in --mount
    for (const badMount of [
      "type=bind,src=/host/secret,dst=/etc,rw,dst=/work/repo,readonly",
      "type=bind,src=/var/run,dst=/run,rw,dst=/work/repo,readonly",
      "type=bind,src=/work/pr-head,bind-propagation=shared,dst=/work/repo,readonly",
      "type=bind,src=/work/pr-head,dst=/work/repo,readonly,extra=1",
    ]) {
      const args = [...valid()];
      args[args.indexOf("--mount") + 1] = badMount;
      expect(() => validateDockerReplayArgs(args, IMAGE), badMount).toThrow(/mount/i);
    }

    // Tampered --tmpfs values
    for (const badTmpfs of [
      "/work/repo:rw,exec,suid,dev,size=99g",
      "/etc:rw,exec,suid,dev",
      "/tmp:rw,exec,nosuid,nodev,size=128m,mode=1777",
      "/tmp:rw,nosuid,nodev,size=256m,mode=1777",
    ]) {
      const args = [...valid()];
      args[args.indexOf("--tmpfs") + 1] = badTmpfs;
      expect(() => validateDockerReplayArgs(args, IMAGE), badTmpfs).toThrow(/tmpfs/i);
    }
  });

  it("NICE-1: prepareReplayInputs populates recordsDir and reqs end-to-end and fails closed on zero records or zero reqs", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sdlc-replay-prep-"));
    try {
      const rec = makeRecord();
      const contractResult = {
        repo: REPO,
        ticket: "JAM-359",
        hash: "d".repeat(64),
        approvedAt: "2026-12-21T00:00:00.000Z",
        requirements: [
          { id: "REQ-PROOF-4", claim: "Trusted CI replays every check in isolation.", check: rec.command.argv },
        ],
      };
      const boundRec = signRecord(
        {
          v: 1,
          requirement: rec.requirement,
          claim: rec.claim,
          repo: rec.repo,
          head: rec.head,
          image: rec.image,
          createdAt: rec.createdAt,
          command: rec.command,
          result: rec.result,
          contract: { ticket: "JAM-359", hash: "d".repeat(64), approvedAt: "2026-12-21T00:00:00.000Z" },
          cert,
        },
        key,
      );
      const happy = await prepareReplayInputs(
        {
          repo: REPO,
          contractResult,
          recordsDir: dir,
          recordUrls: [`https://github.com/${REPO}/blob/${MAIN}/108/REQ-PROOF-4.json`],
          headSha: HEAD,
        },
        {
          downloadRecord: async () => boundRec,
        },
      );
      expect(happy.ok).toBe(true);
      expect(happy.reqs).toEqual(["REQ-PROOF-4"]);
      const files = await readdir(dir);
      expect(files.filter((f) => f.endsWith(".json"))).toHaveLength(1);

      // Zero records -> fail closed
      const zeroRecs = await prepareReplayInputs(
        {
          repo: REPO,
          contractResult,
          recordsDir: join(dir, "empty-rec"),
          recordUrls: [],
          headSha: HEAD,
        },
        { downloadRecord: async () => boundRec },
      );
      expect(zeroRecs.ok).toBe(false);

      // Zero reqs -> throws via bindRecordsToContract
      await expect(
        prepareReplayInputs(
          {
            repo: REPO,
            contractResult: { ...contractResult, requirements: [] },
            recordsDir: join(dir, "empty-req"),
            recordUrls: [`https://github.com/${REPO}/blob/${MAIN}/108/REQ-PROOF-4.json`],
            headSha: HEAD,
          },
          { downloadRecord: async () => boundRec },
        ),
      ).rejects.toThrow();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("NICE-2: loadReplayConfig fails closed on ENOENT when requireConfig is true", async () => {
    await expect(
      loadReplayConfig(
        async () => {
          throw Object.assign(new Error("missing"), { code: "ENOENT" });
        },
        { requireConfig: true },
      ),
    ).rejects.toThrow();
  });

  it("NICE-3: evaluateReplayGate re-checks mainComparison truncated, error, and exitCode for EXCUSED", async () => {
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
                mainComparison: {
                  ran: true,
                  failedOnMain: true,
                  truncated: true,
                  error: false,
                  exitCode: 2,
                },
                runner: { head: HEAD, replayUrl: REPLAY_URL },
              },
            ],
          }),
      },
    );
    expect(res.status).toBe("fail");
  });

  it("NICE-4: defaultDockerRunner passes neutral cwd and awaits docker rm -f on timeout, overflow, and thrown error", async () => {
    const args = buildDockerReplayArgs({
      image: IMAGE,
      sourceDir: "/work/pr-head",
      argv: ["node", "-e", "process.exit(0)"],
      containerName: "sdlc-replay-direct-1",
    });

    for (const mode of ["timeout", "truncated", "throw"]) {
      const events = [];
      let threw = false;
      try {
        await defaultDockerRunner(args, {
          cwd: tmpdir(),
          timeoutMs: mode === "timeout" ? 20 : 5000,
          dockerRemove: async (name) => {
            events.push(`rm:${name}`);
          },
          runCmd: async (argv, opts) => {
            events.push(`cwd:${opts.cwd}`);
            events.push(`cmd:${argv[0]}`);
            if (mode === "timeout") {
              await new Promise((r) => setTimeout(r, 60));
              return { exitCode: 137, signal: "SIGKILL", stdout: "", stderr: "", truncated: true, error: true };
            }
            if (mode === "throw") throw new Error("spawn boom");
            return { exitCode: 0, signal: null, stdout: "x", stderr: "", truncated: true, error: false };
          },
        });
      } catch {
        threw = true;
      }
      if (mode === "throw") expect(threw).toBe(true);
      expect(events, mode).toContain(`cwd:${tmpdir()}`);
      expect(events, mode).toContain("cmd:docker");
      expect(events, mode).toContain("rm:sdlc-replay-direct-1");
    }
  });
});
