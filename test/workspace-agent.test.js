// @ts-check
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it, vi } from "vitest";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const CONTAINER_ID = "a".repeat(64);
const PROJECT_ROOT = "/work/agent-tools";

const cleanups = [];
afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

describe("REQ-WLA-1: parseWorkspaceAgentArgs validates ticket, recipe-aligned repo, and supported harnesses (failing closed on claude until JAM-432)", () => {
  it("REQ-WLA-1 accepts pi and antigravity, rejects claude until JAM-432, rejects owner_name/repo and owner/., and exits 2 from CLI", async () => {
    const mod = await import("../src/lib/workspace-agent.js");
    expect(
      mod.parseWorkspaceAgentArgs([
        "--ticket", "JAM-431",
        "--repo", "JamesMillerBlog/agent-tools",
        "--harness", "antigravity",
        "--model", "gemini-helium",
      ]),
    ).toMatchObject({
      ticket: "JAM-431",
      repo: "JamesMillerBlog/agent-tools",
      harness: "antigravity",
      model: "gemini-helium",
    });

    expect(
      mod.parseWorkspaceAgentArgs([
        "--ticket", "JAM-431",
        "--repo", "JamesMillerBlog/agent-tools",
        "--harness", "pi",
      ]),
    ).toMatchObject({ harness: "pi", model: "opencode/glm-5.3" });

    // Thread 4: claude fails closed with a clear error until JAM-432 provisions Claude CLI & credential
    expect(() =>
      mod.parseWorkspaceAgentArgs([
        "--ticket", "JAM-431",
        "--repo", "JamesMillerBlog/agent-tools",
        "--harness", "claude",
      ]),
    ).toThrow(/claude|JAM-432|unsupported/i);

    // Thread 5: repo validation matches src/commands/recipe.js repository() rules
    expect(() =>
      mod.parseWorkspaceAgentArgs([
        "--ticket", "JAM-431",
        "--repo", "owner_name/repo",
        "--harness", "pi",
      ]),
    ).toThrow(/repo/i);
    expect(() =>
      mod.parseWorkspaceAgentArgs([
        "--ticket", "JAM-431",
        "--repo", "owner/.",
        "--harness", "pi",
      ]),
    ).toThrow(/repo/i);
    expect(() =>
      mod.parseWorkspaceAgentArgs([
        "--ticket", "JAM-431",
        "--repo", "owner/..",
        "--harness", "pi",
      ]),
    ).toThrow(/repo/i);

    expect(() =>
      mod.parseWorkspaceAgentArgs(["--ticket", "BAD", "--repo", "JamesMillerBlog/agent-tools", "--harness", "pi"]),
    ).toThrow(/ticket/i);
    expect(() =>
      mod.parseWorkspaceAgentArgs(["--ticket", "JAM-431", "--repo", "JamesMillerBlog/agent-tools", "--harness", "codex"]),
    ).toThrow(/harness/i);
    expect(() =>
      mod.parseWorkspaceAgentArgs(["--ticket", "JAM-431", "--repo", "JamesMillerBlog/agent-tools", "--harness", "antigravity", "--model", "opencode/glm-5.3"]),
    ).toThrow(/model/i);
    expect(() =>
      mod.parseWorkspaceAgentArgs(["--ticket", "JAM-431", "--repo", "JamesMillerBlog/agent-tools", "--harness", "pi", "--mount", "/host:/work"]),
    ).toThrow(/unknown|mount|bind/i);

    // CLI exit code 2 for invalid repo and unsupported claude harness
    const cliPath = join(REPO_ROOT, "bin/workspace-agent.mjs");
    for (const badArgs of [
      ["--ticket", "JAM-431", "--repo", "owner_name/repo", "--harness", "pi"],
      ["--ticket", "JAM-431", "--repo", "owner/.", "--harness", "pi"],
      ["--ticket", "JAM-431", "--repo", "JamesMillerBlog/agent-tools", "--harness", "claude"],
    ]) {
      const r = spawnSync(process.execPath, [cliPath, ...badArgs], {
        cwd: REPO_ROOT,
        encoding: "utf8",
      });
      expect(r.status, `expected exit 2 for ${badArgs.join(" ")}`).toBe(2);
    }
  });
});

