// @ts-check
import { describe, expect, it } from "vitest";
import {
  DEFAULT_REPLAY_CONFIG,
  evaluateReplayGate,
  parseReplayUrl,
  verifyReplayRun,
} from "../src/lib/proof-replay-verify.js";

const REPO = "JamesMillerBlog/agent-tools";
const HEAD = "a".repeat(40);
const RUN_ID = "12345";
const JOB_ID = "67890";
const REPLAY_URL = `https://github.com/${REPO}/actions/runs/${RUN_ID}/job/${JOB_ID}#step:5:1`;
const WORKFLOW_PATH = ".github/workflows/proof-replay.yml";

function mockFetch({ run = {}, job = {}, runStatus = 200, jobStatus = 200 } = {}) {
  const calls = [];
  return {
    calls,
    fetch: async (url) => {
      calls.push(String(url));
      if (String(url).includes(`/actions/runs/${RUN_ID}`)) {
        return {
          ok: runStatus >= 200 && runStatus < 300,
          status: runStatus,
          json: async () => ({
            id: Number(RUN_ID),
            path: WORKFLOW_PATH,
            event: "workflow_run",
            head_branch: "main",
            head_sha: "b".repeat(40),
            repository: { full_name: REPO },
            status: "completed",
            conclusion: "success",
            ...run,
          }),
        };
      }
      if (String(url).includes(`/actions/jobs/${JOB_ID}`)) {
        return {
          ok: jobStatus >= 200 && jobStatus < 300,
          status: jobStatus,
          json: async () => ({
            id: Number(JOB_ID),
            run_id: Number(RUN_ID),
            name: "replay",
            status: "completed",
            conclusion: "success",
            html_url: `https://github.com/${REPO}/actions/runs/${RUN_ID}/job/${JOB_ID}`,
            ...job,
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    },
  };
}

describe("parseReplayUrl", () => {
  it("parses valid GitHub Actions job URL with optional step fragment", () => {
    expect(parseReplayUrl(REPLAY_URL)).toEqual({
      repo: REPO,
      runId: RUN_ID,
      jobId: JOB_ID,
      step: "5",
      canonicalUrl: `https://github.com/${REPO}/actions/runs/${RUN_ID}/job/${JOB_ID}`,
    });
  });

  it("rejects non-HTTPS, query strings, userinfo, wrong host, or missing job ID", () => {
    expect(parseReplayUrl(`http://github.com/${REPO}/actions/runs/1/job/2`)).toBeNull();
    expect(parseReplayUrl(`https://evil.test/${REPO}/actions/runs/1/job/2`)).toBeNull();
    expect(parseReplayUrl(`https://github.com/${REPO}/actions/runs/1/job/2?x=1`)).toBeNull();
    expect(parseReplayUrl(`https://user@github.com/${REPO}/actions/runs/1/job/2`)).toBeNull();
    expect(parseReplayUrl(`https://github.com/${REPO}/actions/runs/1`)).toBeNull();
    expect(parseReplayUrl("PENDING")).toBeNull();
  });
});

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

describe("verifyReplayRun", () => {
  const baseOpts = () => ({
    repo: REPO,
    prNumber: 108,
    headSha: HEAD,
    trustedRef: "refs/heads/main",
    workflowPath: WORKFLOW_PATH,
    jobNamePrefix: "replay",
    allowedEvents: ["workflow_run"],
    token: "fake-token",
  });

  it("accepts a verified run from the trusted repo, head, workflow, event and successful job", async () => {
    const api = mockFetch();
    const res = await verifyReplayRun(REPLAY_URL, baseOpts(), {
      fetch: api.fetch,
      fetchManifest: async () => validManifest(),
    });
    expect(res.ok).toBe(true);
    expect(res.runId).toBe(RUN_ID);
    expect(res.jobId).toBe(JOB_ID);
  });

  it("rejects replay URL from another repo", async () => {
    const api = mockFetch();
    const otherUrl = `https://github.com/other/repo/actions/runs/${RUN_ID}/job/${JOB_ID}`;
    const res = await verifyReplayRun(otherUrl, baseOpts(), { fetch: api.fetch });
    expect(res.ok).toBe(false);
    expect(res.message).toMatch(/repo/i);
  });

  it("rejects replay URL when manifest head SHA differs from PR head", async () => {
    const api = mockFetch();
    const res = await verifyReplayRun(REPLAY_URL, baseOpts(), {
      fetch: api.fetch,
      fetchManifest: async () => validManifest({ head: "f".repeat(40) }),
    });
    expect(res.ok).toBe(false);
    expect(res.message).toMatch(/head/i);
  });

  it("rejects replay URL when run was created by a different workflow file path", async () => {
    const api = mockFetch({ run: { path: ".github/workflows/untrusted.yml" } });
    const res = await verifyReplayRun(REPLAY_URL, baseOpts(), { fetch: api.fetch });
    expect(res.ok).toBe(false);
    expect(res.message).toMatch(/workflow/i);
  });

  it("rejects replay URL when run event is not allowed", async () => {
    const api = mockFetch({ run: { event: "pull_request" } });
    const res = await verifyReplayRun(REPLAY_URL, baseOpts(), { fetch: api.fetch });
    expect(res.ok).toBe(false);
    expect(res.message).toMatch(/event/i);
  });

  it("rejects replay URL when job belongs to a different run", async () => {
    const api = mockFetch({ job: { run_id: 99999 } });
    const res = await verifyReplayRun(REPLAY_URL, baseOpts(), { fetch: api.fetch });
    expect(res.ok).toBe(false);
    expect(res.message).toMatch(/run/i);
  });

  it("rejects replay URL when job conclusion is not success", async () => {
    for (const conclusion of ["failure", "cancelled", "skipped", "neutral", null]) {
      const api = mockFetch({ job: { conclusion } });
      const res = await verifyReplayRun(REPLAY_URL, baseOpts(), { fetch: api.fetch });
      expect(res.ok).toBe(false);
      expect(res.message).toMatch(/conclusion|success/i);
    }
  });
});

describe("evaluateReplayGate", () => {
  const baseInput = (overrides = {}) => ({
    repo: REPO,
    prNumber: 108,
    headSha: HEAD,
    requirements: ["REQ-PROOF-4"],
    replayUrl: REPLAY_URL,
    replayResults: [
      {
        requirementId: "REQ-PROOF-4",
        verdict: "PASS",
        expectedExit: 0,
        observedExit: 0,
      },
    ],
    records: [{ requirement: { id: "REQ-PROOF-4" }, replay: "PASS" }],
    config: { ...DEFAULT_REPLAY_CONFIG, enabled: true },
    token: "fake-token",
    ...overrides,
  });

  const manifestDep = () => ({ fetchManifest: async () => validManifest() });

  it("skips enforcement when config switch is disabled (default) even if replay is PENDING", async () => {
    expect(DEFAULT_REPLAY_CONFIG.enabled).toBe(false);
    const res = await evaluateReplayGate(
      baseInput({
        config: { ...DEFAULT_REPLAY_CONFIG, enabled: false },
        replayUrl: undefined,
        replayResults: [],
        records: [{ requirement: { id: "REQ-PROOF-4" }, replay: "PENDING" }],
      }),
      { fetch: async () => { throw new Error("should not call API when disabled"); } },
    );
    expect(res.status).toBe("skip");
    expect(res.message).toMatch(/disabled/i);
  });

  it("fails closed when enabled and any record still shows replay PENDING", async () => {
    const api = mockFetch();
    const res = await evaluateReplayGate(
      baseInput({
        records: [{ requirement: { id: "REQ-PROOF-4" }, replay: "PENDING" }],
      }),
      { fetch: api.fetch },
    );
    expect(res.status).toBe("fail");
    expect(res.message).toMatch(/PENDING/i);
  });

  it("passes when enabled, URL verified, and every requirement has PASS", async () => {
    const api = mockFetch();
    const res = await evaluateReplayGate(baseInput(), { fetch: api.fetch, ...manifestDep() });
    expect(res.status).toBe("pass");
  });

  it("passes when enabled, URL verified, and requirement is EXCUSED with mainComparison evidence", async () => {
    const api = mockFetch();
    const excusedResult = {
      requirementId: "REQ-PROOF-4",
      verdict: "EXCUSED",
      expectedExit: 0,
      observedExit: 1,
      signal: null,
      mainComparison: { ran: true, exitCode: 1, signal: null, failedOnMain: true, truncated: false, error: false },
      runner: { head: HEAD, replayUrl: REPLAY_URL },
    };
    const res = await evaluateReplayGate(
      baseInput({
        replayResults: [excusedResult],
        records: [{ requirement: { id: "REQ-PROOF-4" }, replay: "EXCUSED" }],
      }),
      {
        fetch: api.fetch,
        fetchManifest: async () => validManifest({ results: [excusedResult] }),
      },
    );
    expect(res.status).toBe("pass");
  });

  it("fails when EXCUSED lacks mainComparison evidence", async () => {
    const api = mockFetch();
    const badExcused = {
      requirementId: "REQ-PROOF-4",
      verdict: "EXCUSED",
      expectedExit: 0,
      observedExit: 1,
      runner: { head: HEAD, replayUrl: REPLAY_URL },
    };
    const res = await evaluateReplayGate(
      baseInput({
        replayResults: [badExcused],
        records: [{ requirement: { id: "REQ-PROOF-4" }, replay: "EXCUSED" }],
      }),
      {
        fetch: api.fetch,
        fetchManifest: async () => validManifest({ results: [badExcused] }),
      },
    );
    expect(res.status).toBe("fail");
    expect(res.message).toMatch(/main/i);
  });

  it("fails when a requirement is missing replay result or failed", async () => {
    const api = mockFetch();
    const missing = await evaluateReplayGate(
      baseInput({ requirements: ["REQ-PROOF-4", "REQ-PROOF-5"] }),
      { fetch: api.fetch, ...manifestDep() },
    );
    expect(missing.status).toBe("fail");
    expect(missing.message).toMatch(/REQ-PROOF-5/);

    const failed = await evaluateReplayGate(
      baseInput({
        replayResults: [
          { requirementId: "REQ-PROOF-4", verdict: "FAIL", expectedExit: 0, observedExit: 1 },
        ],
        records: [{ requirement: { id: "REQ-PROOF-4" }, replay: "FAIL" }],
      }),
      { fetch: api.fetch, ...manifestDep() },
    );
    expect(failed.status).toBe("fail");
    expect(failed.message).toMatch(/REQ-PROOF-4/);
  });
});
