// @ts-check
import { describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parse } from "yaml";

const ROOT = process.cwd();
const PATCH_DIR = join(ROOT, "patches/proof-replay");
const LANDED_WORKFLOW = join(ROOT, ".github/workflows/proof-replay.yml");
const LANDED_CONFIG = join(ROOT, "rules/proof-replay.json");

function assertReplayWorkflowInvariants(text) {
  const wf = parse(text);
  expect(wf).toBeTruthy();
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
  expect(text).toContain("persist-credentials: false");
  expect(text).toContain("docker pull");
  expect(text).toContain("resolveReplayTarget");
  expect(text).toContain("resolveReplayJobUrl");
  expect(text).toContain("SDLC_REPLAY_URL");
  expect(text).toContain("--records-dir");
  expect(text).toContain("--reqs");
  expect(text).toContain("concurrency:");
  expect(text).toContain("ref: ${{ github.sha }}");
  // Never hardcode step number or fall back to main for PR head
  expect(text).not.toContain("#step:6:1");
  expect(text).not.toContain("github.event.pull_request.head.sha ||");
  // Replay step must NOT receive GH_TOKEN or secrets
  const replayStep = wf.jobs.replay.steps.find((s) => s.id === "run_replay");
  expect(replayStep).toBeTruthy();
  expect(replayStep.env?.GH_TOKEN).toBeUndefined();
  expect(replayStep.env?.GITHUB_TOKEN).toBeUndefined();
  expect(JSON.stringify(replayStep.env ?? {})).not.toContain("secrets.");
  expect(text).toContain("loadApprovedContract");
  // Pinned action SHAs, never floating tags
  expect(text).not.toMatch(/uses:\s+actions\/checkout@v\d+/);
  // No write permissions
  expect(text).not.toMatch(/contents:\s*write/);
  expect(text).not.toMatch(/pull-requests:\s*write/);
}

describe("patches/proof-replay bundle", () => {
  it("contains README, workflow template, runner, verifier, and default-off config template", async () => {
    for (const file of [
      "README.md",
      "proof-replay.yml.txt",
      "run-proof-replay.mjs.txt",
      "gate-replay-verify.mjs.txt",
      "proof-replay.config.json.template",
    ]) {
      expect(existsSync(join(PATCH_DIR, file)), `missing ${file}`).toBe(true);
    }

    const readme = await readFile(join(PATCH_DIR, "README.md"), "utf8");
    expect(readme).toContain(".github/workflows/proof-replay.yml");
    expect(readme).toContain("rules/proof-replay.json");
    expect(readme).toContain("enabled");
  });

  it("workflow template meets trusted replay security invariants", async () => {
    const text = await readFile(join(PATCH_DIR, "proof-replay.yml.txt"), "utf8");
    assertReplayWorkflowInvariants(text);
  });

  it("NICE-1: every declared job output is explicitly written in its referenced step's run script", async () => {
    const wf = parse(await readFile(join(PATCH_DIR, "proof-replay.yml.txt"), "utf8"));
    const outputs = wf.jobs.replay.outputs ?? {};
    for (const [name, expr] of Object.entries(outputs)) {
      const m = /^\$\{\{\s*steps\.([^.]+)\.outputs\.([^\s}]+)\s*\}\}$/.exec(String(expr));
      expect(m, `unexpected output expression for ${name}: ${expr}`).toBeTruthy();
      const [, stepId, outKey] = m;
      const step = wf.jobs.replay.steps.find((s) => s.id === stepId);
      expect(step, `step ${stepId} missing for output ${name}`).toBeTruthy();
      expect(step.run, `step ${stepId} must write ${outKey} to GITHUB_OUTPUT`).toContain("GITHUB_OUTPUT");
      expect(step.run, `step ${stepId} must write ${outKey}`).toContain(`${outKey}`);
    }
  });

  it("config template defaults to enabled: false so landing does not break open PRs", async () => {
    const cfg = JSON.parse(
      await readFile(join(PATCH_DIR, "proof-replay.config.json.template"), "utf8"),
    );
    expect(cfg.v).toBe(1);
    expect(cfg.enabled).toBe(false);
    expect(cfg.workflowPath).toBe(".github/workflows/proof-replay.yml");
  });

  it("stays valid after landing: asserts landed workflow and config when present", async () => {
    if (existsSync(LANDED_WORKFLOW)) {
      assertReplayWorkflowInvariants(await readFile(LANDED_WORKFLOW, "utf8"));
    }
    if (existsSync(LANDED_CONFIG)) {
      const cfg = JSON.parse(await readFile(LANDED_CONFIG, "utf8"));
      expect(cfg.v).toBe(1);
      expect(typeof cfg.enabled).toBe("boolean");
      expect(cfg.workflowPath).toBe(".github/workflows/proof-replay.yml");
    }
  });
});
