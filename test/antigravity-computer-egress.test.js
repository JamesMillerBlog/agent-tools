// @ts-check
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  run as recipeRun,
  dockerRunArgs,
  credentialPlan,
  antigravityModeFromEnv,
  validateWorkspaceContainer,
} from "../src/commands/recipe.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const SLICE_A_PATCH = join(REPO_ROOT, "patches/jam381-slice-a/image.patch");
const REPO = "JamesMillerBlog/agent-tools";
const WS_INSTANCE = "ws-jam-397-a1b2c3d4";
const WS_CONTAINER = `orca-mac-docker-${WS_INSTANCE}`;

const cleanups = [];
let imageDirCache = null;

afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

function getImageDir() {
  if (imageDirCache) return imageDirCache;
  if (existsSync(join(REPO_ROOT, "image/egress-allow-antigravity"))) {
    imageDirCache = REPO_ROOT;
    return imageDirCache;
  }
  if (!existsSync(SLICE_A_PATCH)) {
    throw new Error(`Missing Slice A image patch: ${SLICE_A_PATCH}`);
  }
  const dir = mkdtempSync(join(tmpdir(), "jam381-c-img-"));
  cleanups.push(dir);
  cpSync(join(REPO_ROOT, "image"), join(dir, "image"), { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["apply", "--check", SLICE_A_PATCH], { cwd: dir });
  execFileSync("git", ["apply", SLICE_A_PATCH], { cwd: dir });
  imageDirCache = dir;
  return imageDirCache;
}

function makeCreateHarness(extraEnv) {
  const home = mkdtempSync(join(tmpdir(), "jam397-create-"));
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

function runEgressIpsSelector(entrypointPath, egressBaseValue) {
  const ep = readFileSync(entrypointPath, "utf8");
  const match = /^egress_ips\(\)\s*\{[\s\S]*?^\}/m.exec(ep);
  if (!match) {
    throw new Error(`Could not locate egress_ips() function in ${entrypointPath}`);
  }
  const scratch = mkdtempSync(join(tmpdir(), "jam397-egress-"));
  cleanups.push(scratch);
  const recordFile = join(scratch, "selected-base.txt");
  const script = [
    "set -eu",
    `RECORD_FILE=${JSON.stringify(recordFile)}`,
    'sed() { eval "last=\\$$#"; printf "%s" "$last" > "$RECORD_FILE"; printf "%s\\n" "api.github.com"; }',
    'getent() { printf "%s\\n" "192.0.2.1 STREAM api.github.com"; }',
    match[0],
    "egress_ips",
  ].join("\n");
  const env = { PATH: process.env.PATH || "/usr/bin:/bin" };
  if (egressBaseValue !== undefined) {
    env.SDLC_EGRESS_BASE = egressBaseValue;
  }
  const res = spawnSync("sh", ["-c", script], { env, encoding: "utf8" });
  const selectedBase = existsSync(recordFile)
    ? readFileSync(recordFile, "utf8")
    : null;
  return {
    status: res.status,
    stdout: res.stdout,
    stderr: res.stderr,
    selectedBase,
  };
}

describe("REQ-AGC-1: per-workspace antigravity placement decision (no shared named computer)", () => {
  it("REQ-AGC-1 enables antigravity mode only for workspace placements with SDLC_AGENT_HARNESS=antigravity and gemini-neon/gemini-helium, failing closed on invalid values or persistent profiles", async () => {
    expect(typeof antigravityModeFromEnv).toBe("function");
    expect(
      antigravityModeFromEnv(
        { SDLC_AGENT_HARNESS: "antigravity", SDLC_AGENT_MODEL: "gemini-neon" },
        WS_INSTANCE,
      ),
    ).toBe(true);
    expect(
      antigravityModeFromEnv(
        { SDLC_AGENT_HARNESS: "antigravity", SDLC_AGENT_MODEL: "gemini-helium" },
        WS_INSTANCE,
      ),
    ).toBe(true);
    expect(antigravityModeFromEnv({}, WS_INSTANCE)).toBe(false);
    expect(antigravityModeFromEnv({ SDLC_AGENT_HARNESS: "pi" }, WS_INSTANCE)).toBe(false);

    expect(() =>
      antigravityModeFromEnv({ SDLC_AGENT_HARNESS: "unknown" }, WS_INSTANCE),
    ).toThrow(/harness|unsupported/i);
    expect(() =>
      antigravityModeFromEnv(
        { SDLC_AGENT_HARNESS: "antigravity", SDLC_AGENT_MODEL: "opencode/glm-5.3" },
        WS_INSTANCE,
      ),
    ).toThrow(/model/i);
    expect(() =>
      antigravityModeFromEnv(
        { SDLC_AGENT_HARNESS: "antigravity", SDLC_AGENT_MODEL: "gemini-neon" },
        "computer",
      ),
    ).toThrow(/persistent|workspace/i);

    // Command-level create() enforcement: rejects unknown harness before starting Docker or minting secrets
    const unknownHarness = makeCreateHarness({ SDLC_AGENT_HARNESS: "unknown" });
    const unknownRes = await recipeRun(
      ["create", "mac-docker"],
      { env: unknownHarness.env, stdout: () => {}, stderr: () => {} },
      unknownHarness.deps,
    );
    expect(unknownRes.exitCode).not.toBe(0);
    expect(unknownRes.data).toBeNull();
    expect(unknownRes.errors.length).toBeGreaterThan(0);
    expect(unknownRes.errors.join("\n")).toMatch(/Unsupported SDLC_AGENT_HARNESS:\s*unknown/);
    expect(
      unknownHarness.calls.some((c) => c.command === "docker" && c.args[0] === "run"),
    ).toBe(false);
    expect(
      unknownHarness.calls.some((c) => c.command === "/usr/bin/security"),
    ).toBe(false);
    expect(unknownHarness.getMintCalls()).toBe(0);

    // Command-level create() enforcement: rejects antigravity with opencode/glm-5.3 before starting Docker
    const badModel = makeCreateHarness({
      SDLC_AGENT_HARNESS: "antigravity",
      SDLC_AGENT_MODEL: "opencode/glm-5.3",
    });
    const badModelRes = await recipeRun(
      ["create", "mac-docker"],
      { env: badModel.env, stdout: () => {}, stderr: () => {} },
      badModel.deps,
    );
    expect(badModelRes.exitCode).not.toBe(0);
    expect(badModelRes.data).toBeNull();
    expect(badModelRes.errors.length).toBeGreaterThan(0);
    expect(badModelRes.errors.join("\n")).toMatch(/Unsupported Antigravity model:\s*opencode\/glm-5\.3/);
    expect(
      badModel.calls.some((c) => c.command === "docker" && c.args[0] === "run"),
    ).toBe(false);
    expect(
      badModel.calls.some((c) => c.command === "/usr/bin/security"),
    ).toBe(false);
    expect(badModel.getMintCalls()).toBe(0);
  });
});

describe("REQ-AGC-2: dockerRunArgs sets SDLC_EGRESS_BASE and tmpfs only for antigravity workspace placements", () => {
  it("REQ-AGC-2 passes SDLC_EGRESS_BASE=/etc/sdlc/egress-allow-antigravity and tmpfs with zero host binds for antigravity workspaces only", () => {
    const agArgs = dockerRunArgs({
      name: WS_CONTAINER,
      instance: WS_INSTANCE,
      repo: REPO,
      image: "img",
      publicKey: "k",
      ticket: "JAM-397",
      harness: "antigravity",
    });
    expect(agArgs).toContain("SDLC_EGRESS_BASE=/etc/sdlc/egress-allow-antigravity");
    expect(agArgs.join(" ")).toMatch(/--tmpfs\s+\/run\/sdlc\/antigravity:.*size=64m/);
    expect(agArgs).toContain("dev.sdlc.harness=antigravity");
    expect(agArgs).not.toContain("--mount");

    expect(() =>
      dockerRunArgs({
        name: WS_CONTAINER,
        instance: WS_INSTANCE,
        repo: REPO,
        image: "img",
        publicKey: "k",
        ticket: "JAM-397",
        harness: "antigravity",
        mounts: [{ source: "/host/secret", target: "/work/secret", readonly: true }],
      }),
    ).toThrow(/bind|mount/i);

    const defaultArgs = dockerRunArgs({
      name: WS_CONTAINER,
      instance: WS_INSTANCE,
      repo: REPO,
      image: "img",
      publicKey: "k",
      ticket: "JAM-397",
    });
    expect(defaultArgs.some((a) => String(a).startsWith("SDLC_EGRESS_BASE="))).toBe(false);
    expect(defaultArgs.join(" ")).not.toContain("/run/sdlc/antigravity");
    expect(credentialPlan(WS_INSTANCE, { harness: "antigravity" }).providerKey).toBe(false);
  });
});

describe("REQ-AGC-3: validateWorkspaceContainer enforces per-workspace egress, tmpfs, and zero-bind isolation", () => {
  it("REQ-AGC-3 allows antigravity egress+tmpfs only for antigravity workspaces and refuses SDLC_EGRESS_ALLOW_HOSTS or host binds", () => {
    expect(typeof validateWorkspaceContainer).toBe("function");
    const id = "a".repeat(64);
    const makeInfo = ({ env, tmpfs = { "/run/sdlc": "rw" }, mounts = [], harnessLabel }) => ({
      Name: `/${WS_CONTAINER}`,
      Id: id,
      Config: {
        Labels: {
          "dev.sdlc.recipe": "mac-docker",
          "dev.sdlc.instance": WS_INSTANCE,
          "dev.sdlc.repo": REPO,
          ...(harnessLabel ? { "dev.sdlc.harness": harnessLabel } : {}),
        },
        Env: env,
      },
      Mounts: mounts,
      HostConfig: {
        Tmpfs: tmpfs,
      },
    });

    expect(() =>
      validateWorkspaceContainer(
        makeInfo({
          env: ["SDLC_EGRESS=enforce", "SDLC_EGRESS_BASE=/etc/sdlc/egress-allow-antigravity"],
          tmpfs: { "/run/sdlc": "rw", "/run/sdlc/antigravity": "rw,size=64m" },
          harnessLabel: "antigravity",
        }),
        { expectedId: id, harness: "antigravity" },
      ),
    ).not.toThrow();

    // Default workspace must refuse antigravity egress base and antigravity tmpfs
    expect(() =>
      validateWorkspaceContainer(
        makeInfo({
          env: ["SDLC_EGRESS=enforce", "SDLC_EGRESS_BASE=/etc/sdlc/egress-allow-antigravity"],
          tmpfs: { "/run/sdlc": "rw" },
        }),
        { expectedId: id },
      ),
    ).toThrow(/egress/i);

    expect(() =>
      validateWorkspaceContainer(
        makeInfo({
          env: ["SDLC_EGRESS=enforce"],
          tmpfs: { "/run/sdlc": "rw", "/run/sdlc/antigravity": "rw,size=64m" },
        }),
        { expectedId: id },
      ),
    ).toThrow(/tmpfs|antigravity/i);

    // Antigravity workspace must refuse SDLC_EGRESS_ALLOW_HOSTS and host binds
    expect(() =>
      validateWorkspaceContainer(
        makeInfo({
          env: [
            "SDLC_EGRESS=enforce",
            "SDLC_EGRESS_BASE=/etc/sdlc/egress-allow-antigravity",
            "SDLC_EGRESS_ALLOW_HOSTS=evil.invalid",
          ],
          tmpfs: { "/run/sdlc": "rw", "/run/sdlc/antigravity": "rw,size=64m" },
          harnessLabel: "antigravity",
        }),
        { expectedId: id, harness: "antigravity" },
      ),
    ).toThrow(/egress/i);

    expect(() =>
      validateWorkspaceContainer(
        makeInfo({
          env: ["SDLC_EGRESS=enforce", "SDLC_EGRESS_BASE=/etc/sdlc/egress-allow-antigravity"],
          tmpfs: { "/run/sdlc": "rw", "/run/sdlc/antigravity": "rw,size=64m" },
          mounts: [{ Type: "bind", Source: "/host", Destination: "/work/h" }],
          harnessLabel: "antigravity",
        }),
        { expectedId: id, harness: "antigravity" },
      ),
    ).toThrow(/bind|mount/i);
  });
});

describe("REQ-AGC-4: entrypoint.sh enforces closed SDLC_EGRESS_BASE whitelist", () => {
  it("REQ-AGC-4 accepts only /etc/sdlc/egress-allow (including unset default) or /etc/sdlc/egress-allow-antigravity and fails closed on any other value", () => {
    const epPath = join(REPO_ROOT, "recipes/mac-docker/entrypoint.sh");
    const chk = spawnSync("sh", ["-n", epPath], { encoding: "utf8" });
    expect(chk.status).toBe(0);

    // Default (unset SDLC_EGRESS_BASE) resolves to /etc/sdlc/egress-allow and succeeds
    const defRes = runEgressIpsSelector(epPath, undefined);
    expect(defRes.status, defRes.stderr).toBe(0);
    expect(defRes.selectedBase).toBe("/etc/sdlc/egress-allow");
    expect(defRes.stdout.trim()).toBe("192.0.2.1");

    // Explicit default allowlist succeeds
    const allowRes = runEgressIpsSelector(epPath, "/etc/sdlc/egress-allow");
    expect(allowRes.status, allowRes.stderr).toBe(0);
    expect(allowRes.selectedBase).toBe("/etc/sdlc/egress-allow");
    expect(allowRes.stdout.trim()).toBe("192.0.2.1");

    // Explicit Antigravity allowlist succeeds
    const agRes = runEgressIpsSelector(epPath, "/etc/sdlc/egress-allow-antigravity");
    expect(agRes.status, agRes.stderr).toBe(0);
    expect(agRes.selectedBase).toBe("/etc/sdlc/egress-allow-antigravity");
    expect(agRes.stdout.trim()).toBe("192.0.2.1");

    // Unsupported paths MUST fail closed without reading any allowlist file
    for (const bad of [
      "/tmp/not-an-approved-base",
      "/etc/passwd",
      "/etc/sdlc/egress-allow-antigravity/extra",
    ]) {
      const badRes = runEgressIpsSelector(epPath, bad);
      expect(badRes.status, `expected failure for ${bad}`).not.toBe(0);
      expect(badRes.stderr).toMatch(/unsupported SDLC_EGRESS_BASE/i);
      expect(badRes.selectedBase).toBeNull();
    }
  });
});

describe("REQ-AGC-5: two-way egress separation in image/egress-allow-antigravity and image/egress-allow", () => {
  it("REQ-AGC-5 keeps opencode.ai, storage.googleapis.com, and wildcards out of antigravity egress and keeps antigravity API hosts out of default egress", () => {
    const dir = getImageDir();
    const agAllow = readFileSync(
      join(dir, "image/egress-allow-antigravity"),
      "utf8",
    );
    const defaultAllow = readFileSync(join(dir, "image/egress-allow"), "utf8");
    const df = readFileSync(join(dir, "image/Dockerfile"), "utf8");
    expect(agAllow).not.toContain("opencode.ai");
    expect(agAllow).not.toContain("storage.googleapis.com");
    expect(agAllow).not.toContain("*");
    expect(agAllow).toMatch(/googleapis\.com/);
    expect(defaultAllow).not.toContain("cloudcode-pa.googleapis.com");
    expect(df).toContain("image/egress-allow-antigravity");
    expect(df).toContain("/etc/sdlc/egress-allow-antigravity");
  });
});
