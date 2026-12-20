import { describe, it, expect, afterEach } from "vitest";
import { mkdtemp, rm, writeFile, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  planWorkerStart,
  parseOptions,
  launcherEnv,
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
describe("deterministic worker placement", () => {
  it("host always chooses Pi codex medium and explicitly local environment", () => {
    const args = planWorkerStart(options);
    expect(model(args)).toBe("openai-codex/gpt-6.1-sol");
    expect(args.slice(0, 4)).toEqual([
      "orchestration",
      "worker-start",
      "--environment",
      "local",
    ]);
    expect(args[args.indexOf("--item") + 1]).toBe("66");
    expect(args[args.indexOf("--agent") + 1]).toBe("pi");
    expect(args[args.indexOf("--effort") + 1]).toBe("medium");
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
    ["--model", "opencode/glm-5.3"],
    ["--model", "opencode-go/glm-5.3"],
    ["--model", "openai-codex/gpt-6.1-sol"],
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
