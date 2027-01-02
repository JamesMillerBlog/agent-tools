// @ts-check
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import * as sdlcConfig from "../src/lib/sdlc-config.js";
import * as workspaceAgent from "../src/lib/workspace-agent.js";
import { runCli as runWorkspaceAgentCli } from "../bin/workspace-agent.mjs";
import { hostPlacement, planWorkerStart } from "../bin/lib/start-agent.mjs";
import { runCli as runSdlcCli } from "../src/cli.js";
import { run as runWorker } from "../src/commands/worker.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const REPO = "JamesMillerBlog/agent-tools";
const FORBIDDEN_EFFORTS = ["high", "xhigh", "max"];
const ALLOWED_EFFORTS_EXPECTED = ["none", "minimal", "low", "medium"];

const cleanups = [];
afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

function makeTempConfig(obj) {
  const dir = mkdtempSync(join(tmpdir(), "jam453-cfg-"));
  cleanups.push(dir);
  const path = join(dir, "config.json");
  writeFileSync(path, JSON.stringify(obj, null, 2));
  return path;
}

describe("REQ-ECAP-1: shared ALLOWED_EFFORTS constant and helpers cap effort and model variants at medium", () => {
  it("REQ-ECAP-1 exports ALLOWED_EFFORTS=[none,minimal,low,medium], validates defaults, and rejects high/xhigh/max efforts and model variants", () => {
    expect([...sdlcConfig.ALLOWED_EFFORTS]).toEqual(ALLOWED_EFFORTS_EXPECTED);
    for (const bad of FORBIDDEN_EFFORTS) {
      expect(sdlcConfig.ALLOWED_EFFORTS).not.toContain(bad);
    }

    const assertAllowedEffort = /** @type {any} */ (sdlcConfig).assertAllowedEffort;
    const assertNoHighEffortModelVariant = /** @type {any} */ (sdlcConfig)
      .assertNoHighEffortModelVariant;
    expect(typeof assertAllowedEffort).toBe("function");
    expect(typeof assertNoHighEffortModelVariant).toBe("function");

    for (const ok of ALLOWED_EFFORTS_EXPECTED) {
      expect(() => assertAllowedEffort(ok, "roles.planner.effort")).not.toThrow();
    }
    for (const bad of [...FORBIDDEN_EFFORTS, "High", "XHIGH", "MAX", "ultra", ""]) {
      expect(() => assertAllowedEffort(bad, "roles.planner.effort")).toThrow(
        sdlcConfig.SdlcConfigError,
      );
      expect(() => assertAllowedEffort(bad, "roles.planner.effort")).toThrow(
        /roles\.planner\.effort/,
      );
    }

    for (const okModel of [
      "gemini-neon",
      "gemini-helium",
      "gemini-helium-medium",
      "opencode/glm-5.3",
      "openai-codex/gpt-6.1-sol",
      "claude-sonnet-5-5",
    ]) {
      expect(() =>
        assertNoHighEffortModelVariant(okModel, "roles.builder.model"),
      ).not.toThrow();
    }

    for (const badModel of [
      "gemini-neon-high",
      "gemini-neon-xhigh",
      "gemini-neon-max",
      "gemini-helium-high",
      "Gemini Neon (High)",
      "Gemini Helium (XHigh)",
      "opencode/glm-5.3-high",
      "openai-codex/gpt-6.1-sol-xhigh",
      "claude-sonnet-5-5-max",
    ]) {
      expect(() =>
        assertNoHighEffortModelVariant(badModel, "roles.reviewer.model"),
      ).toThrow(sdlcConfig.SdlcConfigError);
      expect(() =>
        assertNoHighEffortModelVariant(badModel, "roles.reviewer.model"),
      ).toThrow(/roles\.reviewer\.model/);
    }

    // Current repository defaults still validate cleanly
    const res = sdlcConfig.validateSdlcConfig(sdlcConfig.DEFAULT_SDLC_CONFIG);
    expect(res.config).toEqual(sdlcConfig.DEFAULT_SDLC_CONFIG);
  });
});

