// @ts-check
import { execFileSync, spawnSync } from "node:child_process";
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
import { LOCKED, validateContract } from "../src/lib/contract-format.js";
import { isSensitiveFile } from "../relay/contract-page.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const PATCH_PATH = join(
  REPO_ROOT,
  "patches/relay-acceptance-fix/relay-acceptance.patch",
);
const ACCEPTANCE_REL = "relay/private-page.acceptance.mjs";

const cleanups = [];
afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

function loadPatchedTempRepo(patchPath = PATCH_PATH) {
  if (!existsSync(patchPath)) {
    throw new Error(`Missing required admin patch: ${patchPath}`);
  }
  const dir = mkdtempSync(join(tmpdir(), "relay-acc-fix-"));
  cleanups.push(dir);
  for (const d of ["relay", "src", "grant-page-src"]) {
    cpSync(join(REPO_ROOT, d), join(dir, d), { recursive: true });
  }
  writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module" }));
  execFileSync("git", ["init", "-q"], { cwd: dir });

  const canApply =
    spawnSync("git", ["apply", "--check", patchPath], { cwd: dir }).status === 0;
  let mode;
  let unpatchedText;
  let patchedText;

  if (canApply) {
    unpatchedText = readFileSync(join(dir, ACCEPTANCE_REL), "utf8");
    execFileSync("git", ["apply", patchPath], { cwd: dir });
    patchedText = readFileSync(join(dir, ACCEPTANCE_REL), "utf8");
    mode = "unapplied";
  } else {
    const canReverse =
      spawnSync("git", ["apply", "--reverse", "--check", patchPath], { cwd: dir })
        .status === 0;
    if (!canReverse) {
      throw new Error(
        "relay-acceptance.patch neither applies cleanly nor reverses cleanly against relay/private-page.acceptance.mjs",
      );
    }
    patchedText = readFileSync(join(dir, ACCEPTANCE_REL), "utf8");
    const revDir = mkdtempSync(join(tmpdir(), "relay-acc-rev-"));
    cleanups.push(revDir);
    cpSync(join(dir, "relay"), join(revDir, "relay"), { recursive: true });
    execFileSync("git", ["init", "-q"], { cwd: revDir });
    execFileSync("git", ["apply", "--reverse", patchPath], { cwd: revDir });
    unpatchedText = readFileSync(join(revDir, ACCEPTANCE_REL), "utf8");
    mode = "applied";
  }

  return { dir, mode, unpatchedText, patchedText };
}

function extractDefaultAllowedFiles(sourceText) {
  const m = sourceText.match(
    /const\s+files\s*=\s*allowedFiles\s*\?\?\s*(\[[\s\S]*?\]);/,
  );
  if (!m) {
    throw new Error("makeContractFixture default allowedFiles array not found");
  }
  const literals = [...m[1].matchAll(/"([^"]+)"/g)].map((hit) => hit[1]);
  if (!literals.length) {
    throw new Error("makeContractFixture default allowedFiles is empty");
  }
  return literals;
}

