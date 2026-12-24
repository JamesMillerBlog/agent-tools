// @ts-check
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { verifyWorkflowsReceiptPatch } from "../src/lib/proof-receipt-patch.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const WORKFLOWS_PATCH = join(REPO_ROOT, "patches/proof-receipt/workflows.patch");

const cleanups = [];
afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

function makeWorkflowCopy(sourceRoot = REPO_ROOT) {
  const dir = mkdtempSync(join(tmpdir(), "proof-receipt-dm-"));
  cleanups.push(dir);
  cpSync(join(sourceRoot, ".github/workflows"), join(dir, ".github/workflows"), {
    recursive: true,
  });
  execFileSync("git", ["init", "-q"], { cwd: dir });
  return dir;
}

function makePreAndPostCopies() {
  const base = makeWorkflowCopy(REPO_ROOT);
  const canApply =
    spawnSync("git", ["apply", "--check", WORKFLOWS_PATCH], { cwd: base }).status === 0;
  if (canApply) {
    const postDir = makeWorkflowCopy(REPO_ROOT);
    execFileSync("git", ["apply", WORKFLOWS_PATCH], { cwd: postDir });
    return { preDir: base, postDir };
  }
  const preDir = makeWorkflowCopy(REPO_ROOT);
  execFileSync("git", ["apply", "--reverse", WORKFLOWS_PATCH], { cwd: preDir });
  return { preDir, postDir: base };
}

describe("proof-receipt dual-mode workflow patch check", () => {
  it("REQ-RCPTDM-1: verifies workflows in both pre-landing (unapplied patch) and post-landing (already patched) modes and wires REQ-RECEIPT-6", () => {
    expect(existsSync(WORKFLOWS_PATCH)).toBe(true);
    const { preDir, postDir } = makePreAndPostCopies();

    const pre = verifyWorkflowsReceiptPatch({
      repoRoot: preDir,
      patchPath: WORKFLOWS_PATCH,
    });
    expect(pre.mode).toBe("unapplied");
    expect(pre.prArt?.jobs?.publish?.steps?.length).toBeGreaterThan(0);
    expect(pre.replayWf?.jobs?.replay?.steps?.length).toBeGreaterThan(0);

    const post = verifyWorkflowsReceiptPatch({
      repoRoot: postDir,
      patchPath: WORKFLOWS_PATCH,
    });
    expect(post.mode).toBe("applied");
    expect(post.prArt?.jobs?.publish?.steps?.length).toBeGreaterThan(0);
    expect(post.replayWf?.jobs?.replay?.steps?.length).toBeGreaterThan(0);

    const landedTest = readFileSync(
      join(REPO_ROOT, "test/proof-receipt.test.js"),
      "utf8",
    );
    expect(landedTest).toContain("verifyWorkflowsReceiptPatch");
  });

  it("REQ-RCPTDM-2: fails closed when patch file is missing, workflows match neither state, or run_replay exposes GH_TOKEN", () => {
    const tmp = mkdtempSync(join(tmpdir(), "proof-receipt-dm-fail-"));
    cleanups.push(tmp);

    // 1) Missing patch file -> throws
    expect(() =>
      verifyWorkflowsReceiptPatch({
        repoRoot: REPO_ROOT,
        patchPath: join(tmp, "missing-workflows.patch"),
      }),
    ).toThrow();

    // 2) Workflows match neither pre-landing nor post-landing state -> throws
    const brokenRoot = join(tmp, "broken");
    mkdirSync(join(brokenRoot, ".github/workflows"), { recursive: true });
    writeFileSync(
      join(brokenRoot, ".github/workflows/pr-artifacts.yml"),
      "name: broken\non: pull_request\njobs:\n  publish:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo noop\n",
    );
    writeFileSync(
      join(brokenRoot, ".github/workflows/proof-replay.yml"),
      "name: broken\non: workflow_run\njobs:\n  replay:\n    runs-on: ubuntu-latest\n    steps:\n      - id: prepare\n        run: echo noop\n      - id: run_replay\n        run: echo noop\n",
    );
    expect(() =>
      verifyWorkflowsReceiptPatch({
        repoRoot: brokenRoot,
        patchPath: WORKFLOWS_PATCH,
      }),
    ).toThrow();

    // 3) Already-patched proof-replay.yml that leaks GH_TOKEN into run_replay -> throws
    const { postDir } = makePreAndPostCopies();
    const replayPath = join(postDir, ".github/workflows/proof-replay.yml");
    const originalReplay = readFileSync(replayPath, "utf8");
    const leaked = originalReplay.replace(
      "id: run_replay\n        env:\n          SDLC_PROOF_IMAGE:",
      "id: run_replay\n        env:\n          GH_TOKEN: ${{ github.token }}\n          SDLC_PROOF_IMAGE:",
    );
    expect(leaked).not.toBe(originalReplay);
    const leakedRunReplay = parseYaml(leaked)?.jobs?.replay?.steps?.find(
      (s) => s.id === "run_replay",
    );
    expect(leakedRunReplay?.env?.GH_TOKEN).toBeDefined();
    writeFileSync(replayPath, leaked);
    expect(() =>
      verifyWorkflowsReceiptPatch({
        repoRoot: postDir,
        patchPath: WORKFLOWS_PATCH,
      }),
    ).toThrow();
  });

  it("REQ-RCPTDM-3: current repository workflows satisfy dual-mode patch check and keep run_replay free of GH_TOKEN", () => {
    const res = verifyWorkflowsReceiptPatch({
      repoRoot: REPO_ROOT,
      patchPath: WORKFLOWS_PATCH,
    });
    expect(["unapplied", "applied"]).toContain(res.mode);
    const runReplay = res.replayWf?.jobs?.replay?.steps?.find(
      (s) => s.id === "run_replay",
    );
    expect(runReplay).toBeDefined();
    expect(runReplay?.env?.GH_TOKEN).toBeUndefined();
  });
});
