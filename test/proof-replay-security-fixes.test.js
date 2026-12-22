// @ts-check
// Regression tests for PR 108 security review (/tmp/review-pr108.md).
// One dedicated test per finding: MUST-1..6 and NICE-1, 3, 4, 5, 8.
import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { generateKeyPair, issueCert } from "../src/lib/attest.js";
import { evaluateResult, recorderKey, signRecord } from "../src/lib/proof-record.js";
import {
  buildCleanEnv,
  buildDockerReplayArgs,
  replayRecord,
  replayRecords,
  SAFE_PATH,
  validateDockerReplayArgs,
} from "../src/lib/proof-replay-runner.js";
import {
  DEFAULT_REPLAY_CONFIG,
  evaluateReplayGate,
  loadReplayConfig,
  verifyReplayRun,
} from "../src/lib/proof-replay-verify.js";
import {
  resolveReplayJobUrl,
  resolveReplayTarget,
} from "../src/lib/proof-replay-event.js";
import { renderProofArtifact } from "../src/lib/proof-layout.js";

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

function makeRecord(overrides = {}) {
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
      result: evaluateResult(
        { exitCode: 0, stdout: "ok\n", stderr: "", signal: null },
        overrides.expectStdout !== undefined ? { stdout: overrides.expectStdout } : {},
      ),
      cert,
    },
    key,
  );
}

