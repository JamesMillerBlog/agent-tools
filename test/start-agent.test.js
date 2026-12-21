import { describe, it, expect, afterEach } from "vitest";
import { mkdtemp, rm, writeFile, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  planWorkerStart,
  parseOptions,
  launcherEnv,
  hostModelStatePath,
  hostPlacement,
  readHostModelState,
} from "../bin/lib/start-agent.mjs";
import {
  readMarker,
  writeMarker,
  markerPath,
} from "../bin/lib/computer-proof-marker.mjs";
const directories = [];
afterEach(async () => {
  for (const dir of directories.splice(0))
    await rm(dir, { recursive: true, force: true });
});
const proof = {
  schemaVersion: 1,
  computer: "sdlc-computer",
  containerId: "a".repeat(64),
  environmentId: "paired-environment",
  model: "opencode/glm-5.3",
  effort: "medium",
  recordedAt: "2026-12-20T00:00:00.000Z",
  evidence: { restartExit: 0, modelExit: 0, probesExit: 0, manifestExit: 0 },
};
const options = {
  target: "host",
  repo: "agent-tools",
  item: "66",
  spec: "/tmp/synthetic-task.md",
};
const model = (args) => args[args.indexOf("--model") + 1];
const agent = (args) => args[args.indexOf("--agent") + 1];
const effortAt = (args) => args[args.indexOf("--effort") + 1];
describe("deterministic worker placement", () => {
  it("host defaults to antigravity gemini-helium medium and explicitly local environment", () => {
    const args = planWorkerStart(options);
    expect(model(args)).toBe("gemini-helium");
    expect(args.slice(0, 4)).toEqual([
      "orchestration",
      "worker-start",
      "--environment",
      "local",
    ]);
    expect(args[args.indexOf("--item") + 1]).toBe("66");
    expect(args[args.indexOf("--agent") + 1]).toBe("antigravity");
    expect(args[args.indexOf("--effort") + 1]).toBe("medium");
  });
  it("antigravity host plan passes exact flags to orca orchestration worker-start", () => {
    const args = planWorkerStart(options, undefined, undefined, "antigravity");
    expect(args).toEqual([
      "orchestration",
      "worker-start",
      "--environment",
      "local",
      "--worktree",
      "new-child",
      "--repo",
      "agent-tools",
      "--agent",
      "antigravity",
      "--model",
      "gemini-helium",
      "--effort",
      "medium",
      "--item",
      "66",
      "--spec-file",
      "/tmp/synthetic-task.md",
      "--setup",
      "skip",
    ]);
  });
  it("proven computer chooses Pi glm medium and computer-local repo", () => {
    const args = planWorkerStart(
      { ...options, target: "sdlc-computer" },
      proof,
      "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    );
    expect(model(args)).toBe("opencode/glm-5.3");
    expect(args.slice(2, 4)).toEqual(["--on", "sdlc-computer"]);
    expect(args).toContain("id:aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa");
    expect(args).not.toContain("--item");
    expect(args).not.toContain("66");
  });
  it("refuses glm on host even through direct planner input", () =>
    expect(() =>
      planWorkerStart({ ...options, model: "opencode/glm-5.3" }),
    ).toThrow("overrides"));
  it("computer-target plan is unchanged with exact flags", () => {
    const args = planWorkerStart(
      { ...options, target: "sdlc-computer" },
      proof,
      "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    );
    expect(args).toEqual([
      "orchestration",
      "worker-start",
      "--on",
      "sdlc-computer",
      "--worktree",
      "new-child",
      "--repo",
      "id:aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
      "--agent",
      "pi",
      "--model",
      "opencode/glm-5.3",
      "--effort",
      "medium",
      "--spec-file",
      "/tmp/synthetic-task.md",
      "--setup",
      "skip",
    ]);
  });
  it("never places glm on a host target under any state", () => {
    for (const hostState of ["antigravity", "codex", "sonnet", undefined]) {
      const args = planWorkerStart(options, undefined, undefined, hostState);
      expect(model(args)).not.toBe("opencode/glm-5.3");
      expect(effortAt(args)).toBe("medium");
    }
  });
  it("host state codex keeps pi codex medium", () => {
    const args = planWorkerStart(options, undefined, undefined, "codex");
    expect(agent(args)).toBe("pi");
    expect(model(args)).toBe("openai-codex/gpt-6.1-sol");
    expect(effortAt(args)).toBe("medium");
  });
  it("host state sonnet falls back to claude sonnet-5-5 medium only", () => {
    const args = planWorkerStart(options, undefined, undefined, "sonnet");
    expect(agent(args)).toBe("claude");
    expect(model(args)).toBe("claude-sonnet-5-5");
    expect(effortAt(args)).toBe("medium");
    expect(args.slice(0, 4)).toEqual([
      "orchestration",
      "worker-start",
      "--environment",
      "local",
    ]);
  });
  it("refuses unknown host state instead of guessing a model", () => {
    expect(() => hostPlacement("opus")).toThrow(
      "antigravity, codex or sonnet",
    );
    expect(() =>
      planWorkerStart(options, undefined, undefined, "opus"),
    ).toThrow("antigravity, codex or sonnet");
  });
  it("refuses claude with another model even inside the fallback state", () =>
    expect(() =>
      planWorkerStart(
        { ...options, agent: "claude", model: "claude-opus-5-5" },
        undefined,
        undefined,
        "sonnet",
      ),
    ).toThrow("overrides"));
  it("refuses claude when the state does not ask for the fallback", () =>
    expect(() =>
      planWorkerStart(
        { ...options, agent: "claude" },
        undefined,
        undefined,
        "codex",
      ),
    ).toThrow("overrides"));
  it("computer target ignores the host state and stays glm", () => {
    const args = planWorkerStart(
      { ...options, target: "sdlc-computer" },
      proof,
      "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
      "sonnet",
    );
    expect(agent(args)).toBe("pi");
    expect(model(args)).toBe("opencode/glm-5.3");
    expect(effortAt(args)).toBe("medium");
  });
  it("refuses unknown and unproven computer targets", () => {
    expect(() =>
      planWorkerStart({ ...options, target: "unknown" }, proof, "abc"),
    ).toThrow();
    expect(() =>
      planWorkerStart(
        { ...options, target: "sdlc-computer" },
        undefined,
        "abc",
      ),
    ).toThrow();
    expect(() =>
      planWorkerStart(
        { ...options, target: "sdlc-computer" },
        { ...proof, evidence: { ...proof.evidence, modelExit: 1 } },
        "abc",
      ),
    ).toThrow();
  });
  it.each([
    ["--agent", "claude"],
    ["--agent", "antigravity"],
    ["--model", "gemini-helium"],
    ["--model", "opencode/glm-5.3"],
    ["--model", "opencode-go/glm-5.3"],
    ["--model", "openai-codex/gpt-6.1-sol"],
    ["--model", "claude-sonnet-5-5"],
    ["--effort", "high"],
  ])("refuses caller override %s %s", (flag, value) => {
    expect(() =>
      parseOptions([
        "--target",
        "host",
        "--repo",
        "agent-tools",
        "--item",
        "66",
        "--spec-file",
        "/tmp/task",
        flag,
        value,
      ]),
    ).toThrow("overrides");
  });
  it("removes ambient remote selectors and OpenCode key from host launcher child env", () => {
    expect(
      launcherEnv({
        ORCA_ENVIRONMENT: "remote",
        ORCA_PAIRING_CODE: "SYNTHETIC_PAIR",
        ORCA_REMOTE_PAIRING: "SYNTHETIC_PAIR",
        OPENCODE_API_KEY: "SYNTHETIC_KEY",
        PATH: "/bin",
      }),
    ).toEqual({ PATH: "/bin" });
  });
});
describe("host model state file", () => {
  it("state file saying antigravity resolves to the primary with that reason", async () => {
    const base = await mkdtemp(join(tmpdir(), "host-model-state-"));
    directories.push(base);
    const path = join(base, "host-model-state");
    await writeFile(path, "antigravity\n");
    expect(await readHostModelState(path)).toEqual({
      state: "antigravity",
      reason: "antigravity",
    });
  });
  it("state file saying codex resolves to codex with that reason", async () => {
    const base = await mkdtemp(join(tmpdir(), "host-model-state-"));
    directories.push(base);
    const path = join(base, "host-model-state");
    await writeFile(path, "codex\n");
    expect(await readHostModelState(path)).toEqual({
      state: "codex",
      reason: "codex",
    });
  });
  it("state file saying sonnet resolves to the fallback with that reason", async () => {
    const base = await mkdtemp(join(tmpdir(), "host-model-state-"));
    directories.push(base);
    const path = join(base, "host-model-state");
    await writeFile(path, "sonnet");
    expect(await readHostModelState(path)).toEqual({
      state: "sonnet",
      reason: "sonnet",
    });
  });
  it.each([
    ["missing path", null],
    ["absent file", "unset-path"],
    ["garbled value", "garbled-path"],
    ["other model word", "other-word-path"],
  ])("%s fails to the primary antigravity with a note", async (_, key) => {
    const base = await mkdtemp(join(tmpdir(), "host-model-state-"));
    directories.push(base);
    const missing = join(base, key || "unset");
    let path = missing;
    if (key === "garbled-path") {
      path = join(base, "garbled-path");
      await writeFile(path, "opus-4-when-chaotic");
    }
    if (key === "other-word-path") {
      path = join(base, "other-word-path");
      await writeFile(path, "sonnet-medium");
    }
    const resolved = await readHostModelState(key === null ? null : path);
    expect(resolved.state).toBe("antigravity");
    expect(resolved.reason).toMatch(/using primary/);
    if (key === "garbled-path" || key === "other-word-path") {
      expect(resolved.reason).toBe(
        "host model state file value was not antigravity, codex or sonnet; using primary",
      );
    }
  });
  it("unreadable state file fails to the primary antigravity with a note", async () => {
    const base = await mkdtemp(join(tmpdir(), "host-model-state-"));
    directories.push(base);
    const parent = join(base, "not-a-directory");
    await writeFile(parent, "sonnet");
    // ENOTDIR is a real read error even when CI runs as root; chmod(000) is not.
    const resolved = await readHostModelState(join(parent, "state"));
    expect(resolved.state).toBe("antigravity");
    expect(resolved.reason).toBe(
      "host model state file missing or unreadable; using primary",
    );
  });
  it("takes the state path from the option, the env, or neither", () => {
    const env = { START_AGENT_HOST_MODEL_STATE: "/tmp/from-env" };
    expect(hostModelStatePath({ hostModelState: "/tmp/opt" }, env)).toBe(
      "/tmp/opt",
    );
    expect(hostModelStatePath({}, env)).toBe("/tmp/from-env");
    expect(hostModelStatePath({}, {})).toBe(null);
    expect(
      parseOptions([
        "--target",
        "host",
        "--repo",
        "agent-tools",
        "--item",
        "66",
        "--spec-file",
        "/tmp/task",
        "--host-model-state",
        "/tmp/state",
      ]).hostModelState,
    ).toBe("/tmp/state");
  });
});
describe("lifecycle proof receipts", () => {
  it("requires a private complete marker; does not accept absent or widened receipt", async () => {
    const base = await mkdtemp(join(tmpdir(), "computer-marker-"));
    directories.push(base);
    await expect(readMarker("unknown", base)).rejects.toThrow("unproven");
    await writeMarker("sdlc-computer", proof, base);
    expect(await readMarker("sdlc-computer", base)).toEqual(proof);
    const path = markerPath("sdlc-computer", base);
    await chmod(path, 0o644);
    await expect(readMarker("sdlc-computer", base)).rejects.toThrow("unproven");
    await writeFile(path, JSON.stringify({ ...proof, evidence: {} }), {
      mode: 0o600,
    });
    await chmod(path, 0o600);
    await expect(readMarker("sdlc-computer", base)).rejects.toThrow("unproven");
  });
});
