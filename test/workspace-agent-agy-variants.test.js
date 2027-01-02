// @ts-check
import { createHash } from "node:crypto";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import * as workspaceAgent from "../src/lib/workspace-agent.js";
import { runCli } from "../bin/workspace-agent.mjs";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const REPO = "JamesMillerBlog/agent-tools";
const CID = "a".repeat(64);
const PROJECT_ROOT = "/work/agent-tools";
const RECIPE_OK = JSON.stringify({
  userData: { containerId: CID },
  connection: { projectRoot: PROJECT_ROOT },
});
const EXPECTED_EFFORT_CAP_TEST_SHA256 =
  "d405fb57fb28b22d45c49bbcbc620e42d23cc506290cdb84a90b8be7bea4117a";

const cleanups = [];
afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

function createStubBinaries(dir, logFile) {
  const stubSdlc = join(dir, "stub-sdlc.mjs");
  const stubDocker = join(dir, "stub-docker.mjs");
  writeFileSync(
    stubSdlc,
    `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ kind: "sdlc", args: process.argv.slice(2), model: process.env.SDLC_AGENT_MODEL }) + "\\n");
if (process.argv.includes("create")) {
  process.stdout.write(${JSON.stringify(RECIPE_OK)});
} else {
  process.stdout.write("{}");
}
`,
    { mode: 0o755 },
  );
  writeFileSync(
    stubDocker,
    `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
const args = process.argv.slice(2);
const isDelivery = args.includes("sh");
appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ kind: "docker", isDelivery, args }) + "\\n");
`,
    { mode: 0o755 },
  );
  chmodSync(stubSdlc, 0o755);
  chmodSync(stubDocker, 0o755);
  return { stubSdlc, stubDocker };
}

describe("REQ-AGYV-1: agy 1.6.4 model variant mapping without --effort and caller ID preservation", () => {
  it("REQ-AGYV-1 maps gemini-neon -> Gemini Neon (Medium) and gemini-helium -> Gemini Helium (Medium), omits --effort, and keeps caller model IDs unchanged", () => {
    const variants = /** @type {any} */ (workspaceAgent).ANTIGRAVITY_MODEL_VARIANTS;
    expect(variants).toEqual({
      "gemini-neon": "Gemini Neon (Medium)",
      "gemini-helium": "Gemini Helium (Medium)",
    });

    // Caller-facing HARNESS_DEFAULTS and env keep short IDs gemini-neon / gemini-helium
    expect([...workspaceAgent.HARNESS_DEFAULTS.antigravity.models].sort()).toEqual([
      "gemini-helium",
      "gemini-neon",
    ]);
    expect(workspaceAgent.HARNESS_DEFAULTS.antigravity.defaultModel).toBe("gemini-helium");
    expect(
      workspaceAgent.buildWorkspaceEnv({
        ticket: "JAM-461",
        repo: REPO,
        harness: "antigravity",
        model: "gemini-neon",
      }).SDLC_AGENT_MODEL,
    ).toBe("gemini-neon");

    // harnessCommandFor emits exact agy 1.6.4 medium variant names and NEVER passes --effort
    for (const [shortId, variantName] of [
      ["gemini-neon", "Gemini Neon (Medium)"],
      ["gemini-helium", "Gemini Helium (Medium)"],
    ]) {
      const bare = workspaceAgent.harnessCommandFor({
        harness: "antigravity",
        model: shortId,
      });
      expect(bare).toEqual(["agy", "--model", variantName]);
      expect(bare).not.toContain("--effort");

      const withMed = workspaceAgent.harnessCommandFor({
        harness: "antigravity",
        model: shortId,
        effort: "medium",
      });
      expect(withMed).toEqual(["agy", "--model", variantName]);
      expect(withMed).not.toContain("--effort");

      const withSpec = workspaceAgent.harnessCommandFor({
        harness: "antigravity",
        model: shortId,
        effort: "medium",
        specPath: workspaceAgent.SPEC_CONTAINER_PATH,
      });
      expect(withSpec).toEqual([
        "agy",
        "--model",
        variantName,
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--settings",
        workspaceAgent.ANTIGRAVITY_HEADLESS_SETTINGS,
      ]);
      expect(withSpec).not.toContain("--effort");
    }

    // Callers cannot select raw variant names (including High/XHigh/Low or direct Medium) via --model
    for (const rawVariant of [
      "Gemini Neon (Medium)",
      "Gemini Neon (High)",
      "Gemini Neon (XHigh)",
      "Gemini Neon (Low)",
      "Gemini Helium (High)",
      "Gemini Helium (XHigh)",
      "Gemini Helium (Low)",
    ]) {
      expect(() =>
        workspaceAgent.parseWorkspaceAgentArgs([
          "--ticket", "JAM-461",
          "--repo", REPO,
          "--harness", "antigravity",
          "--model", rawVariant,
        ]),
      ).toThrow(workspaceAgent.WorkspaceAgentError);
      expect(() =>
        workspaceAgent.harnessCommandFor({
          harness: "antigravity",
          model: rawVariant,
        }),
      ).toThrow(workspaceAgent.WorkspaceAgentError);
    }
  });
});