describe("REQ-WLA-2: buildWorkspaceEnv strips host credentials and harnessCommandFor covers pi & antigravity", () => {
  it("REQ-WLA-2 strips host secrets/ORCA env, sets sanitized SDLC env, and returns deterministic non-shell argv while rejecting claude", async () => {
    const mod = await import("../src/lib/workspace-agent.js");
    const env = mod.buildWorkspaceEnv(
      {
        ticket: "JAM-431",
        repo: "JamesMillerBlog/agent-tools",
        harness: "antigravity",
        model: "gemini-neon",
      },
      {
        PATH: "/usr/bin",
        GH_TOKEN: "ghp_secret",
        GITHUB_TOKEN: "ghp_secret2",
        OPENCODE_API_KEY: "oc_secret",
        ANTHROPIC_API_KEY: "sk-ant-secret",
        GEMINI_API_KEY: "gem_secret",
        SDLC_GH_TOKEN: "ghp_secret3",
        SDLC_EGRESS_ALLOW_HOSTS: "evil.invalid",
        ORCA_PAIRING_CODE: "pair",
      },
    );
    expect(env.SDLC_TICKET).toBe("JAM-431");
    expect(env.SDLC_REPO).toBe("JamesMillerBlog/agent-tools");
    expect(env.ORCA_VM_INSTANCE_ID).toMatch(/^ws-jam-431-[a-f0-9]{8}$/);
    expect(env.SDLC_AGENT_HARNESS).toBe("antigravity");
    expect(env.SDLC_AGENT_MODEL).toBe("gemini-neon");
    for (const k of [
      "GH_TOKEN",
      "GITHUB_TOKEN",
      "OPENCODE_API_KEY",
      "ANTHROPIC_API_KEY",
      "GEMINI_API_KEY",
      "SDLC_GH_TOKEN",
      "SDLC_EGRESS_ALLOW_HOSTS",
      "ORCA_PAIRING_CODE",
    ]) {
      expect(env[k], k).toBeUndefined();
    }

    const pi = mod.harnessCommandFor({ harness: "pi", model: "opencode/glm-5.3" });
    const neon = mod.harnessCommandFor({ harness: "antigravity", model: "gemini-neon" });
    const helium = mod.harnessCommandFor({ harness: "antigravity", model: "gemini-helium" });
    expect(pi).toEqual(["pi", "--model", "opencode/glm-5.3"]);
    expect(neon).toEqual(["agy", "--model", "Gemini Neon (Medium)"]);
    expect(helium).toEqual(["agy", "--model", "Gemini Helium (Medium)"]);
    expect(() =>
      mod.harnessCommandFor({ harness: "claude", model: "claude-sonnet-5-5" }),
    ).toThrow(/claude|JAM-432|unsupported/i);
  });
});

describe("REQ-WLA-3: recipe invocation, container identity validation, in-container docker exec, and destroy-in-finally", () => {
  it("REQ-WLA-3 validates containerId and projectRoot from recipe result, executes harness inside container as agent, and always destroys on failure", async () => {
    const mod = await import("../src/lib/workspace-agent.js");
    expect(typeof mod.parseRecipeResult).toBe("function");

    expect(
      mod.parseRecipeResult(
        JSON.stringify({
          userData: { containerId: CONTAINER_ID },
          connection: { projectRoot: PROJECT_ROOT },
        }),
      ),
    ).toEqual({ containerId: CONTAINER_ID, projectRoot: PROJECT_ROOT });

    expect(() =>
      mod.parseRecipeResult(
        JSON.stringify({
          userData: { containerId: "not-a-64-hex-id" },
          connection: { projectRoot: PROJECT_ROOT },
        }),
      ),
    ).toThrow(/container|recipe/i);
    expect(() =>
      mod.parseRecipeResult(
        JSON.stringify({
          userData: { containerId: CONTAINER_ID },
          connection: { projectRoot: "/etc/passwd" },
        }),
      ),
    ).toThrow(/project|recipe/i);

    const steps = [];
    const seenContainers = [];
    const runRecipe = vi.fn(async (args) => {
      steps.push(`recipe:${args.join(" ")}`);
      if (args[0] === "create") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            userData: { containerId: CONTAINER_ID },
            connection: { projectRoot: PROJECT_ROOT },
          }),
        };
      }
      return { exitCode: 0, stdout: "{}" };
    });
    const runHarness = vi.fn(async (info) => {
      steps.push("harness");
      seenContainers.push(info);
      throw new Error("simulated container harness failure");
    });

    await expect(
      mod.launchWorkspaceAgent(
        {
          ticket: "JAM-431",
          repo: "JamesMillerBlog/agent-tools",
          harness: "antigravity",
          model: "gemini-helium",
        },
        { runRecipe, runHarness, env: { PATH: "/usr/bin" } },
      ),
    ).rejects.toThrow("simulated container harness failure");

    expect(steps).toEqual([
      "recipe:create mac-docker",
      "harness",
      "recipe:destroy mac-docker --json",
    ]);
    expect(seenContainers[0]).toMatchObject({
      containerId: CONTAINER_ID,
      projectRoot: PROJECT_ROOT,
      argv: ["agy", "--model", "Gemini Helium (Medium)"],
    });
  });
});

