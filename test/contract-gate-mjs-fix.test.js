import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const PATCH_PATH = join(
  REPO_ROOT,
  "patches/contract-gate-mjs-fix/agent-tools.patch",
);
const WORKFLOW_REL = ".github/workflows/contract-gate.yml";
const TEMPLATE_REL = "patches/proofs-activation-v3/contract-gate.yml.txt";
const RUNNER_TXT_REL = "patches/proofs-activation-v3/run-contract-gate.mjs.txt";

function getPatchedFiles() {
  const wf = readFileSync(join(REPO_ROOT, WORKFLOW_REL), "utf8");
  const tpl = readFileSync(join(REPO_ROOT, TEMPLATE_REL), "utf8");
  if (!wf.includes("node patches/proofs-activation-v3/run-contract-gate.mjs.txt")) {
    return { mode: "post-landing", wf, tpl };
  }
  const dir = mkdtempSync(join(tmpdir(), "cg-mjs-fix-"));
  try {
    cpSync(join(REPO_ROOT, WORKFLOW_REL), join(dir, "contract-gate.yml"));
    cpSync(join(REPO_ROOT, TEMPLATE_REL), join(dir, "contract-gate.yml.txt"));
    execFileSync("git", ["init", "-q"], { cwd: dir });
    execFileSync("mkdir", ["-p", join(dir, ".github/workflows"), join(dir, "patches/proofs-activation-v3")]);
    cpSync(join(REPO_ROOT, WORKFLOW_REL), join(dir, WORKFLOW_REL));
    cpSync(join(REPO_ROOT, TEMPLATE_REL), join(dir, TEMPLATE_REL));
    execFileSync("git", ["apply", "--check", PATCH_PATH], { cwd: dir });
    execFileSync("git", ["apply", PATCH_PATH], { cwd: dir });
    return {
      mode: "pre-landing",
      wf: readFileSync(join(dir, WORKFLOW_REL), "utf8"),
      tpl: readFileSync(join(dir, TEMPLATE_REL), "utf8"),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("contract-gate-mjs-fix", () => {
  it("reproduces ERR_UNKNOWN_FILE_EXTENSION when node runs run-contract-gate.mjs.txt directly", () => {
    const run = spawnSync(process.execPath, [join(REPO_ROOT, RUNNER_TXT_REL)], {
      encoding: "utf8",
      env: { ...process.env, GITHUB_EVENT_PATH: "" },
    });
    expect(run.status).not.toBe(0);
    expect(run.stderr).toContain("ERR_UNKNOWN_FILE_EXTENSION");
  });

  it("patched workflow and template are valid YAML, byte-identical, and never invoke node on .txt", () => {
    const { wf, tpl } = getPatchedFiles();
    expect(wf).toBe(tpl);
    expect(wf).not.toContain("node patches/proofs-activation-v3/run-contract-gate.mjs.txt");

    const parsed = parse(wf);
    for (const jobId of ["contract-gate-enrolled", "contract-gate-not-enrolled"]) {
      const steps = parsed.jobs[jobId].steps;
      const runStep = steps[steps.length - 1];
      expect(runStep.run).toContain(
        "cp patches/proofs-activation-v3/run-contract-gate.mjs.txt patches/proofs-activation-v3/run-contract-gate.mjs",
      );
      expect(runStep.run).toContain(
        "trap 'rm -f patches/proofs-activation-v3/run-contract-gate.mjs' EXIT",
      );
      expect(runStep.run).toContain(
        "node patches/proofs-activation-v3/run-contract-gate.mjs",
      );
    }
  });

  it("sibling .mjs copy resolves ../../src/lib/contract-gate.js and executes cleanly", () => {
    const mjsPath = join(REPO_ROOT, "patches/proofs-activation-v3/run-contract-gate.mjs");
    const tmpDir = mkdtempSync(join(tmpdir(), "cg-mjs-run-"));
    try {
      const eventPath = join(tmpDir, "event.json");
      const summaryPath = join(tmpDir, "summary.md");
      const preloadPath = join(tmpDir, "preload.mjs");
      const livePr = {
        number: 124,
        user: { login: "octocat", type: "User" },
        head: { ref: "feature/test", sha: "a".repeat(40) },
        base: { ref: "main", sha: "b".repeat(40) },
        body: "human PR",
      };
      writeFileSync(
        eventPath,
        JSON.stringify({
          repository: { default_branch: "main" },
          pull_request: livePr,
        }),
      );
      writeFileSync(
        preloadPath,
        `globalThis.fetch = async () => new Response(JSON.stringify(${JSON.stringify(livePr)}), { status: 200, headers: { 'Content-Type': 'application/json' } });\n`,
      );
      cpSync(join(REPO_ROOT, RUNNER_TXT_REL), mjsPath);
      const run = spawnSync(
        process.execPath,
        ["--import", pathToFileURL(preloadPath).href, mjsPath],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            EXPECTED_ENROLLED: "false",
            GITHUB_EVENT_PATH: eventPath,
            GITHUB_REPOSITORY: "JamesMillerBlog/agent-tools",
            GITHUB_SHA: "b".repeat(40),
            GITHUB_STEP_SUMMARY: summaryPath,
            GH_TOKEN: "tok",
          },
        },
      );
      expect(run.status, run.stderr + run.stdout).toBe(0);
      expect(run.stdout).toContain("not enrolled");
      expect(readFileSync(summaryPath, "utf8")).toContain("not enrolled");
    } finally {
      if (existsSync(mjsPath)) rmSync(mjsPath, { force: true });
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("self-gate runs package.json npm test and no test spawns ruby/python/perl", () => {
    const selfGate = parse(
      readFileSync(join(REPO_ROOT, ".github/workflows/self-gate.yml"), "utf8"),
    );
    const pkg = JSON.parse(
      readFileSync(join(REPO_ROOT, "package.json"), "utf8"),
    );
    expect(typeof pkg.scripts?.test).toBe("string");
    expect(pkg.scripts.test.length).toBeGreaterThan(0);
    expect(selfGate.jobs?.sdlc?.with?.["test-command"]).toBe(
      "npm ci && npm test",
    );

    const forbidden = new RegExp(
      "\\b(spawnSync|execFileSync|execSync)\\s*\\(\\s*[\"'`](ruby|python3?|perl)[\"'`]",
    );
    const testDir = join(REPO_ROOT, "test");
    const offenders = [];
    for (const entry of readdirSync(testDir, { withFileTypes: true })) {
      if (!entry.isFile() || !/\.(m?js)$/.test(entry.name)) continue;
      const src = readFileSync(join(testDir, entry.name), "utf8");
      if (forbidden.test(src)) offenders.push(entry.name);
    }
    expect(offenders).toEqual([]);
  });
});
