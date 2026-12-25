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
import { afterAll, describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { resolveReplayTarget } from "../src/lib/proof-replay-event.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const PATCH_PATH = join(
  REPO_ROOT,
  "patches/proof-replay-skip/proof-replay-workflow.patch",
);
const REPO = "JamesMillerBlog/agent-tools";
const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;

const cleanups = [];
afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

function baseEvent(overrides = {}) {
  return {
    workflow_run: {
      event: "pull_request",
      conclusion: "success",
      head_branch: "main",
      head_sha: HEAD,
      head_repository: { full_name: REPO },
      path: ".github/workflows/self-gate.yml",
      name: "sdlc",
      pull_requests: [{ number: 108 }],
      ...overrides,
    },
  };
}

function basePr(overrides = {}) {
  return {
    number: 108,
    head: { sha: HEAD, repo: { full_name: REPO } },
    base: { sha: BASE, ref: "main" },
    ...overrides,
  };
}

function prFetch(pr) {
  let calls = 0;
  const fn = async (url) => {
    calls++;
    if (String(url).includes("/pulls/")) {
      return { ok: true, status: 200, json: async () => pr };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  return { fetch: fn, getCalls: () => calls };
}

function getPatchedReplayWorkflow() {
  const livePath = join(REPO_ROOT, ".github/workflows/proof-replay.yml");
  const liveRaw = readFileSync(livePath, "utf8");
  if (liveRaw.includes("steps.target.outputs.skip")) {
    return { dir: REPO_ROOT, raw: liveRaw, mode: "landed" };
  }
  if (!existsSync(PATCH_PATH)) {
    throw new Error(`Missing required admin patch: ${PATCH_PATH}`);
  }
  const dir = mkdtempSync(join(tmpdir(), "rskip-"));
  cleanups.push(dir);
  for (const d of [
    "bin",
    "src",
    "rules",
    "relay",
    "grant-page-src",
    ".github",
    ".sdlc",
    "patches/proofs-activation-v3",
    "test",
  ]) {
    if (existsSync(join(REPO_ROOT, d))) {
      cpSync(join(REPO_ROOT, d), join(dir, d), { recursive: true });
    }
  }
  writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module" }));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["apply", "--check", PATCH_PATH], { cwd: dir });
  execFileSync("git", ["apply", PATCH_PATH], { cwd: dir });
  const raw = readFileSync(join(dir, ".github/workflows/proof-replay.yml"), "utf8");
  return { dir, raw, mode: "patched" };
}

function extractHeredoc(run) {
  const m = String(run ?? "").match(/<<'JS'\n([\s\S]*)\nJS\s*$/);
  if (!m) throw new Error("Expected JS heredoc in workflow step");
  return m[1].replace(/^\s*import\s+[\s\S]*?from\s+['"][^'"]+['"];?\s*$/gm, "");
}

describe("REQ-RSKIP-1: default-branch PR-less workflow_run skips cleanly with success", () => {
  it("REQ-RSKIP-1 skips cleanly without PR lookup when pull_requests is empty on the default branch (pull_request or push)", async () => {
    for (const upstreamEvent of ["pull_request", "push"]) {
      const api = prFetch(basePr());
      const res = await resolveReplayTarget(
        {
          eventName: "workflow_run",
          event: baseEvent({
            event: upstreamEvent,
            head_branch: "main",
            pull_requests: [],
          }),
          repo: REPO,
          defaultBranch: "main",
          expectedWorkflowPath: ".github/workflows/self-gate.yml",
          expectedWorkflowName: "sdlc",
          token: "fake",
        },
        { fetch: api.fetch },
      );
      expect(res.ok).toBe(true);
      expect(res.skip).toBe(true);
      expect(res.reason).toMatch(/no pull request|skip/i);
      expect(api.getCalls()).toBe(0);
    }
  });
});

describe("REQ-RSKIP-2: strict fail-closed on every refusal case", () => {
  it("REQ-RSKIP-2 refuses PR-less runs on non-default branches or with missing branch/defaultBranch", async () => {
    const cases = [
      {
        label: "non-default head_branch",
        event: baseEvent({ head_branch: "feature/no-pr", pull_requests: [] }),
        defaultBranch: "main",
      },
      {
        label: "missing head_branch",
        event: baseEvent({ head_branch: undefined, pull_requests: [] }),
        defaultBranch: "main",
      },
      {
        label: "missing defaultBranch",
        event: baseEvent({ head_branch: "main", pull_requests: [] }),
        defaultBranch: undefined,
      },
      {
        label: "push on non-default branch",
        event: baseEvent({ event: "push", head_branch: "feature/push", pull_requests: [] }),
        defaultBranch: "main",
      },
    ];
    for (const tc of cases) {
      const api = prFetch(basePr());
      const res = await resolveReplayTarget(
        {
          eventName: "workflow_run",
          event: tc.event,
          repo: REPO,
          defaultBranch: tc.defaultBranch,
          expectedWorkflowPath: ".github/workflows/self-gate.yml",
          expectedWorkflowName: "sdlc",
          token: "fake",
        },
        { fetch: api.fetch },
      );
      expect(res.ok, tc.label).toBe(false);
      expect(res.skip, tc.label).toBeUndefined();
    }
  });

  it("REQ-RSKIP-2 refuses >1 PR, malformed pull_requests, fork repo, untrusted workflow, bad head_sha, non-workflow_run, and PR base/head mismatch", async () => {
    const cases = [
      {
        label: "more than one PR on default branch",
        eventName: "workflow_run",
        event: baseEvent({
          head_branch: "main",
          pull_requests: [{ number: 1 }, { number: 2 }],
        }),
        pr: basePr(),
      },
      {
        label: "non-array pull_requests",
        eventName: "workflow_run",
        event: baseEvent({ head_branch: "main", pull_requests: null }),
        pr: basePr(),
      },
      {
        label: "invalid PR number",
        eventName: "workflow_run",
        event: baseEvent({ pull_requests: [{ number: "not-a-number" }] }),
        pr: basePr(),
      },
      {
        label: "fork head_repository even with empty pull_requests on main",
        eventName: "workflow_run",
        event: baseEvent({
          head_branch: "main",
          head_repository: { full_name: "attacker/fork" },
          pull_requests: [],
        }),
        pr: basePr(),
      },
      {
        label: "untrusted workflow even with empty pull_requests on main",
        eventName: "workflow_run",
        event: baseEvent({
          head_branch: "main",
          path: ".github/workflows/other.yml",
          name: "other",
          pull_requests: [],
        }),
        pr: basePr(),
      },
      {
        label: "invalid head_sha even with empty pull_requests on main",
        eventName: "workflow_run",
        event: baseEvent({
          head_branch: "main",
          head_sha: "not-a-sha",
          pull_requests: [],
        }),
        pr: basePr(),
      },
      {
        label: "workflow_dispatch refused",
        eventName: "workflow_dispatch",
        event: baseEvent({ head_branch: "main", pull_requests: [] }),
        pr: basePr(),
      },
      {
        label: "PR head repo is fork",
        eventName: "workflow_run",
        event: baseEvent(),
        pr: basePr({ head: { sha: HEAD, repo: { full_name: "attacker/fork" } } }),
      },
      {
        label: "PR base ref is not defaultBranch",
        eventName: "workflow_run",
        event: baseEvent(),
        pr: basePr({ base: { sha: BASE, ref: "release" } }),
      },
    ];

    for (const tc of cases) {
      const api = prFetch(tc.pr);
      const res = await resolveReplayTarget(
        {
          eventName: tc.eventName,
          event: tc.event,
          repo: REPO,
          defaultBranch: "main",
          expectedWorkflowPath: ".github/workflows/self-gate.yml",
          expectedWorkflowName: "sdlc",
          token: "fake",
        },
        { fetch: api.fetch },
      );
      expect(res.ok, tc.label).toBe(false);
    }
  });
});

describe("REQ-RSKIP-3: normal single-PR workflow_run resolution remains unchanged", () => {
  it("REQ-RSKIP-3 returns { ok: true, prNumber, headSha, baseSha, baseRef } without skip on valid single-PR workflow_run", async () => {
    const api = prFetch(basePr());
    const res = await resolveReplayTarget(
      {
        eventName: "workflow_run",
        event: baseEvent({ head_branch: "sdlc/JAM-426/skip" }),
        repo: REPO,
        defaultBranch: "main",
        expectedWorkflowPath: ".github/workflows/self-gate.yml",
        expectedWorkflowName: "sdlc",
        token: "fake",
      },
      { fetch: api.fetch },
    );
    expect(res).toEqual({
      ok: true,
      prNumber: 108,
      headSha: HEAD,
      baseSha: BASE,
      baseRef: "main",
    });
  });
});

describe("REQ-RSKIP-4: admin patch wires skip output and guards all downstream steps in proof-replay.yml", () => {
  it("REQ-RSKIP-4 exits 0 with skip=true and a clear log line on default-branch PR-less run and guards every downstream step", async () => {
    const { raw } = getPatchedReplayWorkflow();
    const wf = parseYaml(raw);
    const steps = wf?.jobs?.replay?.steps ?? [];
    const targetIdx = steps.findIndex((s) => s.id === "target");
    expect(targetIdx).toBeGreaterThan(-1);

    const downstream = steps.slice(targetIdx + 1);
    expect(downstream.length).toBeGreaterThanOrEqual(7);
    for (const step of downstream) {
      expect(
        String(step.if ?? ""),
        `downstream step "${step.name}" must be guarded by steps.target.outputs.skip != 'true'`,
      ).toContain("steps.target.outputs.skip != 'true'");
    }

    // Execute the target step's inline JS against a PR-less main workflow_run event
    const code = extractHeredoc(steps[targetIdx].run);
    const fn = new AsyncFunction(
      "process",
      "readFile",
      "appendFile",
      "randomBytes",
      "resolveReplayTarget",
      "fetch",
      "console",
      code,
    );

    const logs = [];
    const errors = [];
    let outputWritten = "";
    let exitCode = 0;
    const exitSentinel = new Error("exit");
    const fakeEvent = baseEvent({ head_branch: "main", pull_requests: [] });

    try {
      await fn(
        {
          env: {
            GH_TOKEN: "synthetic",
            GITHUB_REPOSITORY: REPO,
            GITHUB_EVENT_NAME: "workflow_run",
            GITHUB_EVENT_PATH: "event.json",
            GITHUB_OUTPUT: "out.txt",
            GITHUB_API_URL: "https://api.github.com",
          },
          exit: (c) => {
            exitCode = c;
            throw exitSentinel;
          },
        },
        async () => JSON.stringify(fakeEvent),
        async (_p, data) => {
          outputWritten += String(data);
        },
        () => Buffer.from("0123456789abcdef", "hex"),
        (inp) => resolveReplayTarget(inp, { fetch: prFetch(basePr()).fetch }),
        async () => ({
          ok: true,
          status: 200,
          json: async () => ({ default_branch: "main" }),
        }),
        {
          log: (...a) => logs.push(a.join(" ")),
          error: (...a) => errors.push(a.join(" ")),
        },
      );
    } catch (err) {
      if (err !== exitSentinel) throw err;
    }

    expect(exitCode).toBe(0);
    expect(errors).toEqual([]);
    expect(logs.join("\n")).toMatch(/skip/i);
    expect(outputWritten).toMatch(/skip/);
    expect(outputWritten).toMatch(/true/);
  });
});

describe("REQ-RSKIP-5: patched proof-replay.yml preserves all read-only and token-isolation security invariants", () => {
  it("REQ-RSKIP-5 keeps read-only permissions, workflow_run-only trigger, and GH_TOKEN absent from run_replay", () => {
    const { raw } = getPatchedReplayWorkflow();
    const wf = parseYaml(raw);
    expect(wf.on).toHaveProperty("workflow_run");
    expect(wf.on?.workflow_dispatch).toBeUndefined();
    expect(wf.on?.pull_request_target).toBeUndefined();
    expect(wf.permissions).toEqual({
      contents: "read",
      checks: "read",
      "pull-requests": "read",
      issues: "read",
      actions: "read",
    });
    const runReplay = wf.jobs.replay.steps.find((s) => s.id === "run_replay");
    expect(runReplay).toBeTruthy();
    expect(runReplay.env?.GH_TOKEN).toBeUndefined();
    expect(runReplay.env?.GITHUB_TOKEN).toBeUndefined();
    expect(raw).toContain("persist-credentials: false");
    expect(raw).toContain("resolveProofReceipts");
  });
});