describe("REQ-WLA-4: CLI invokes node bin/sdlc recipe, executes harness inside container via docker exec as agent, and destroys on SIGINT/SIGTERM", () => {
  it("REQ-WLA-4 runs stubbed node bin/sdlc recipe create/destroy and docker exec as agent, and destroys the container when interrupted by SIGINT or SIGTERM", async () => {
    const cliUrl = pathToFileURL(join(REPO_ROOT, "bin/workspace-agent.mjs")).href;

    for (const sig of ["SIGINT", "SIGTERM"]) {
      const dir = mkdtempSync(join(tmpdir(), `wla-${sig.toLowerCase()}-`));
      cleanups.push(dir);
      const logFile = join(dir, "calls.log");
      const readyFile = join(dir, "harness-ready");
      const stubSdlc = join(dir, "stub-sdlc.mjs");
      const stubDocker = join(dir, "stub-docker.sh");

      writeFileSync(
        stubSdlc,
        [
          'import { appendFileSync } from "node:fs";',
          `appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ kind: "sdlc", argv: process.argv.slice(2), instance: process.env.ORCA_VM_INSTANCE_ID }) + "\\n");`,
          'if (process.argv[2] === "recipe" && process.argv[3] === "create") {',
          `  process.stdout.write(JSON.stringify({ userData: { containerId: ${JSON.stringify(CONTAINER_ID)} }, connection: { projectRoot: ${JSON.stringify(PROJECT_ROOT)} } }) + "\\n");`,
          "} else {",
          '  process.stdout.write("{}\\n");',
          "}",
        ].join("\n"),
      );

      writeFileSync(
        stubDocker,
        [
          "#!/bin/sh",
          `printf '{"kind":"docker","args":"%s"}\\n' "$*" >> ${JSON.stringify(logFile)}`,
          `printf 'ready' > ${JSON.stringify(readyFile)}`,
          'trap "exit 130" INT TERM',
          "while :; do sleep 1; done",
        ].join("\n"),
      );
      chmodSync(stubDocker, 0o755);

      const runnerScript = [
        `import { runCli } from ${JSON.stringify(cliUrl)};`,
        "const code = await runCli(",
        '  ["--ticket", "JAM-431", "--repo", "JamesMillerBlog/agent-tools", "--harness", "antigravity", "--model", "gemini-helium"],',
        `  { sdlcPath: ${JSON.stringify(stubSdlc)}, dockerBin: ${JSON.stringify(stubDocker)} },`,
        ");",
        "process.exit(code);",
      ].join("\n");

      const child = spawn(process.execPath, ["--input-type=module", "-e", runnerScript], {
        cwd: REPO_ROOT,
        stdio: ["ignore", "pipe", "pipe"],
      });

      const deadline = Date.now() + 8000;
      while (!existsSync(readyFile) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 40));
      }
      expect(existsSync(readyFile), `stub docker never reached ready for ${sig}`).toBe(true);

      child.kill(sig);
      const exitCode = await new Promise((res, rej) => {
        const t = setTimeout(() => {
          child.kill("SIGKILL");
          rej(new Error(`child hung after ${sig}`));
        }, 8000);
        child.on("close", (code, signal) => {
          clearTimeout(t);
          res({ code, signal });
        });
      });

      expect(exitCode.code === 0).toBe(false);
      const entries = readFileSync(logFile, "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l));

      const createCall = entries.find(
        (e) => e.kind === "sdlc" && e.argv[0] === "recipe" && e.argv[1] === "create",
      );
      const dockerCall = entries.find((e) => e.kind === "docker");
      const destroyCall = entries.find(
        (e) => e.kind === "sdlc" && e.argv[0] === "recipe" && e.argv[1] === "destroy",
      );

      expect(createCall, `${sig}: missing recipe create`).toBeTruthy();
      expect(createCall.argv).toEqual(["recipe", "create", "mac-docker"]);
      expect(dockerCall, `${sig}: missing docker exec`).toBeTruthy();
      expect(dockerCall.args).toContain("exec");
      expect(dockerCall.args).toContain("--user agent");
      expect(dockerCall.args).toContain(`--workdir ${PROJECT_ROOT}`);
      expect(dockerCall.args).toContain(CONTAINER_ID);
      expect(dockerCall.args).toContain("agy --model Gemini Helium (Medium)");
      expect(destroyCall, `${sig}: missing recipe destroy after interrupt`).toBeTruthy();
      expect(destroyCall.argv.slice(0, 3)).toEqual(["recipe", "destroy", "mac-docker"]);
      expect(destroyCall.instance).toBe(createCall.instance);
    }
  });
});

describe("REQ-WLA-5: CLI static safety contract (no bare mac-docker, no host harness spawnSync, no bind mounts)", () => {
  it("REQ-WLA-5 resolves bin/sdlc via process.execPath, uses async spawn for container exec, and contains no bind mounts or GH_TOKEN", () => {
    const cliPath = join(REPO_ROOT, "bin/workspace-agent.mjs");
    expect(existsSync(cliPath)).toBe(true);
    const src = readFileSync(cliPath, "utf8");
    expect(src).toContain("process.execPath");
    expect(src).toContain("bin/sdlc");
    expect(src).toContain("--user");
    expect(src).toContain("agent");
    expect(src).not.toContain("--mount");
    expect(src).not.toContain("GH_TOKEN");
    expect(src).not.toMatch(/\bspawnSync\s*\(/);
  });
});
