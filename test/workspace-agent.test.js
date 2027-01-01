// @ts-check
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

const REPO_ROOT = resolve(import.meta.dirname, "..");

describe("REQ-WLA-1: parseWorkspaceAgentArgs validates ticket, repo, harness, and model", () => {
  it("REQ-WLA-1 accepts pi, antigravity (neon/helium), and claude with valid ticket/repo and refuses unknown harness, model, or bind flags", async () => {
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

    expect(
      mod.parseWorkspaceAgentArgs([
        "--ticket", "JAM-431",
        "--repo", "JamesMillerBlog/agent-tools",
        "--harness", "claude",
      ]),
    ).toMatchObject({ harness: "claude", model: "claude-sonnet-5-5" });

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
  });
});

describe("REQ-WLA-2: buildWorkspaceEnv strips host credentials and sets sanitized SDLC env", () => {
  it("REQ-WLA-2 strips GH_TOKEN/API keys/ORCA env and sets SDLC_TICKET, SDLC_REPO, ORCA_VM_INSTANCE_ID, SDLC_AGENT_HARNESS, SDLC_AGENT_MODEL", async () => {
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
  });
});

describe("REQ-WLA-3: launchWorkspaceAgent creates ephemeral container, runs harness, and always destroys on exit", () => {
  it("REQ-WLA-3 invokes recipe create, runs container harness, and runs recipe destroy in finally even on error", async () => {
    const mod = await import("../src/lib/workspace-agent.js");
    const steps = [];
    const runRecipe = vi.fn(async (args) => {
      steps.push(`recipe:${args[0]}`);
      return { exitCode: 0, data: { container: "orca-mac-docker-ws-jam-431-deadbeef" } };
    });
    const runHarness = vi.fn(async () => {
      steps.push("harness");
      throw new Error("simulated harness failure");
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
    ).rejects.toThrow("simulated harness failure");

    expect(steps).toEqual(["recipe:create", "harness", "recipe:destroy"]);
  });
});

describe("REQ-WLA-4: harnessCommandFor produces deterministic non-shell argv for all 4 harnesses", () => {
  it("REQ-WLA-4 returns deterministic argv for pi, antigravity neon, antigravity helium, and claude", async () => {
    const mod = await import("../src/lib/workspace-agent.js");
    const pi = mod.harnessCommandFor({ harness: "pi", model: "opencode/glm-5.3" });
    const neon = mod.harnessCommandFor({ harness: "antigravity", model: "gemini-neon" });
    const helium = mod.harnessCommandFor({ harness: "antigravity", model: "gemini-helium" });
    const claude = mod.harnessCommandFor({ harness: "claude", model: "claude-sonnet-5-5" });

    expect(pi[0]).toBe("pi");
    expect(neon[0]).toBe("agy");
    expect(neon).toContain("gemini-neon");
    expect(helium[0]).toBe("agy");
    expect(helium).toContain("gemini-helium");
    expect(claude[0]).toBe("claude");
    expect(claude).toContain("claude-sonnet-5-5");
  });
});

describe("REQ-WLA-5: bin/workspace-agent.mjs CLI fails closed on bad args with zero bind mounts", () => {
  it("REQ-WLA-5 exists, exits 2 on missing --ticket or bad --harness, and contains no host bind mounts", () => {
    const cliPath = join(REPO_ROOT, "bin/workspace-agent.mjs");
    expect(existsSync(cliPath)).toBe(true);
    const src = readFileSync(cliPath, "utf8");
    expect(src).not.toContain("--mount");
    expect(src).not.toContain("GH_TOKEN");

    const bad = spawnSync(process.execPath, [cliPath, "--harness", "bogus"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    expect(bad.status).toBe(2);
  });
});