describe("REQ-ECAP-2: validateSdlcConfig rejects high/xhigh/max and high-effort model variants in every role, host, and container section", () => {
  it("REQ-ECAP-2 rejects high/xhigh/max and high-effort model variants in host.workers, host.fallback, container.workers, and roles.{planner,builder,reviewer}, naming the offending role", () => {
    for (const effort of FORBIDDEN_EFFORTS) {
      // host.workers
      expect(() =>
        sdlcConfig.validateSdlcConfig({
          version: 1,
          host: {
            workers: { agent: "antigravity", model: "gemini-helium", effort },
          },
        }),
      ).toThrow(/host\.workers\.effort/);

      // host.fallback[0]
      expect(() =>
        sdlcConfig.validateSdlcConfig({
          version: 1,
          host: {
            fallback: [
              { agent: "pi", model: "openai-codex/gpt-6.1-sol", effort },
            ],
          },
        }),
      ).toThrow(/host\.fallback\[0\]\.effort/);

      // container.workers
      expect(() =>
        sdlcConfig.validateSdlcConfig({
          version: 1,
          container: {
            workers: { agent: "pi", model: "opencode/glm-5.3", effort },
          },
        }),
      ).toThrow(/container\.workers\.effort/);

      // roles: planner, builder, reviewer
      for (const role of ["planner", "builder", "reviewer"]) {
        expect(() =>
          sdlcConfig.validateSdlcConfig({
            version: 1,
            roles: {
              [role]: {
                harness: "antigravity",
                model: "gemini-neon",
                effort,
              },
            },
          }),
        ).toThrow(new RegExp(`roles\\.${role}\\.effort`));
      }
    }

    // High-effort model variant names rejected in host, container, and every role
    expect(() =>
      sdlcConfig.validateSdlcConfig({
        version: 1,
        host: {
          workers: {
            agent: "antigravity",
            model: "gemini-neon-high",
            effort: "medium",
          },
        },
      }),
    ).toThrow(/host\.workers\.model/);

    expect(() =>
      sdlcConfig.validateSdlcConfig({
        version: 1,
        container: {
          workers: {
            agent: "pi",
            model: "opencode/glm-5.3-xhigh",
            effort: "medium",
          },
        },
      }),
    ).toThrow(/container\.workers\.model/);

    for (const role of ["planner", "builder", "reviewer"]) {
      expect(() =>
        sdlcConfig.validateSdlcConfig({
          version: 1,
          roles: {
            [role]: {
              harness: "antigravity",
              model: "Gemini Neon (High)",
              effort: "medium",
            },
          },
        }),
      ).toThrow(new RegExp(`roles\\.${role}\\.model`));
    }

    // Allowed efforts (none/minimal/low/medium) validate across host, container, and roles
    for (const effort of ALLOWED_EFFORTS_EXPECTED) {
      expect(() =>
        sdlcConfig.validateSdlcConfig({
          version: 1,
          host: {
            workers: { agent: "antigravity", model: "gemini-helium", effort },
            fallback: [
              { agent: "pi", model: "openai-codex/gpt-6.1-sol", effort },
              { agent: "claude", model: "claude-sonnet-5-5", effort: "medium" },
            ],
          },
          container: {
            workers: { agent: "pi", model: "opencode/glm-5.3", effort },
          },
          roles: {
            planner: { harness: "antigravity", model: "gemini-neon", effort },
            builder: { harness: "antigravity", model: "gemini-helium", effort },
            reviewer: { harness: "pi", model: "opencode/glm-5.3", effort },
          },
        }),
      ).not.toThrow();
    }
  });
});

