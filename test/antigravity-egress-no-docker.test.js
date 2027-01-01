// @ts-check
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { run as recipeRun } from "../src/commands/recipe.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const WS_INSTANCE = "ws-jam-444-a1b2c3d4";
const cleanups = [];

afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

function makeAuthenticatedCreateHarness(extraEnv) {
  const home = mkdtempSync(join(tmpdir(), "jam444-create-"));
  cleanups.push(home);
  mkdirSync(join(home, ".config/sdlc/ssh"), { recursive: true });
  mkdirSync(join(home, ".ssh"), { recursive: true });
  writeFileSync(join(home, ".config/sdlc/ssh/id_ed25519"), "fixture-only");
  writeFileSync(join(home, ".config/sdlc/private-terms"), "SENTINEL\n", { mode: 0o600 });
  writeFileSync(join(home, ".ssh/known_hosts"), "");

  const calls = [];
  let mintCalls = 0;
  const processRunner = async (command, args) => {
    calls.push({ command, args });
    if (command === "docker" && args[0] === "ps") return "";
    if (command === "docker" && args[0] === "info") return "27.0.0";
    if (command === "docker" && args[0] === "image")
      return '["/usr/local/bin/sdlc-entrypoint"]';
    if (command === "ssh-keygen")
      return "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAItest machine";
    if (command === "docker" && args[0] === "run") return "a".repeat(64);
    throw new Error(`unexpected command: ${command} ${args.join(" ")}`);
  };
  const env = {
    HOME: home,
    ORCA_VM_INSTANCE_ID: WS_INSTANCE,
    SDLC_IMAGE: "sdlc-local",
    SDLC_REPO: "JamesMillerBlog/blog",
    ...extraEnv,
  };
  const mint = async () => {
    mintCalls++;
    return { token: "fixture-tok", expiresAt: "2099-01-01T00:00:00Z" };
  };
  return {
    env,
    calls,
    getMintCalls: () => mintCalls,
    deps: { platform: "darwin", processRunner, mint },
  };
}

describe("REQ-AGD-1: no docker command is invoked in credential-ordering fixtures", () => {
  it("REQ-AGD-1 asserts zero docker calls in both amended test source and live authenticated create() runs", async () => {
    const src = readFileSync(
      join(REPO_ROOT, "test/antigravity-computer-egress-auth.test.js"),
      "utf8",
    );
    expect(src).not.toMatch(/c\.command === "docker" && c\.args\[0\] === "run"/);
    const matches = src.match(/c\.command === "docker"/g) ?? [];
    expect(matches.length).toBeGreaterThanOrEqual(2);

    const unknownHarness = makeAuthenticatedCreateHarness({
      SDLC_AGENT_HARNESS: "unknown",
    });
    const unknownRes = await recipeRun(
      ["create", "mac-docker"],
      { env: unknownHarness.env, stdout: () => {}, stderr: () => {} },
      unknownHarness.deps,
    );
    expect(unknownRes.exitCode).not.toBe(0);
    expect(unknownRes.errors.join("\n")).toMatch(
      /Unsupported SDLC_AGENT_HARNESS:\s*unknown/,
    );
    expect(unknownHarness.calls.some((c) => c.command === "docker")).toBe(false);
    expect(unknownHarness.calls.some((c) => c.command === "/usr/bin/security")).toBe(false);
    expect(unknownHarness.getMintCalls()).toBe(0);

    const badModel = makeAuthenticatedCreateHarness({
      SDLC_AGENT_HARNESS: "antigravity",
      SDLC_AGENT_MODEL: "opencode/glm-5.3",
    });
    const badModelRes = await recipeRun(
      ["create", "mac-docker"],
      { env: badModel.env, stdout: () => {}, stderr: () => {} },
      badModel.deps,
    );
    expect(badModelRes.exitCode).not.toBe(0);
    expect(badModelRes.errors.join("\n")).toMatch(
      /Unsupported Antigravity model:\s*opencode\/glm-5\.3/,
    );
    expect(badModel.calls.some((c) => c.command === "docker")).toBe(false);
    expect(badModel.calls.some((c) => c.command === "/usr/bin/security")).toBe(false);
    expect(badModel.getMintCalls()).toBe(0);
  });
});
