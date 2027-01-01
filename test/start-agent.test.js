import { describe, it, expect, afterEach } from "vitest";
import { mkdtemp, rm, writeFile, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  main,
  planWorkerStart,
  parseOptions,
  launcherEnv,
  hostModelStatePath,
  hostPlacement,
  readHostModelState,
  resolveHostConfigSelection,
  RETIRED_SDLC_COMPUTER_MESSAGE,
} from "../bin/lib/start-agent.mjs";
import { DEFAULT_SDLC_CONFIG } from "../src/lib/sdlc-config.js";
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
  computer: "keith-computer",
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
    expect(agent(args)).toBe("antigravity");
    expect(model(args)).toBe("gemini-helium");
    expect(effortAt(args)).toBe("medium");
    expect(args.slice(0, 4)).toEqual([
      "orchestration",
      "worker-start",
      "--environment",
      "local",
    ]);
    expect(args[args.indexOf("--item") + 1]).toBe("66");
  });
  it("proven computer chooses Pi glm medium and computer-local repo", () => {
    const args = planWorkerStart(
      { ...options, target: "keith-computer" },
      proof,
      "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    );
    expect(model(args)).toBe("opencode/glm-5.3");
    expect(args.slice(2, 4)).toEqual(["--on", "keith-computer"]);
    expect(args).toContain("id:aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa");
    expect(args).not.toContain("--item");
    expect(args).not.toContain("66");
  });
  it("refuses glm on host even through direct planner input", () =>
    expect(() =>
      planWorkerStart({ ...options, model: "opencode/glm-5.3" }),
    ).toThrow("overrides"));
  it("never places glm on a host target under any state", () => {
    for (const hostState of ["codex", "sonnet", null, undefined]) {
      const args = planWorkerStart(options, undefined, undefined, hostState);
      expect(model(args)).not.toBe("opencode/glm-5.3");
      expect(effortAt(args)).toBe("medium");
    }
  });
  it("config host.unavailable walks fallback order: antigravity -> pi -> claude", () => {
    const agDown = {
      ...DEFAULT_SDLC_CONFIG,
      host: { ...DEFAULT_SDLC_CONFIG.host, unavailable: ["antigravity"] },
    };
    const agArgs = planWorkerStart(options, undefined, undefined, null, agDown);
    expect(agent(agArgs)).toBe("pi");
    expect(model(agArgs)).toBe("openai-codex/gpt-6.1-sol");
    expect(effortAt(agArgs)).toBe("medium");

    const bothDown = {
      ...DEFAULT_SDLC_CONFIG,
      host: {
        ...DEFAULT_SDLC_CONFIG.host,
        unavailable: ["antigravity", "pi"],
      },
    };
    const cArgs = planWorkerStart(
      options,
      undefined,
      undefined,
      null,
      bothDown,
    );
    expect(agent(cArgs)).toBe("claude");
    expect(model(cArgs)).toBe("claude-sonnet-5-5");
    expect(effortAt(cArgs)).toBe("medium");
  });
  it("deprecated host state codex selects pi codex medium", () => {
    const args = planWorkerStart(options, undefined, undefined, "codex");
    expect(agent(args)).toBe("pi");
    expect(model(args)).toBe("openai-codex/gpt-6.1-sol");
    expect(effortAt(args)).toBe("medium");
  });
  it("deprecated host state sonnet falls back to claude sonnet-5-5 medium only", () => {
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
    expect(() => hostPlacement("opus")).toThrow("codex or sonnet");
    expect(() =>
      planWorkerStart(options, undefined, undefined, "opus"),
    ).toThrow("codex or sonnet");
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
      { ...options, target: "keith-computer" },
      proof,
      "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
      "sonnet",
    );
    expect(agent(args)).toBe("pi");
    expect(model(args)).toBe("opencode/glm-5.3");
    expect(effortAt(args)).toBe("medium");
  });
  it("refuses retired sdlc-computer and points to workspace-agent.mjs with --spec-file", async () => {
    expect(() =>
      planWorkerStart(
        { ...options, target: "sdlc-computer", ticket: "JAM-433" },
        proof,
        "abc",
      ),
    ).toThrow(RETIRED_SDLC_COMPUTER_MESSAGE);
    await expect(
      main(
        [
          "--target",
          "sdlc-computer",
          "--repo",
          "JamesMillerBlog/agent-tools",
          "--item",
          "66",
          "--spec-file",
          "/tmp/does-not-need-to-exist.md",
        ],
        {
          approveContract: async () => {
            throw new Error("approveContract should not be called");
          },
        },
      ),
    ).rejects.toThrow(RETIRED_SDLC_COMPUTER_MESSAGE);
  });
  it("refuses unknown and unproven computer targets", () => {
    expect(() =>
      planWorkerStart({ ...options, target: "unknown" }, proof, "abc"),
    ).toThrow();
    expect(() =>
      planWorkerStart(
        { ...options, target: "keith-computer" },
        undefined,
        "abc",
      ),
    ).toThrow();
    expect(() =>
      planWorkerStart(
        { ...options, target: "keith-computer" },
        { ...proof, evidence: { ...proof.evidence, modelExit: 1 } },
        "abc",
      ),
    ).toThrow();
  });
  it.each([
    ["--agent", "claude"],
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
describe("config file and deprecated host model state file", () => {
  it("uses deprecated state file with deprecation warning ONLY when config file is absent", async () => {
    const base = await mkdtemp(join(tmpdir(), "sdlc-launcher-"));
    directories.push(base);
    const missingConfig = join(base, "no-config.json");
    const stateFile = join(base, "host-model-state");
    await writeFile(stateFile, "sonnet\n");

    const selected = await resolveHostConfigSelection(
      { hostModelState: stateFile },
      { SDLC_CONFIG: missingConfig },
    );
    expect(selected.placement).toEqual({
      agent: "claude",
      model: "claude-sonnet-5-5",
      effort: "medium",
    });
    expect(selected.warnings.some((w) => /deprecated/i.test(w))).toBe(true);
  });
  it("ignores deprecated state file when config file exists", async () => {
    const base = await mkdtemp(join(tmpdir(), "sdlc-launcher-"));
    directories.push(base);
    const configFile = join(base, "config.json");
    const stateFile = join(base, "host-model-state");
    await writeFile(
      configFile,
      JSON.stringify({
        version: 1,
        host: { unavailable: ["antigravity"] },
      }),
    );
    await writeFile(stateFile, "sonnet\n");

    const selected = await resolveHostConfigSelection(
      { hostModelState: stateFile },
      { SDLC_CONFIG: configFile },
    );
    expect(selected.placement).toEqual({
      agent: "pi",
      model: "openai-codex/gpt-6.1-sol",
      effort: "medium",
    });
    expect(selected.warnings.some((w) => /ignoring/i.test(w))).toBe(true);
  });
  it("refuses invalid config value instead of falling back", async () => {
    const base = await mkdtemp(join(tmpdir(), "sdlc-launcher-"));
    directories.push(base);
    const configFile = join(base, "config.json");
    await writeFile(
      configFile,
      JSON.stringify({
        version: 1,
        host: {
          workers: { agent: "pi", model: "opencode/glm-5.3", effort: "medium" },
        },
      }),
    );
    await expect(
      resolveHostConfigSelection({}, { SDLC_CONFIG: configFile }),
    ).rejects.toThrow(/host\.workers\.model/);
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
  it("state file saying sonnet resolves to sonnet with that reason", async () => {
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
  ])("%s falls back to config default (null state) with a note", async (_, key) => {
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
    const resolved = await readHostModelState(path);
    expect(resolved.state).toBe(null);
    expect(resolved.reason).toMatch(/config default/);
  });
  it("unreadable state file falls back to config default with a note", async () => {
    const base = await mkdtemp(join(tmpdir(), "host-model-state-"));
    directories.push(base);
    const parent = join(base, "not-a-directory");
    await writeFile(parent, "sonnet");
    const resolved = await readHostModelState(join(parent, "state"));
    expect(resolved.state).toBe(null);
    expect(resolved.reason).toBe(
      "host model state file missing or unreadable; using config default",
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
    await writeMarker("keith-computer", proof, base);
    expect(await readMarker("keith-computer", base)).toEqual(proof);
    const path = markerPath("keith-computer", base);
    await chmod(path, 0o644);
    await expect(readMarker("keith-computer", base)).rejects.toThrow("unproven");
    await writeFile(path, JSON.stringify({ ...proof, evidence: {} }), {
      mode: 0o600,
    });
    await chmod(path, 0o600);
    await expect(readMarker("keith-computer", base)).rejects.toThrow("unproven");
  });
});