describe("REQ-ECAP-3: sdlc config validate CLI exits non-zero naming the offending role", () => {
  it("REQ-ECAP-3 exits 1 with role name on effort above medium and exits 0 on valid defaults and medium roles", async () => {
    const validPath = makeTempConfig({
      ...sdlcConfig.DEFAULT_SDLC_CONFIG,
      roles: {
        planner: { harness: "antigravity", model: "gemini-neon", effort: "medium" },
        builder: { harness: "antigravity", model: "gemini-helium", effort: "medium" },
        reviewer: { harness: "pi", model: "opencode/glm-5.3", effort: "low" },
      },
    });
    const okRes = spawnSync(join(REPO_ROOT, "bin/sdlc"), ["config", "validate"], {
      encoding: "utf8",
      env: { ...process.env, SDLC_CONFIG: validPath },
    });
    expect(okRes.status, okRes.stderr).toBe(0);

    for (const [label, cfg, expectedPattern] of [
      [
        "planner xhigh",
        {
          version: 1,
          roles: {
            planner: { harness: "antigravity", model: "gemini-neon", effort: "xhigh" },
          },
        },
        /roles\.planner\.effort/,
      ],
      [
        "builder high",
        {
          version: 1,
          roles: {
            builder: { harness: "antigravity", model: "gemini-helium", effort: "high" },
          },
        },
        /roles\.builder\.effort/,
      ],
      [
        "reviewer max",
        {
          version: 1,
          roles: {
            reviewer: { harness: "pi", model: "opencode/glm-5.3", effort: "max" },
          },
        },
        /roles\.reviewer\.effort/,
      ],
      [
        "container high",
        {
          version: 1,
          container: {
            workers: { agent: "pi", model: "opencode/glm-5.3", effort: "high" },
          },
        },
        /container\.workers\.effort/,
      ],
    ]) {
      const badPath = makeTempConfig(cfg);
      let stdout = "";
      let stderr = "";
      const code = await runSdlcCli(["config", "validate", "--json"], {
        cwd: REPO_ROOT,
        env: { SDLC_CONFIG: badPath },
        stdout: (t) => { stdout += t; },
        stderr: (t) => { stderr += t; },
      });
      expect(code, String(label)).toBe(1);
      const parsed = JSON.parse(stdout);
      expect(parsed.ok, String(label)).toBe(false);
      expect(parsed.errors.join(" "), String(label)).toMatch(/** @type {RegExp} */ (expectedPattern));
      expect(stderr).toBe("");
    }
  });
});