describe("PR 108 security review regressions", () => {
  it("MUST-1: rejects forged workflow_dispatch, checks head_branch/trustedRef and job.name, and binds PR head via verified target instead of run.head_sha", async () => {
    // workflow_dispatch must be dropped from allowedEvents
    expect(DEFAULT_REPLAY_CONFIG.allowedEvents).toEqual(["workflow_run"]);

    // Forged workflow_run from non-main branch must be rejected
    const badBranch = await verifyReplayRun(
      REPLAY_URL,
      { repo: REPO, prNumber: 108, headSha: HEAD, trustedRef: "refs/heads/main", workflowPath: WORKFLOW_PATH, jobNamePrefix: "replay", token: "t" },
      {
        fetch: async (url) => {
          if (String(url).includes("/actions/runs/")) {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                id: Number(RUN_ID),
                path: WORKFLOW_PATH,
                event: "workflow_run",
                head_branch: "evil-pr-branch",
                head_sha: MAIN,
                repository: { full_name: REPO },
                status: "completed",
                conclusion: "success",
              }),
            };
          }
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
        },
      },
    );
    expect(badBranch.ok).toBe(false);
    expect(badBranch.message).toMatch(/branch|trustedRef/i);

    // Genuine workflow_run on main (where run.head_sha is MAIN, NOT PR HEAD) succeeds when manifestHeadSha matches PR head
    const genuine = await verifyReplayRun(
      REPLAY_URL,
      {
        repo: REPO,
        prNumber: 108,
        headSha: HEAD,
        trustedRef: "refs/heads/main",
        workflowPath: WORKFLOW_PATH,
        jobNamePrefix: "replay",
        token: "t",
      },
      {
        fetchManifest: async () => ({
          v: 1,
          ok: true,
          pr: 108,
          head: HEAD,
          replayUrl: REPLAY_URL,
          count: 1,
          results: [{ requirementId: "REQ-PROOF-4", verdict: "PASS", runner: { head: HEAD, replayUrl: REPLAY_URL } }],
        }),
        fetch: async (url) => {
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
        },
      },
    );
    expect(genuine.ok).toBe(true);

    // Wrong job.name rejected
    const badJob = await verifyReplayRun(
      REPLAY_URL,
      {
        repo: REPO,
        prNumber: 108,
        headSha: HEAD,
        trustedRef: "refs/heads/main",
        workflowPath: WORKFLOW_PATH,
        jobNamePrefix: "replay",
        token: "t",
      },
      {
        fetchManifest: async () => ({
          v: 1,
          ok: true,
          pr: 108,
          head: HEAD,
          replayUrl: REPLAY_URL,
          count: 1,
          results: [{ requirementId: "REQ-PROOF-4", verdict: "PASS", runner: { head: HEAD, replayUrl: REPLAY_URL } }],
        }),
        fetch: async (url) => {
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
          return {
            ok: true,
            status: 200,
            json: async () => ({
              id: Number(JOB_ID),
              run_id: Number(RUN_ID),
              name: "forged-job",
              status: "completed",
              conclusion: "success",
            }),
          };
        },
      },
    );
    expect(badJob.ok).toBe(false);
    expect(badJob.message).toMatch(/job name/i);

    // workflow_dispatch rejected by resolveReplayTarget
    const dispatch = await resolveReplayTarget({
      eventName: "workflow_dispatch",
      event: { inputs: { pr_number: 108, expected_head_sha: HEAD } },
      repo: REPO,
    });
    expect(dispatch.ok).toBe(false);
  });

  it("MUST-2: fails closed on zero records in replayRecords and zero requirements in evaluateReplayGate", async () => {
    const emptyReplay = await replayRecords([], {
      anchor: ca.publicB64,
      at: NOW,
      repo: REPO,
      head: HEAD,
      image: IMAGE,
      headDir: "/work/head",
    });
    expect(emptyReplay.ok).toBe(false);

    const emptyGate = await evaluateReplayGate(
      {
        repo: REPO,
        headSha: HEAD,
        requirements: [],
        replayUrl: REPLAY_URL,
        replayResults: [],
        config: { ...DEFAULT_REPLAY_CONFIG, enabled: true },
        token: "t",
      },
      { fetch: async () => { throw new Error("should fail before API call"); } },
    );
    expect(emptyGate.status).toBe("fail");
  });

  it("MUST-3: loadReplayConfig fails closed on non-ENOENT errors and validates every field without blind spread", async () => {
    // ENOENT falls back to default-off
    const missing = await loadReplayConfig(async () => {
      const err = Object.assign(new Error("missing"), { code: "ENOENT" });
      throw err;
    });
    expect(missing.enabled).toBe(false);

    // Permission / transient error must THROW (fail closed)
    await expect(
      loadReplayConfig(async () => {
        const err = Object.assign(new Error("EACCES"), { code: "EACCES" });
        throw err;
      }),
    ).rejects.toThrow();

    // Unknown field / bad workflowPath / bad trustedRef / workflow_dispatch in allowedEvents must THROW
    await expect(
      loadReplayConfig(async () =>
        JSON.stringify({ v: 1, enabled: true, extraEvilKey: true }),
      ),
    ).rejects.toThrow();

    await expect(
      loadReplayConfig(async () =>
        JSON.stringify({
          v: 1,
          enabled: true,
          workflowPath: "not-a-workflow.sh",
          trustedRef: "refs/heads/main",
          allowedEvents: ["workflow_run"],
          jobNamePrefix: "replay",
        }),
      ),
    ).rejects.toThrow();

    await expect(
      loadReplayConfig(async () =>
        JSON.stringify({
          v: 1,
          enabled: true,
          workflowPath: WORKFLOW_PATH,
          trustedRef: "refs/heads/main",
          allowedEvents: ["workflow_dispatch"],
          jobNamePrefix: "replay",
        }),
      ),
    ).rejects.toThrow();
  });

  it("MUST-4: EXCUSED only when base completed without truncation/error and failed with the SAME exit code and stdout digest", async () => {
    const record = makeRecord({ expectStdout: "ok\n" });

    // Truncated base run -> FAIL (NOT EXCUSED)
    const trunc = await replayRecord(
      record,
      { anchor: ca.publicB64, at: NOW, repo: REPO, head: HEAD, image: IMAGE, headDir: "/h", baseDir: "/b" },
      {
        runCommand: async (_argv, opts) =>
          opts.cwd === "/h"
            ? { exitCode: 1, signal: null, stdout: "err", stderr: "", truncated: false, error: false }
            : { exitCode: 1, signal: null, stdout: "huge", stderr: "", truncated: true, error: false },
      },
    );
    expect(trunc.verdict).toBe("FAIL");

    // Different exit code on base -> FAIL (NOT EXCUSED)
    const diffExit = await replayRecord(
      record,
      { anchor: ca.publicB64, at: NOW, repo: REPO, head: HEAD, image: IMAGE, headDir: "/h", baseDir: "/b" },
      {
        runCommand: async (_argv, opts) =>
          opts.cwd === "/h"
            ? { exitCode: 1, signal: null, stdout: "err", stderr: "", truncated: false, error: false }
            : { exitCode: 2, signal: null, stdout: "err", stderr: "", truncated: false, error: false },
      },
    );
    expect(diffExit.verdict).toBe("FAIL");

    // Same exit code + different stdout digest -> FAIL (NOT EXCUSED)
    const diffStdout = await replayRecord(
      record,
      { anchor: ca.publicB64, at: NOW, repo: REPO, head: HEAD, image: IMAGE, headDir: "/h", baseDir: "/b" },
      {
        runCommand: async (_argv, opts) =>
          opts.cwd === "/h"
            ? { exitCode: 1, signal: null, stdout: "err-a", stderr: "", truncated: false, error: false }
            : { exitCode: 1, signal: null, stdout: "err-b", stderr: "", truncated: false, error: false },
      },
    );
    expect(diffStdout.verdict).toBe("FAIL");

    // Exact same exit code + signal + stdout digest + no truncation/error -> EXCUSED
    const matched = await replayRecord(
      record,
      { anchor: ca.publicB64, at: NOW, repo: REPO, head: HEAD, image: IMAGE, headDir: "/h", baseDir: "/b" },
      {
        runCommand: async () => ({
          exitCode: 1,
          signal: null,
          stdout: "same-err",
          stderr: "",
          truncated: false,
          error: false,
        }),
      },
    );
    expect(matched.verdict).toBe("EXCUSED");
  });

  it("MUST-5: validateDockerReplayArgs rejects duplicate flags, =forms, dangerous flags, any root user form, and mismatched image", () => {
    const valid = () =>
      buildDockerReplayArgs({
        image: IMAGE,
        sourceDir: "/work/pr-head",
        argv: ["node", "-e", "process.exit(0)"],
        containerName: "sdlc-replay-fixed",
      });

    // Duplicate --network
    const dupNet = [...valid()];
    dupNet.splice(4, 0, "--network", "none");
    expect(() => validateDockerReplayArgs(dupNet, IMAGE)).toThrow(/duplicate/i);

    // --network=host (=form)
    const eqForm = [...valid()];
    eqForm.splice(4, 0, "--network=host");
    expect(() => validateDockerReplayArgs(eqForm, IMAGE)).toThrow();

    // Dangerous privilege/namespace flags
    for (const flag of ["--privileged", "--cap-add", "--device", "--pid", "--ipc", "--uts", "--cgroupns", "--userns"]) {
      const bad = [...valid()];
      bad.splice(4, 0, flag, "host");
      expect(() => validateDockerReplayArgs(bad, IMAGE), flag).toThrow();
    }

    // Partial root user forms
    for (const rootUser of ["0", "root", "0:0", "0:1000", "root:root", "+0", "00", "1000:0", "nobody"]) {
      const bad = [...valid()];
      bad[bad.indexOf("--user") + 1] = rootUser;
      expect(() => validateDockerReplayArgs(bad, IMAGE), rootUser).toThrow(/user/i);
    }

    // Wrong image digest or tag
    const wrongImg = [...valid()];
    const imgIdx = wrongImg.indexOf("--entrypoint") + 2;
    wrongImg[imgIdx] = "ghcr.io/jamesmillerblog/agent-tools/sdlc:latest";
    expect(() => validateDockerReplayArgs(wrongImg, IMAGE)).toThrow(/image/i);
  });

  it("MUST-6: awaits docker rm -f on timeout, overflow/truncation, and thrown errors", async () => {
    const record = makeRecord();

    for (const mode of ["timeout", "truncated", "throw"]) {
      const removed = [];
      const res = await replayRecord(
        record,
        {
          anchor: ca.publicB64,
          at: NOW,
          repo: REPO,
          head: HEAD,
          image: IMAGE,
          headDir: "/work/head",
          timeoutMs: 50,
        },
        {
          dockerRunner: async (args) => {
            const name = args[args.indexOf("--name") + 1];
            if (mode === "throw") {
              removed.push({ started: name });
              throw new Error("boom");
            }
            removed.push({ started: name });
            return {
              exitCode: mode === "timeout" ? 137 : 0,
              signal: mode === "timeout" ? "SIGKILL" : null,
              stdout: "",
              stderr: "",
              truncated: true,
              error: mode === "timeout",
            };
          },
          dockerRemove: async (name) => {
            removed.push({ removed: name });
          },
        },
      );
      expect(res.verdict, mode).toBe("FAIL");
      expect(removed.some((e) => e.removed && e.removed === removed[0].started), mode).toBe(true);
    }
  });

  it("NICE-1: buildCleanEnv always uses SAFE_PATH and never forwards host PATH", () => {
    const clean = buildCleanEnv({ PATH: "/evil/host/bin:/usr/bin" });
    expect(clean.PATH).toBe(SAFE_PATH);
    expect(clean.PATH).not.toContain("/evil/host/bin");
  });

  it("NICE-3: rejects CR/LF in baseRef/url and escapes non-integer mainComparison.exitCode in artifacts", async () => {
    const badRef = await resolveReplayTarget(
      {
        eventName: "workflow_run",
        event: {
          workflow_run: {
            event: "pull_request",
            head_sha: HEAD,
            head_repository: { full_name: REPO },
            path: ".github/workflows/self-gate.yml",
            name: "sdlc",
            pull_requests: [{ number: 108 }],
          },
        },
        repo: REPO,
        expectedWorkflowPath: ".github/workflows/self-gate.yml",
        expectedWorkflowName: "sdlc",
        token: "t",
      },
      {
        fetch: async () => ({
          ok: true,
          status: 200,
          json: async () => ({
            number: 108,
            head: { sha: HEAD, repo: { full_name: REPO } },
            base: { sha: MAIN, ref: "main\ninjected=1" },
          }),
        }),
      },
    );
    expect(badRef.ok).toBe(false);

    const md = renderProofArtifact(
      {
        ...makeRecord(),
        presentation: {
          evidence: ["ok"],
          whyItProves: "ok",
          notCovered: "none",
          sources: [{ path: "src/a.js", start: 1, end: 2 }],
          media: [],
          visual: false,
          expectedFail: false,
        },
      },
      {
        repo: REPO,
        head: HEAD,
        recordUrl: `https://github.com/${REPO}/blob/${MAIN}/1/rec.json`,
        replayUrl: REPLAY_URL,
        replayVerdict: "EXCUSED",
        replayResult: {
          verdict: "EXCUSED",
          mainComparison: { ran: true, exitCode: "1)\n<script>alert(1)</script>" },
        },
      },
    );
    expect(md).not.toContain("<script>");

    const renderScript = await readFile(join(process.cwd(), "bin/render-proof-artifacts.mjs"), "utf8");
    expect(renderScript).not.toContain("replayResult?.runner?.replayUrl");
  });

  it("NICE-4: replayRecord passes a neutral trusted cwd (never headDir) to dockerRunner", async () => {
    const record = makeRecord();
    let seenCwd = "";
    await replayRecord(
      record,
      { anchor: ca.publicB64, at: NOW, repo: REPO, head: HEAD, image: IMAGE, headDir: "/work/pr-head-untrusted" },
      {
        dockerRunner: async (_args, opts) => {
          seenCwd = opts.cwd;
          return { exitCode: 0, signal: null, stdout: "ok\n", stderr: "", truncated: false, error: false };
        },
      },
    );
    expect(seenCwd).not.toBe("/work/pr-head-untrusted");
  });

  it("NICE-5: workflow template defines concurrency group per PR and pins base-tools to github.sha", async () => {
    const wfText = await readFile(join(process.cwd(), "patches/proof-replay/proof-replay.yml.txt"), "utf8");
    expect(wfText).toContain("concurrency:");
    expect(wfText).toContain("ref: ${{ github.sha }}");
    expect(wfText).not.toContain("workflow_dispatch:");
  });

  it("NICE-8: resolveReplayJobUrl paginates /actions/runs/{run_id}/jobs across multiple pages", async () => {
    const seenPages = [];
    const res = await resolveReplayJobUrl(
      {
        repo: REPO,
        runId: RUN_ID,
        jobName: "replay",
        stepName: "Replay recorded proofs",
        token: "t",
      },
      {
        fetch: async (url) => {
          const u = new URL(String(url));
          const page = Number(u.searchParams.get("page") || "1");
          seenPages.push(page);
          if (page === 1) {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                total_count: 2,
                jobs: [{ id: 1, name: "other-job", html_url: "https://github.com/x", steps: [] }],
              }),
            };
          }
          return {
            ok: true,
            status: 200,
            json: async () => ({
              total_count: 2,
              jobs: [
                {
                  id: 777,
                  name: "replay",
                  html_url: `https://github.com/${REPO}/actions/runs/${RUN_ID}/job/777`,
                  steps: [{ name: "Replay recorded proofs", number: 7 }],
                },
              ],
            }),
          };
        },
      },
    );
    expect(seenPages.length).toBeGreaterThanOrEqual(2);
    expect(res).toEqual({
      ok: true,
      url: `https://github.com/${REPO}/actions/runs/${RUN_ID}/job/777#step:7:1`,
      jobId: "777",
      stepNumber: 7,
    });
  });
});
