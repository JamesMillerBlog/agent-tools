// @ts-check
import { describe, expect, it } from "vitest";
import {
  resolveReplayJobUrl,
  resolveReplayTarget,
} from "../src/lib/proof-replay-event.js";

const REPO = "JamesMillerBlog/agent-tools";
const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);

function prFetch(pr) {
  return async (url) => {
    if (String(url).includes("/repos/")) {
      return {
        ok: true,
        status: 200,
        json: async () => pr,
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
}

describe("resolveReplayTarget", () => {
  const baseEvent = (overrides = {}) => ({
    workflow_run: {
      event: "pull_request",
      conclusion: "failure", // upstream conclusion NOT required to be success
      head_sha: HEAD,
      head_repository: { full_name: REPO },
      path: ".github/workflows/self-gate.yml",
      name: "sdlc",
      pull_requests: [{ number: 108 }],
      ...overrides,
    },
  });

  const basePr = (overrides = {}) => ({
    number: 108,
    head: { sha: HEAD, repo: { full_name: REPO } },
    base: { sha: BASE, ref: "main" },
    ...overrides,
  });

  it("resolves PR number, head SHA, and base SHA from workflow_run even if upstream conclusion failed", async () => {
    const res = await resolveReplayTarget(
      {
        eventName: "workflow_run",
        event: baseEvent({ conclusion: "failure" }),
        repo: REPO,
        expectedWorkflowPath: ".github/workflows/self-gate.yml",
        expectedWorkflowName: "sdlc",
        token: "fake",
      },
      { fetch: prFetch(basePr()) },
    );
    expect(res).toEqual({
      ok: true,
      prNumber: 108,
      headSha: HEAD,
      baseSha: BASE,
      baseRef: "main",
    });
  });

  it("refuses fork head repositories in workflow_run", async () => {
    const res = await resolveReplayTarget(
      {
        eventName: "workflow_run",
        event: baseEvent({ head_repository: { full_name: "attacker/fork" } }),
        repo: REPO,
        expectedWorkflowPath: ".github/workflows/self-gate.yml",
        expectedWorkflowName: "sdlc",
        token: "fake",
      },
      { fetch: prFetch(basePr()) },
    );
    expect(res.ok).toBe(false);
    expect(res.message).toMatch(/fork|head_repository/i);
  });

  it("refuses workflow_run not triggered by pull_request", async () => {
    const res = await resolveReplayTarget(
      {
        eventName: "workflow_run",
        event: baseEvent({ event: "push" }),
        repo: REPO,
        expectedWorkflowPath: ".github/workflows/self-gate.yml",
        expectedWorkflowName: "sdlc",
        token: "fake",
      },
      { fetch: prFetch(basePr()) },
    );
    expect(res.ok).toBe(false);
    expect(res.message).toMatch(/pull_request/i);
  });

  it("refuses workflow_run from a different workflow path or name", async () => {
    const res = await resolveReplayTarget(
      {
        eventName: "workflow_run",
        event: baseEvent({ path: ".github/workflows/other.yml", name: "other" }),
        repo: REPO,
        expectedWorkflowPath: ".github/workflows/self-gate.yml",
        expectedWorkflowName: "sdlc",
        token: "fake",
      },
      { fetch: prFetch(basePr()) },
    );
    expect(res.ok).toBe(false);
    expect(res.message).toMatch(/workflow/i);
  });

  it("refuses when workflow_run.pull_requests does not have exactly one PR", async () => {
    for (const prs of [[], [{ number: 1 }, { number: 2 }]]) {
      const res = await resolveReplayTarget(
        {
          eventName: "workflow_run",
          event: baseEvent({ pull_requests: prs }),
          repo: REPO,
          expectedWorkflowPath: ".github/workflows/self-gate.yml",
          expectedWorkflowName: "sdlc",
          token: "fake",
        },
        { fetch: prFetch(basePr()) },
      );
      expect(res.ok).toBe(false);
      expect(res.message).toMatch(/exactly one PR/i);
    }
  });

  it("refuses when workflow_run.head_sha differs from the PR current head", async () => {
    const res = await resolveReplayTarget(
      {
        eventName: "workflow_run",
        event: baseEvent(),
        repo: REPO,
        expectedWorkflowPath: ".github/workflows/self-gate.yml",
        expectedWorkflowName: "sdlc",
        token: "fake",
      },
      { fetch: prFetch(basePr({ head: { sha: "f".repeat(40), repo: { full_name: REPO } } })) },
    );
    expect(res.ok).toBe(false);
    expect(res.message).toMatch(/head/i);
  });
});

describe("resolveReplayJobUrl", () => {
  it("computes the step number dynamically from the job steps API by step name", async () => {
    const fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        jobs: [
          {
            id: 777,
            name: "replay",
            html_url: `https://github.com/${REPO}/actions/runs/555/job/777`,
            steps: [
              { name: "Check out trusted base", number: 1 },
              { name: "Pull pinned sdlc image", number: 4 },
              { name: "Replay recorded proofs inside pinned image", number: 8 },
            ],
          },
        ],
      }),
    });
    const res = await resolveReplayJobUrl(
      {
        repo: REPO,
        runId: "555",
        jobName: "replay",
        stepName: "Replay recorded proofs inside pinned image",
        token: "fake",
      },
      { fetch },
    );
    expect(res).toEqual({
      ok: true,
      url: `https://github.com/${REPO}/actions/runs/555/job/777#step:8:1`,
      jobId: "777",
      stepNumber: 8,
    });
  });

  it("fails closed when the named step is missing", async () => {
    const fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        jobs: [
          {
            id: 777,
            name: "replay",
            html_url: `https://github.com/${REPO}/actions/runs/555/job/777`,
            steps: [{ name: "Other step", number: 1 }],
          },
        ],
      }),
    });
    const res = await resolveReplayJobUrl(
      {
        repo: REPO,
        runId: "555",
        jobName: "replay",
        stepName: "Replay recorded proofs inside pinned image",
        token: "fake",
      },
      { fetch },
    );
    expect(res.ok).toBe(false);
    expect(res.message).toMatch(/step/i);
  });
});