describe("REQ-ECAP-4: workspace-agent, start-agent, and sdlc worker enforce the shared medium effort cap", () => {
  it("REQ-ECAP-4 refuses high/xhigh/max efforts and high-effort model variants in workspace-agent, start-agent, and sdlc worker", async () => {
    // 1. HARNESS_DEFAULTS declare defaultEffort: "medium"
    expect(/** @type {any} */ (workspaceAgent.HARNESS_DEFAULTS.pi).defaultEffort).toBe("medium");
    expect(/** @type {any} */ (workspaceAgent.HARNESS_DEFAULTS.antigravity).defaultEffort).toBe("medium");

    // 2. parseWorkspaceAgentArgs accepts allowed efforts and rejects high/xhigh/max
    for (const ok of ALLOWED_EFFORTS_EXPECTED) {
      const parsed = workspaceAgent.parseWorkspaceAgentArgs([
        "--ticket", "JAM-453",
        "--repo", REPO,
        "--harness", "antigravity",
        "--model", "gemini-neon",
        "--effort", ok,
      ]);
      expect(/** @type {any} */ (parsed).effort).toBe(ok);
    }

    for (const bad of FORBIDDEN_EFFORTS) {
      expect(() =>
        workspaceAgent.parseWorkspaceAgentArgs([
          "--ticket", "JAM-453",
          "--repo", REPO,
          "--harness", "antigravity",
          "--model", "gemini-neon",
          "--effort", bad,
        ]),
      ).toThrow(workspaceAgent.WorkspaceAgentError);

      expect(() =>
        workspaceAgent.harnessCommandFor({
          harness: "antigravity",
          model: "gemini-neon",
          /** @type {any} */ effort: bad,
        }),
      ).toThrow(workspaceAgent.WorkspaceAgentError);

      // CLI exits 2 without invoking recipe or docker
      let stderrText = "";
      const code = await runWorkspaceAgentCli(
        [
          "--ticket", "JAM-453",
          "--repo", REPO,
          "--harness", "antigravity",
          "--model", "gemini-neon",
          "--effort", bad,
        ],
        {
          sdlcPath: "/nonexistent/sdlc",
          dockerBin: "/nonexistent/docker",
          stderr: { write: (m) => { stderrText += m; } },
        },
      );
      expect(code).toBe(2);
      expect(stderrText).toMatch(/effort|medium/i);
    }

    // High-effort model variant rejected in workspace-agent too
    expect(() =>
      workspaceAgent.parseWorkspaceAgentArgs([
        "--ticket", "JAM-453",
        "--repo", REPO,
        "--harness", "antigravity",
        "--model", "gemini-neon-high",
      ]),
    ).toThrow(workspaceAgent.WorkspaceAgentError);

    // Explicit allowed effort passed into harnessCommandFor forwards harness flag cleanly
    // (JAM-461: agy 1.6.4 encodes medium in the model variant name and omits --effort)
    expect(
      workspaceAgent.harnessCommandFor({
        harness: "antigravity",
        model: "gemini-neon",
        /** @type {any} */ effort: "medium",
      }),
    ).toEqual(["agy", "--model", "Gemini Neon (Medium)"]);
    expect(
      workspaceAgent.harnessCommandFor({
        harness: "pi",
        model: "opencode/glm-5.3",
        /** @type {any} */ effort: "low",
      }),
    ).toEqual(["pi", "--model", "opencode/glm-5.3", "--thinking", "low"]);

    // (b) Pi maps effort "none" -> "--thinking off" in workspace-agent and sdlc worker
    expect(
      workspaceAgent.harnessCommandFor({
        harness: "pi",
        model: "opencode/glm-5.3",
        /** @type {any} */ effort: "none",
      }),
    ).toEqual(["pi", "--model", "opencode/glm-5.3", "--thinking", "off"]);

    // (c) antigravity (agy 1.6.4) rejects non-medium allowed efforts (none/minimal/low) in harnessCommandFor with WorkspaceAgentError exit 2
    for (const nonMedium of ["none", "minimal", "low"]) {
      try {
        workspaceAgent.harnessCommandFor({
          harness: "antigravity",
          model: "gemini-neon",
          /** @type {any} */ effort: nonMedium,
        });
        expect.fail(`expected harnessCommandFor to reject ${nonMedium} for antigravity`);
      } catch (err) {
        expect(err).toBeInstanceOf(workspaceAgent.WorkspaceAgentError);
        expect(/** @type {any} */ (err).exitCode).toBe(2);
      }
    }

    // (a) launchWorkspaceAgent enforces default "medium" when --effort is omitted (agy uses medium variant name with no --effort; pi uses --thinking medium)
    const recipeOk = JSON.stringify({
      userData: { containerId: "a".repeat(64) },
      connection: { projectRoot: "/work/agent-tools" },
    });
    for (const [harness, model, expectedArgv] of [
      ["antigravity", "gemini-helium", ["agy", "--model", "Gemini Helium (Medium)"]],
      ["pi", "opencode/glm-5.3", ["pi", "--model", "opencode/glm-5.3", "--thinking", "medium"]],
    ]) {
      let seenArgv = null;
      await workspaceAgent.launchWorkspaceAgent(
        { ticket: "JAM-453", repo: REPO, harness, model },
        {
          runRecipe: async (args) => ({ exitCode: 0, stdout: args[0] === "create" ? recipeOk : "{}" }),
          runHarness: async (ctx) => { seenArgv = ctx.argv; return { exitCode: 0 }; },
        },
      );
      expect(seenArgv).toEqual(expectedArgv);
    }

    // (b) sdlc worker start --effort none maps to Pi --thinking off in Docker exec argv
    const wkHome = mkdtempSync(join(tmpdir(), "jam453-wk-"));
    cleanups.push(wkHome);
    const wkTask = join(wkHome, "task.txt");
    writeFileSync(wkTask, "Verify thinking flag mapping.");
    let capturedDockerArgs = null;
    const wkRes = await runWorker(
      ["start", "--repo", "JamesMillerBlog/blog", "--ticket", "JAM-453", "--task-file", wkTask, "--effort", "none"],
      { cwd: REPO_ROOT, env: { HOME: wkHome }, json: true, stdout() {}, stderr() {} },
      {
        approveContract: async () => ({}),
        recipe: async ([op]) =>
          op === "create"
            ? { exitCode: 0, errors: [], data: { userData: { containerId: "b".repeat(64), instanceId: "w" }, connection: { projectRoot: "/work/blog" } } }
            : { exitCode: 0, errors: [], data: { removed: 1 } },
        processRunner: async () => "",
        streamRunner: async (args, log) => {
          capturedDockerArgs = args;
          await log('{"type":"message_end","message":{"role":"assistant","stopReason":"stop"}}\n');
          return 0;
        },
      },
    );
    expect(wkRes.exitCode, JSON.stringify(wkRes)).toBe(0);
    expect(capturedDockerArgs).toBeTruthy();
    const thinkIdx = capturedDockerArgs.indexOf("--thinking");
    expect(thinkIdx).toBeGreaterThan(-1);
    expect(capturedDockerArgs[thinkIdx + 1]).toBe("off");

    // 3. bin/lib/start-agent.mjs refuses unvalidated config carrying effort above medium
    for (const bad of FORBIDDEN_EFFORTS) {
      const badHostCfg = {
        ...sdlcConfig.DEFAULT_SDLC_CONFIG,
        host: {
          ...sdlcConfig.DEFAULT_SDLC_CONFIG.host,
          workers: { agent: "antigravity", model: "gemini-helium", effort: bad },
        },
      };
      expect(() => hostPlacement(null, badHostCfg)).toThrow(/host\.workers\.effort|effort/i);

      const badContainerCfg = {
        ...sdlcConfig.DEFAULT_SDLC_CONFIG,
        container: {
          workers: { agent: "pi", model: "opencode/glm-5.3", effort: bad },
        },
      };
      expect(() =>
        planWorkerStart(
          {
            target: "worker-box",
            repo: REPO,
            ticket: "JAM-453",
            spec: "/tmp/spec.md",
            item: "1",
          },
          { computer: "worker-box", verified: true, effort: "medium" },
          "deadbeef",
          null,
          badContainerCfg,
        ),
      ).toThrow(/container\.workers\.effort|effort/i);
    }

    // 4. src/commands/worker.js refuses --effort high/xhigh/max
    for (const bad of FORBIDDEN_EFFORTS) {
      const res = await runWorker(
        [
          "start",
          "--repo", REPO,
          "--ticket", "JAM-453",
          "--task-file", "/tmp/nonexistent-spec.md",
          "--effort", bad,
        ],
        { cwd: REPO_ROOT, env: {}, json: true, stdout() {}, stderr() {} },
      );
      expect(res.exitCode).toBe(2);
    }
  });
});

