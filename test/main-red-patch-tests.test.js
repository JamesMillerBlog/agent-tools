// @ts-check
// Planner test for main-red-patch-tests:
// Verifies patches/proofs-activation-v3/grant-page-contract-check.patch is cleanly
// rebased onto current main (0d48cb2+) while preserving both restricted-files grant
// logic and contract-gate verification, without weakening test/fix-silenced-tests.test.js.
import { describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const PATCH_REL = "patches/proofs-activation-v3/grant-page-contract-check.patch";
const PATCH_PATH = join(REPO_ROOT, PATCH_REL);

function resolveRef(candidate) {
  const r = spawnSync("git", ["rev-parse", "--verify", "--quiet", candidate], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  return r.status === 0 ? r.stdout.trim() : null;
}

describe("main-red-patch-tests", () => {
  it("REQ-MRP-1: rebased grant-page-contract-check.patch passes git apply --check on HEAD and preserves security invariants", () => {
    expect(existsSync(PATCH_PATH)).toBe(true);
    const patchText = readFileSync(PATCH_PATH, "utf8");
    expect(patchText).toContain("github-actions");
    expect(patchText).toContain(".github/workflows/contract-gate.yml");
    expect(patchText).toContain("pull_request_target");
    expect(patchText).toContain("\\\\$&");
    expect(patchText).not.toContain("\\\\  async function loadItem");
    expect(patchText).not.toContain("output.summary");
    expect(patchText).not.toContain("output?.summary");
    expect(patchText).not.toContain("contractSummary");
    expect(patchText).not.toContain("gateOutput");
    expect(patchText).not.toContain("gateSummary");

    const scratch = mkdtempSync(join(tmpdir(), "mrp-check-"));
    try {
      const clone = spawnSync("git", ["clone", "--no-hardlinks", ".", scratch], {
        cwd: REPO_ROOT,
        stdio: "pipe",
      });
      expect(clone.status, clone.stderr.toString()).toBe(0);
      const headSha = resolveRef("HEAD");
      expect(headSha).toBeTruthy();
      const co = spawnSync("git", ["-C", scratch, "checkout", /** @type {string} */ (headSha)], {
        stdio: "pipe",
      });
      expect(co.status, co.stderr.toString()).toBe(0);
      const check = spawnSync("git", ["-C", scratch, "apply", "--check", PATCH_PATH], {
        stdio: "pipe",
      });
      expect(check.status, check.stderr.toString()).toBe(0);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  it("REQ-MRP-2: applying rebased patch preserves both restricted-files grant and contract-gate logic in grant-page-src/grant.js", () => {
    const scratch = mkdtempSync(join(tmpdir(), "mrp-merge-"));
    try {
      const clone = spawnSync("git", ["clone", "--no-hardlinks", ".", scratch], {
        cwd: REPO_ROOT,
        stdio: "pipe",
      });
      expect(clone.status, clone.stderr.toString()).toBe(0);
      const apply = spawnSync("git", ["-C", scratch, "apply", PATCH_PATH], {
        stdio: "pipe",
      });
      expect(apply.status, apply.stderr.toString()).toBe(0);

      const patchedGrant = readFileSync(join(scratch, "grant-page-src/grant.js"), "utf8");
      // Restricted-files grant logic from 0d48cb2 must stay intact
      expect(patchedGrant).toContain("loadProtectedGlobs");
      expect(patchedGrant).toContain("changedRestrictedFiles");
      expect(patchedGrant).toContain("item.restricted");
      expect(patchedGrant).toContain("MAX_PR_FILE_PAGES");
      expect(patchedGrant).toContain("restrictedApproved");

      // Contract-gate logic from the patch must be present
      expect(patchedGrant).toContain("classifyEnrollment");
      expect(patchedGrant).toContain("parseStrictTicket");
      expect(patchedGrant).toContain("verifyContractGateAndTicket");
      expect(patchedGrant).toContain("CONTRACT_GATE_ENROLLED_CHECK");
      expect(patchedGrant).toContain("CONTRACT_GATE_NOT_ENROLLED_CHECK");
      expect(patchedGrant).toContain("gateRecheck");

      const syntax = spawnSync(process.execPath, ["--check", join(scratch, "grant-page-src/grant.js")], {
        stdio: "pipe",
      });
      expect(syntax.status, syntax.stderr.toString()).toBe(0);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  it("REQ-MRP-3: all four tests keep origin/main resolution and never pin to 169db9f", () => {
    for (const rel of [
      "test/contract-gate-enrolment.test.js",
      "test/round3-review-fixes.test.js",
      "test/simplified-contract-binding.test.js",
    ]) {
      const src = readFileSync(join(REPO_ROOT, rel), "utf8");
      expect(src, `${rel} must resolve origin/main first`).toContain(
        'resolveRef("origin/main") ?? resolveRef("main") ?? resolveRef("HEAD")',
      );
      expect(src, `${rel} must not pin to 169db9f`).not.toContain("169db9f");
    }

    const r4 = readFileSync(join(REPO_ROOT, "test/round4-review-fixes.test.js"), "utf8");
    expect(r4).toMatch(/label:\s*["']base["'][\s\S]{0,60}baseSha/);
    expect(r4).toMatch(/label:\s*["']HEAD["'][\s\S]{0,60}headSha/);
    expect(r4).not.toContain("169db9f");
  });

  it("REQ-MRP-4: enrolment, round3, and round4 tests mock /pulls/<n>/files and .sdlc/protected-paths before /pulls/<n>", () => {
    for (const rel of [
      "test/contract-gate-enrolment.test.js",
      "test/round3-review-fixes.test.js",
      "test/round4-review-fixes.test.js",
    ]) {
      const src = readFileSync(join(REPO_ROOT, rel), "utf8");
      expect(src, `${rel} must mock protected-paths`).toContain("protected-paths");
      expect(src, `${rel} must mock PR files route`).toMatch(/\/pulls\/\d+\/files|\/files/);
      const filesIdx = src.search(/pulls\/\d+\/files/);
      const pullIdx = src.search(/includes\(["'`]\/pulls\/\d+["'`]\)/);
      if (filesIdx !== -1 && pullIdx !== -1) {
        expect(filesIdx, `${rel} must match /pulls/<n>/files before /pulls/<n>`).toBeLessThan(pullIdx);
      }
    }
  });
});