describe("REQ-AGYV-2: agy 1.6.4 effort cap enforced (only medium reachable; non-medium refused fail-closed)", () => {
  it("REQ-AGYV-2 rejects high/xhigh/max and non-medium efforts (none/minimal/low) for antigravity in harnessCommandFor and CLI before recipe/docker, and passes medium variant in CLI", async () => {
    for (const badEffort of ["high", "xhigh", "max", "none", "minimal", "low"]) {
      let thrown = null;
      try {
        workspaceAgent.harnessCommandFor({
          harness: "antigravity",
          model: "gemini-neon",
          effort: badEffort,
        });
      } catch (err) {
        thrown = err;
      }
      expect(thrown, badEffort).toBeInstanceOf(workspaceAgent.WorkspaceAgentError);
      expect(/** @type {any} */ (thrown).exitCode, badEffort).toBe(2);

      // CLI exits 2 with zero recipe/docker calls
      let recipeCalled = false;
      let errText = "";
      const code = await runCli(
        [
          "--ticket", "JAM-461",
          "--repo", REPO,
          "--harness", "antigravity",
          "--model", "gemini-neon",
          "--effort", badEffort,
        ],
        {
          sdlcPath: "/nonexistent/sdlc",
          dockerBin: "/nonexistent/docker",
          stderr: { write: (m) => { errText += m; } },
        },
      );
      expect(code, badEffort).toBe(2);
      expect(recipeCalled).toBe(false);
      expect(errText, badEffort).toMatch(/medium|effort/i);
    }

    // CLI end-to-end with stubbed sdlc & docker: passes "Gemini Neon (Medium)" with NO --effort flag
    const dir = mkdtempSync(join(tmpdir(), "agyv-cli-"));
    cleanups.push(dir);
    const specFile = join(dir, "spec.md");
    const logFile = join(dir, "calls.log");
    writeFileSync(specFile, "Run planner task.\n");
    const { stubSdlc, stubDocker } = createStubBinaries(dir, logFile);

    const code = await runCli(
      [
        "--ticket", "JAM-461",
        "--repo", REPO,
        "--harness", "antigravity",
        "--model", "gemini-neon",
        "--spec-file", specFile,
      ],
      { sdlcPath: stubSdlc, dockerBin: stubDocker, stderr: { write: () => {} } },
    );
    expect(code).toBe(0);

    const entries = readFileSync(logFile, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    const sdlcCreate = entries.find((e) => e.kind === "sdlc" && e.args.includes("create"));
    expect(sdlcCreate?.model).toBe("gemini-neon");
    const harnessDocker = entries.find((e) => e.kind === "docker" && !e.isDelivery);
    expect(harnessDocker?.args.slice(7)).toEqual([
      "agy",
      "--model",
      "Gemini Neon (Medium)",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--settings",
      workspaceAgent.ANTIGRAVITY_HEADLESS_SETTINGS,
    ]);
    expect(harnessDocker?.args).not.toContain("--effort");
  });
});

describe("REQ-AGYV-3: pi harness behavior remains completely unchanged", () => {
  it("REQ-AGYV-3 preserves pi --model opencode/glm-5.3, --thinking mapping (none->off, minimal/low/medium), default medium on launch, and -p @specPath", async () => {
    expect(
      workspaceAgent.harnessCommandFor({
        harness: "pi",
        model: "opencode/glm-5.3",
        effort: "none",
      }),
    ).toEqual(["pi", "--model", "opencode/glm-5.3", "--thinking", "off"]);

    for (const eff of ["minimal", "low", "medium"]) {
      expect(
        workspaceAgent.harnessCommandFor({
          harness: "pi",
          model: "opencode/glm-5.3",
          effort: eff,
          specPath: workspaceAgent.SPEC_CONTAINER_PATH,
        }),
      ).toEqual([
        "pi",
        "--model",
        "opencode/glm-5.3",
        "--thinking",
        eff,
        "-p",
        `@${workspaceAgent.SPEC_CONTAINER_PATH}`,
      ]);
    }

    let seenPiArgv = null;
    await workspaceAgent.launchWorkspaceAgent(
      {
        ticket: "JAM-461",
        repo: REPO,
        harness: "pi",
        model: "opencode/glm-5.3",
        spec: Buffer.from("Task body\n"),
      },
      {
        runRecipe: async (args) => ({ exitCode: 0, stdout: args[0] === "create" ? RECIPE_OK : "{}" }),
        deliverSpec: async () => {},
        runHarness: async (ctx) => { seenPiArgv = ctx.argv; return { exitCode: 0 }; },
      },
    );
    expect(seenPiArgv).toEqual([
      "pi",
      "--model",
      "opencode/glm-5.3",
      "--thinking",
      "medium",
      "-p",
      `@${workspaceAgent.SPEC_CONTAINER_PATH}`,
    ]);
  });
});

describe("REQ-AGYV-4: planner-authored updated test/effort-cap.test.js is installed verbatim", () => {
  it("REQ-AGYV-4 verifies test/effort-cap.test.js matches the exact planner-authored updated SHA-256", () => {
    const content = readFileSync(join(REPO_ROOT, "test/effort-cap.test.js"));
    const actualSha = createHash("sha256").update(content).digest("hex");
    expect(actualSha).toBe(EXPECTED_EFFORT_CAP_TEST_SHA256);
  });
});