describe("REQ-ECAP-5: single shared effort policy across validator, launchers, and docs/config.md", () => {
  it("REQ-ECAP-5 imports shared effort validation in launchers and documents the medium cap in docs/config.md", () => {
    const wsSrc = readFileSync(join(REPO_ROOT, "src/lib/workspace-agent.js"), "utf8");
    const saSrc = readFileSync(join(REPO_ROOT, "bin/lib/start-agent.mjs"), "utf8");
    const wkSrc = readFileSync(join(REPO_ROOT, "src/commands/worker.js"), "utf8");
    const doc = readFileSync(join(REPO_ROOT, "docs/config.md"), "utf8");
    const launchDoc = readFileSync(join(REPO_ROOT, "docs/launch.md"), "utf8");

    expect(wsSrc).toContain("./sdlc-config.js");
    expect(wsSrc).toContain("assertAllowedEffort");
    expect(saSrc).toContain("assertAllowedEffort");
    expect(wkSrc).toContain("../lib/sdlc-config.js");
    expect(wkSrc).toContain("ALLOWED_EFFORTS");

    expect(doc).toMatch(/none.*minimal.*low.*medium/i);
    expect(doc).not.toMatch(/Allowed efforts.*high/i);
    expect(launchDoc).not.toContain("--effort off");
    expect(launchDoc).not.toMatch(/--thinking\s*\([^)]*high/i);
    expect(launchDoc).toMatch(/none.*off/i);
  });
});