describe("relay/private-page.acceptance.mjs admin patch fix (REQ-RELAYFIX)", () => {
  it("REQ-RELAYFIX-1: admin patch exists, touches only relay/private-page.acceptance.mjs, applies cleanly (dual-mode), and fails closed when missing", () => {
    expect(existsSync(PATCH_PATH)).toBe(true);
    const patchText = readFileSync(PATCH_PATH, "utf8");
    const touchedFiles = [...patchText.matchAll(/^\+\+\+ b\/(.+)$/gm)].map(
      (m) => m[1].trim(),
    );
    expect(touchedFiles).toEqual([ACCEPTANCE_REL]);

    const { mode, unpatchedText, patchedText } = loadPatchedTempRepo(PATCH_PATH);
    expect(["unapplied", "applied"]).toContain(mode);
    expect(patchedText).not.toBe(unpatchedText);

    // Fail closed when patch file is missing
    expect(() =>
      loadPatchedTempRepo(join(REPO_ROOT, "patches/relay-acceptance-fix/missing.patch")),
    ).toThrow(/Missing required admin patch/);
  });

  it("REQ-RELAYFIX-2: patched fixture allowed-files pass real validateContract with intact LOCKED list and .sdlc/protected-paths", () => {
    // Verify LOCKED list was not weakened
    expect(LOCKED).toContain("relay/**");
    expect(LOCKED).toContain("grant-page-src/**");
    expect(LOCKED).toContain("grant-page/**");

    const protectedPaths = readFileSync(
      join(REPO_ROOT, ".sdlc/protected-paths"),
      "utf8",
    )
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => s && !s.startsWith("#"));
    const combinedLocked = [...new Set([...LOCKED, ...protectedPaths])];

    const { patchedText } = loadPatchedTempRepo(PATCH_PATH);
    const files = extractDefaultAllowedFiles(patchedText);
    expect(files.length).toBeGreaterThanOrEqual(3);

    const validated = validateContract(
      "JAM-360",
      {
        v: 1,
        requirements: [
          {
            id: "REQ-GRD-1",
            claim: "The signed bytes did not change.",
            check: ["node", "-e", "console.log('ok')"],
          },
          {
            id: "REQ-GRD-2",
            claim: "Each page has the correct heading for its kind.",
            check: [
              "node",
              "--test",
              "--test-name-pattern=REQ-GRD-2",
              "relay/private-page.acceptance.mjs",
            ],
          },
        ],
        "allowed-files": files,
      },
      combinedLocked,
    );
    expect(validated["allowed-files"]).toEqual([...files].sort());

    // Confirm sensitive-file red-flagging intent is preserved: >= 2 sensitive + >= 1 non-sensitive
    const sensitiveCount = files.filter((f) => isSensitiveFile(f)).length;
    const ordinaryCount = files.filter((f) => !isSensitiveFile(f)).length;
    expect(sensitiveCount).toBeGreaterThanOrEqual(2);
    expect(ordinaryCount).toBeGreaterThanOrEqual(1);
  });

  it("REQ-RELAYFIX-3: patched acceptance file preserves all test cases, assertion counts, headings, and signed-bytes expectations", () => {
    const { unpatchedText, patchedText } = loadPatchedTempRepo(PATCH_PATH);

    const testCount = (text) => (text.match(/^test\(/gm) ?? []).length;
    const assertCount = (text) => (text.match(/\bassert\.[a-zA-Z]+\(/g) ?? []).length;

    expect(testCount(patchedText)).toBe(14);
    expect(testCount(patchedText)).toBe(testCount(unpatchedText));
    expect(assertCount(patchedText)).toBe(assertCount(unpatchedText));

    // Key REQ-GRD-2, REQ-GRD-3, REQ-GRD-4 expectations remain intact
    expect(patchedText).toContain('"Approve contract"');
    expect(patchedText).toContain('"Approve merge grant"');
    expect(patchedText).toContain('"sensitive-file"');
    expect(patchedText).toContain('isSensitiveFile(".github/workflows/ci.yml")');
    expect(patchedText).toContain('isSensitiveFile("rules/attest-ca.pub")');
    expect(patchedText).toContain('isSensitiveFile("docs/readme.md")');
    expect(patchedText).toContain('"Exact signed text"');
    expect(patchedText).toContain("fixture.canonical");
    expect(patchedText).toContain("contractGrantPayload");
  });

  it("REQ-RELAYFIX-4: patched relay/private-page.acceptance.mjs passes REQ-GRD-2, REQ-GRD-3, and REQ-GRD-4 via node --test", () => {
    const { dir } = loadPatchedTempRepo(PATCH_PATH);
    execFileSync(
      "node",
      [
        "--test",
        "--test-name-pattern=REQ-GRD-[234]",
        join(dir, ACCEPTANCE_REL),
      ],
      { cwd: dir, stdio: "pipe" },
    );
  });
});
