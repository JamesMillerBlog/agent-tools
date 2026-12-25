import { afterEach, describe, expect, it, vi } from "vitest";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  stat,
  rm,
} from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CONTAINER,
  REPO,
  stageRuntime,
  validateComputer,
  createAction,
  refresh,
} from "../bin/container-computer.mjs";
import { CAP_ADD, restoreRuntimeSecrets } from "../src/commands/recipe.js";
import { verifyManifest } from "../bin/lib/computer-verify.mjs";
import {
  artifactVersion,
  artifactOrder,
  safeStartupError,
} from "../bin/lib/computer-startup.mjs";
import { PI_WRAPPER } from "../src/commands/worker.js";
import {
  OPENCODE_GO_BASE_URL,
  configureProvider,
  providerConfig,
  removeLegacyShellExport,
} from "../bin/lib/computer-provider.mjs";

describe("coordinator defaults and lifecycle idempotency", () => {
  it("keeps a running current computer rather than restarting workers", () => {
    expect(createAction({ installed: true, layoutVersion: 3 }, true)).toBe(
      "keep",
    );
    expect(createAction({ installed: true, layoutVersion: 3 }, false)).toBe(
      "start",
    );
    expect(createAction({ installed: true, layoutVersion: 2 }, true)).toBe(
      "install",
    );
  });
});
const dirs = [];
afterEach(async () => {
  for (const dir of dirs.splice(0))
    await rm(dir, { recursive: true, force: true });
});
async function temp() {
  const dir = await mkdtemp(join(tmpdir(), "computer-test-"));
  dirs.push(dir);
  return dir;
}
const id = "a".repeat(64);
function info() {
  return {
    Id: id,
    Name: `/${CONTAINER}`,
    Config: {
      Labels: {
        "dev.sdlc.recipe": "mac-docker",
        "dev.sdlc.instance": "computer",
        "dev.sdlc.repo": REPO,
      },
      Env: ["SDLC_EGRESS=enforce"],
    },
    Mounts: [],
    HostConfig: {
      Tmpfs: { "/run/sdlc": "rw,noexec,nosuid,size=1m,mode=0700" },
      CapDrop: ["ALL"],
      CapAdd: [...CAP_ADD],
      SecurityOpt: ["no-new-privileges", "seccomp=profile"],
      PidsLimit: 1024,
      Memory: 4294967296,
      MemorySwap: 4294967296,
    },
    NetworkSettings: {
      Ports: { "22/tcp": [{ HostIp: "127.0.0.1", HostPort: "55555" }] },
    },
  };
}
describe("computer containment boundary", () => {
  it("accepts only the assigned recipe identity and hardening", () =>
    expect(validateComputer(info(), id)).toEqual(info()));
  it("normalizes Docker inspect CAP_ names without adding permissions", () => {
    const value = info();
    value.HostConfig.CapAdd = CAP_ADD.map((cap) => `CAP_${cap}`);
    expect(validateComputer(value, id)).toEqual(value);
  });
  it.each([
    "identity",
    "mount",
    "capability",
    "seccomp",
    "egress",
    "port",
    "privileged",
    "memory",
  ])("refuses %s widening", (kind) => {
    const value = info();
    if (kind === "identity") value.Id = "b".repeat(64);
    if (kind === "mount")
      value.Mounts.push({ Type: "bind", Destination: "/host" });
    if (kind === "capability") value.HostConfig.CapAdd.push("SYS_ADMIN");
    if (kind === "seccomp")
      value.HostConfig.SecurityOpt = [
        "no-new-privileges",
        "seccomp=unconfined",
      ];
    if (kind === "egress")
      value.Config.Env.push("SDLC_EGRESS_ALLOW_HOSTS=extra.example");
    if (kind === "port")
      value.NetworkSettings.Ports["22/tcp"][0].HostIp = "0.0.0.0";
    if (kind === "privileged") value.HostConfig.Privileged = true;
    if (kind === "memory") value.HostConfig.MemorySwap = -1;
    expect(() => validateComputer(value, id)).toThrow();
  });
});
describe("verified shipped Orca payload", () => {
  it("merges common resources and exact target, rejects altered bytes", async () => {
    const dir = await temp();
    const resources = join(dir, "resources");
    const stage = join(dir, "stage");
    const target = "linux-arm64-glibc";
    await mkdir(join(resources, "orcad-template/targets", target), {
      recursive: true,
    });
    const digest = (text) => createHash("sha256").update(text).digest("hex");
    await mkdir(join(resources, "app.asar.unpacked"), { recursive: true });
    await writeFile(join(resources, "app.asar.unpacked/common.js"), "payload");
    await writeFile(
      join(resources, "orcad-template/targets", target, ".runtime-node"),
      "pin",
    );
    const manifest = {
      commonSha256: { "common.js": digest("payload") },
      targets: { [target]: { files: { ".runtime-node": digest("pin") } } },
    };
    await writeFile(
      join(resources, "orcad-template/orcad-template.json"),
      JSON.stringify(manifest),
    );
    expect(await stageRuntime(resources, target, stage)).toBe("pin");
    expect(await readFile(join(stage, "common.js"), "utf8")).toBe("payload");
    await writeFile(join(resources, "app.asar.unpacked/common.js"), "changed");
    await expect(stageRuntime(resources, target, stage)).rejects.toThrow(
      "mismatched",
    );
    await expect(
      stageRuntime(resources, "darwin-arm64", stage),
    ).rejects.toThrow("Unsupported");
  });
});
describe("packaged target ripgrep", () => {
  async function packagedFixture({
    flag = true,
    bytes = "rg",
    artifact = "ripgrep/linux-arm64/rg",
  } = {}) {
    const dir = await temp();
    const resources = join(dir, "resources");
    const template = join(resources, "orcad-template");
    const target = "linux-arm64-glibc";
    const digest = (text) => createHash("sha256").update(text).digest("hex");
    await mkdir(join(template, "targets", target), { recursive: true });
    await mkdir(join(resources, artifact, ".."), { recursive: true });
    await writeFile(join(resources, artifact), bytes);
    await writeFile(join(template, "targets", target, ".runtime-node"), "pin");
    await writeFile(
      join(template, "orcad-template.json"),
      JSON.stringify({
        schemaVersion: 5,
        commonSha256: {},
        targets: {
          [target]: {
            packagedRipgrep: flag,
            files: { ".runtime-node": digest("pin"), [artifact]: digest("rg") },
          },
        },
      }),
    );
    return { resources, target, stage: join(dir, "stage") };
  }
  it("copies the exact packaged artifact with its verified hash", async () => {
    const f = await packagedFixture();
    expect(await stageRuntime(f.resources, f.target, f.stage)).toBe("pin");
    expect(
      await readFile(join(f.stage, "ripgrep/linux-arm64/rg"), "utf8"),
    ).toBe("rg");
  });
  it("rejects altered packaged bytes", async () => {
    const f = await packagedFixture({ bytes: "tampered" });
    await expect(stageRuntime(f.resources, f.target, f.stage)).rejects.toThrow(
      "mismatched",
    );
  });
  it("refuses Resources fallback without packagedRipgrep true", async () => {
    const f = await packagedFixture({ flag: false });
    await expect(stageRuntime(f.resources, f.target, f.stage)).rejects.toThrow(
      "mismatched",
    );
  });
  it("preserves journal helper execute permissions from the deployment contract", async () => {
    const artifact = "node_modules/node-pty/build/Release/journal-file-lock";
    const f = await packagedFixture({ artifact });
    const targetRoot = join(f.resources, "orcad-template/targets", f.target);
    await mkdir(join(targetRoot, artifact, ".."), { recursive: true });
    await writeFile(join(targetRoot, artifact), "rg");
    await stageRuntime(f.resources, f.target, f.stage);
    expect((await stat(join(f.stage, artifact))).mode & 0o111).toBe(0o111);
  });
  it("never falls back for unrelated native target artifacts", async () => {
    const f = await packagedFixture({ artifact: "node_modules/native.node" });
    await expect(stageRuntime(f.resources, f.target, f.stage)).rejects.toThrow(
      "mismatched",
    );
  });
});
describe("installed manifest verification", () => {
  const sha = (value) => createHash("sha256").update(value).digest("hex");
  it("reports every missing file in one pass", async () => {
    const dir = await temp();
    expect(
      await verifyManifest(dir, {
        "first.js": sha("one"),
        "nested/second.js": sha("two"),
      }),
    ).toEqual({
      checked: 2,
      issues: [
        { path: "first.js", issue: "missing" },
        { path: "nested/second.js", issue: "missing" },
      ],
    });
  });
  it("reports altered hashes without hiding other missing files", async () => {
    const dir = await temp();
    await writeFile(join(dir, "changed.js"), "changed");
    await writeFile(join(dir, "valid.js"), "ok");
    expect(
      await verifyManifest(dir, {
        "changed.js": sha("original"),
        "absent.js": sha("missing"),
        "valid.js": sha("ok"),
      }),
    ).toEqual({
      checked: 3,
      issues: [
        { path: "changed.js", issue: "mismatch" },
        { path: "absent.js", issue: "missing" },
      ],
    });
  });
});
describe("artifact version and safe diagnostics", () => {
  const sha = (value) => createHash("sha256").update(value).digest("hex");
  it("generates content-bound runtime version, verifies missing/changed version", async () => {
    const dir = await temp();
    await writeFile(join(dir, "entry.js"), "code");
    const manifest = {
      schemaVersion: 5,
      commonSha256: { "entry.js": sha("code") },
      targets: { "linux-arm64-glibc": { files: {} } },
    };
    expect(artifactOrder(manifest, "linux-arm64-glibc")).toEqual(["entry.js"]);
    const version = `${await artifactVersion(dir, manifest, "linux-arm64-glibc")}\n`;
    expect(version.trim()).toBe(`0.1.0+${sha("code").slice(0, 12)}`);
    const files = { ".version": sha(version) };
    expect((await verifyManifest(dir, files)).issues).toEqual([
      { path: ".version", issue: "missing" },
    ]);
    await writeFile(join(dir, ".version"), version);
    expect((await verifyManifest(dir, files)).issues).toEqual([]);
    await writeFile(join(dir, ".version"), "0.1.0+000000000000\n");
    expect((await verifyManifest(dir, files)).issues).toEqual([
      { path: ".version", issue: "mismatch" },
    ]);
    await writeFile(join(dir, ".version"), "1.4.315");
    expect(
      (await verifyManifest(dir, { ".version": sha("1.4.315") })).issues,
    ).toEqual([{ path: ".version", issue: "invalid-artifact-version" }]);
  });
  it("never logs pairing offers, sensitive titles, or arbitrary stderr", () => {
    expect(safeStartupError("orca://pair?code=SYNTHETIC_PAIR")).toBe(null);
    expect(
      safeStartupError("orcad: failed to start: pairing code SYNTHETIC_PAIR"),
    ).not.toContain("SYNTHETIC_PAIR");
    expect(safeStartupError("arbitrary provider stderr SYNTHETIC_KEY")).toBe(
      null,
    );
    expect(
      safeStartupError(
        "orcad: failed to start: The installed Orca artifact version is missing or invalid",
      ),
    ).toContain("artifact version");
  });
});
describe("Pi provider bootstrap", () => {
  it("writes a schema-valid credential command plus explicit GLM catalog entry", async () => {
    const dir = await temp();
    const path = join(dir, "models.json");
    await configureProvider(path);
    const config = JSON.parse(await readFile(path, "utf8"));
    expect(config).toEqual(providerConfig);
    expect(config.providers.opencode.baseUrl).toBe(OPENCODE_GO_BASE_URL);
    expect(config.providers.opencode.baseUrl).toBe(
      "https://opencode.ai/zen/go/v1",
    );
    expect(config.providers.opencode.models[0].id).toBe("glm-5.3");
    expect(config.providers.opencode.apiKey).toBe(
      "!cat /run/sdlc/opencode-api-key",
    );
    expect((await stat(path)).mode & 0o777).toBe(0o600);
  });
  it("upgrades only the known invalid legacy config and is idempotent", async () => {
    const dir = await temp();
    const path = join(dir, "models.json");
    await writeFile(
      path,
      JSON.stringify({
        providers: { opencode: { apiKey: "!cat /run/sdlc/opencode-api-key" } },
      }),
    );
    await configureProvider(path);
    const before = await readFile(path, "utf8");
    await configureProvider(path);
    expect(await readFile(path, "utf8")).toBe(before);
  });
  it("refuses unrelated existing config", async () => {
    const dir = await temp();
    const path = join(dir, "models.json");
    await writeFile(
      path,
      JSON.stringify({
        providers: { local: { baseUrl: "http://localhost:1234" } },
      }),
    );
    await expect(configureProvider(path)).rejects.toThrow("unrelated");
  });
});
describe("credential commands never export key environments", () => {
  it("greps launcher, entrypoints, worker wrapper and generated config for exports", async () => {
    const files = [
      "../bin/start-agent",
      "../bin/lib/start-agent.mjs",
      "../bin/lib/computer-entrypoint.sh",
      "../recipes/mac-docker/entrypoint.sh",
    ];
    const texts = await Promise.all(
      files.map((file) => readFile(new URL(file, import.meta.url), "utf8")),
    );
    for (const text of [...texts, PI_WRAPPER, JSON.stringify(providerConfig)])
      expect(text).not.toMatch(
        /\bexport\s+OPENCODE_API_KEY\b|(?:process\.env|env)\.OPENCODE_API_KEY\s*=/,
      );
    expect(PI_WRAPPER).not.toContain("OPENCODE_API_KEY");
  });
  it("removes only the known legacy shell hook and preserves other startup content", async () => {
    const dir = await temp();
    const path = join(dir, "bashrc");
    await writeFile(
      path,
      'if [ -r /run/sdlc/opencode-api-key ]; then\n  export OPENCODE_API_KEY="$(cat /run/sdlc/opencode-api-key)"\nfi\nprintf startup\n',
    );
    await removeLegacyShellExport(path);
    expect(await readFile(path, "utf8")).toBe("printf startup\n");
    await removeLegacyShellExport(path);
    expect(await readFile(path, "utf8")).toBe("printf startup\n");
  });
});
describe("restart secret delivery", () => {
  it("uses synthetic terms and stdin only, never mints outside refresh-token", async () => {
    const home = await temp();
    await mkdir(join(home, ".config/sdlc/ssh/instances"), { recursive: true });
    await writeFile(
      join(home, ".config/sdlc/ssh/instances", `${CONTAINER}.json`),
      JSON.stringify({ id, repo: REPO }),
    );
    const processRunner = vi.fn(async (command, args) => {
      if (command === "/usr/bin/security") return "SYNTHETIC_KEY";
      if (args[0] === "inspect") return JSON.stringify([info()]);
      return "";
    });
    await restoreRuntimeSecrets(
      CONTAINER,
      REPO,
      { HOME: home },
      {
        processRunner,
        loadDenylist: vi.fn(),
        readTerms: async () => "SYNTHETIC_TERMS",
      },
    );
    const writes = processRunner.mock.calls.filter(
      ([command, args]) => command === "docker" && args[0] === "exec",
    );
    expect(writes).toHaveLength(4);
    for (const [, args] of writes) {
      expect(args).toContain("-i");
      expect(JSON.stringify(args)).not.toMatch(/SYNTHETIC_KEY|SYNTHETIC_TERMS/);
    }
    expect(writes.map(([, , input]) => input)).toContain("SYNTHETIC_KEY");
    await expect(
      restoreRuntimeSecrets(
        CONTAINER,
        "other/repo",
        { HOME: home },
        { processRunner },
      ),
    ).rejects.toThrow("Repository");
  });
});

describe("computer server HOME (JAM-351)", () => {
  it("runs the server as agent with agent HOME, never /root", async () => {
    const { readFile } = await import("node:fs/promises");
    const supervisor = await readFile(
      new URL("../bin/lib/computer-supervisor.mjs", import.meta.url),
      "utf8",
    );
    const entrypoint = await readFile(
      new URL("../bin/lib/computer-entrypoint.sh", import.meta.url),
      "utf8",
    );
    expect(supervisor).toContain('HOME: "/home/agent"');
    expect(entrypoint).toContain("env HOME=/home/agent");
    expect(supervisor).not.toMatch(/["']\/root/);
  });
});

describe("root-home profile migration (JAM-351)", () => {
  it("detects only /root workspace roots", async () => {
    const { needsHomeMigration } = await import("../bin/lib/computer-home.mjs");
    expect(needsHomeMigration('{"workspaceDir":"/root/orca/workspaces"}')).toBe(true);
    expect(needsHomeMigration('{"workspaceDir":"/home/agent/orca/workspaces"}')).toBe(false);
    expect(needsHomeMigration('{"workspaceDir":"/rootless/x"}')).toBe(false);
    expect(needsHomeMigration("not json")).toBe(false);
  });
  it("moves a /root profile aside and leaves a good one", async () => {
    const { migrateRootHomeProfile } = await import("../bin/lib/computer-home.mjs");
    const { DatabaseSync } = await import("node:sqlite");
    const { mkdtemp, mkdir, readdir } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    for (const [dir, moved] of [["/root/orca/workspaces", true], ["/home/agent/orca/workspaces", false]]) {
      const base = await mkdtemp(join(tmpdir(), "home-mig-"));
      await mkdir(join(base, "profiles/local-default"), { recursive: true });
      const db = new DatabaseSync(join(base, "profiles/local-default/profile-state.db"));
      db.exec("create table profile_state_documents(domain text, payload text)");
      db.prepare("insert into profile_state_documents values(?,?)").run("settings", JSON.stringify({ workspaceDir: dir }));
      db.close();
      expect(await migrateRootHomeProfile(base, 1)).toBe(moved);
      const names = await readdir(join(base, "profiles"));
      expect(names.includes("local-default.root-home-1")).toBe(moved);
      expect(names.includes("local-default")).toBe(!moved);
    }
  });
});

describe("computer refresh renews the attestation (JAM-355)", () => {
  const state = { id: "a".repeat(64) };
  it("calls refresh-token (which renews the cert), then restores runtime secrets", async () => {
    const order = [];
    const recipe = vi.fn(async (args) => {
      order.push(args.join(" "));
      return { exitCode: 0, errors: [], data: { token_expires_at: "2099-01-01T00:00:00Z", attestation: { renewed: true } } };
    });
    const restore = vi.fn(async () => { order.push("restore"); });
    const expires = await refresh(state, { inspect: async () => {}, recipe, restore });
    expect(expires).toBe("2099-01-01T00:00:00Z");
    expect(order).toEqual([`refresh-token ${CONTAINER}`, "restore"]);
  });
  it("renewal failure still restores secrets, then fails loudly", async () => {
    const recipe = async () => ({ exitCode: 1, errors: ["Token refreshed; attestation not renewed: x"], data: { attestation: { error: "x" } } });
    const restore = vi.fn(async () => {});
    await expect(refresh(state, { inspect: async () => {}, recipe, restore })).rejects.toThrow(/attestation not renewed/);
    expect(restore).toHaveBeenCalledOnce();
  });
  it("failed token refresh stops before restoring secrets", async () => {
    const recipe = async () => ({ exitCode: 1, errors: ["mint failed"], data: null });
    const restore = vi.fn(async () => {});
    await expect(refresh(state, { inspect: async () => {}, recipe, restore })).rejects.toThrow("mint failed");
    expect(restore).not.toHaveBeenCalled();
  });
  it("restart, create-start and prove paths all go through refresh", async () => {
    const source = await readFile(new URL("../bin/container-computer.mjs", import.meta.url), "utf8");
    expect(source.match(/await refresh\(state\)/g)?.length).toBeGreaterThanOrEqual(3);
  });
});

describe("gh identity probe (JAM-351)", () => {
  const app =
    "github.com\n  ✓ Logged in to github.com as agent-sdlc-tools[bot] (GH_TOKEN)\n  ✓ Token: SYNTHETIC\n";
  it("accepts no login or exactly the App via GH_TOKEN", async () => {
    const { ghIdentityIsAppOnly } = await import("../bin/lib/computer-probes.mjs");
    expect(ghIdentityIsAppOnly(1, "You are not logged into any GitHub hosts")).toBe(true);
    expect(ghIdentityIsAppOnly(0, app)).toBe(true);
  });
  it("rejects a human, keyring, extra or unknown login and other exits", async () => {
    const { ghIdentityIsAppOnly } = await import("../bin/lib/computer-probes.mjs");
    expect(ghIdentityIsAppOnly(0, "Logged in to github.com as someone (GH_TOKEN)")).toBe(false);
    expect(ghIdentityIsAppOnly(0, "Logged in to github.com as agent-sdlc-tools[bot] (keyring)")).toBe(false);
    expect(ghIdentityIsAppOnly(0, `${app}Logged in to github.com as someone (keyring)`)).toBe(false);
    expect(ghIdentityIsAppOnly(0, "Logged in to github.com account agent-sdlc-tools[bot] (hosts.yml)")).toBe(false);
    expect(ghIdentityIsAppOnly(0, "")).toBe(false);
    expect(ghIdentityIsAppOnly(2, app)).toBe(false);
  });
});

describe("restart rewrites profile-specific egress allowlist (JAM-349)", () => {
  const state = { id: "a".repeat(64) };
  const makeRunner = (events) =>
    vi.fn(async (cmd, args, input) => {
      events.push({ cmd, args, input });
      return "";
    });
  const baseDeps = (events, profile, extra = {}) => ({
    profile,
    run: makeRunner(events),
    inspect: async () => { events.push({ op: "inspect" }); },
    syncScripts: async () => { events.push({ op: "syncScripts" }); },
    refresh: async () => { events.push({ op: "refresh" }); },
    ready: async () => { events.push({ op: "ready" }); },
    startBridge: async () => { events.push({ op: "startBridge" }); },
    ...extra,
  });

  it("keith-computer restart rewrites /etc/sdlc/egress-allow and transport-port before docker restart", async () => {
    const { restart } = await import("../bin/container-computer.mjs");
    const { allowedHosts, profileFor } = await import("../bin/lib/keith-computer.mjs");
    const profile = profileFor("keith-computer");
    const kin = { relayHost: "relay.example.test" };
    const events = [];
    const installKeithClaude = vi.fn(async () => {
      events.push({ op: "installKeithClaude" });
    });
    await restart(state, baseDeps(events, profile, { kin, installKeithClaude }));

    const restartIdx = events.findIndex((e) => e.cmd === "docker" && e.args[0] === "restart");
    const claudeIdx = events.findIndex((e) => e.op === "installKeithClaude");
    expect(claudeIdx).toBeGreaterThan(-1);
    expect(claudeIdx).toBeLessThan(restartIdx);
    expect(installKeithClaude).toHaveBeenCalledTimes(1);
    const egressIdx = events.findIndex(
      (e) => e.cmd === "docker" && e.args[0] === "exec" && e.args.join(" ").includes("/etc/sdlc/egress-allow"),
    );
    const portIdx = events.findIndex(
      (e) => e.cmd === "docker" && e.args[0] === "exec" && e.args.join(" ").includes("/opt/sdlc-orca/transport-port"),
    );
    expect(restartIdx).toBeGreaterThan(-1);
    expect(egressIdx).toBeGreaterThan(-1);
    expect(portIdx).toBeGreaterThan(-1);
    expect(egressIdx).toBeLessThan(restartIdx);
    expect(portIdx).toBeLessThan(restartIdx);
    expect(events[egressIdx].input).toBe(`${allowedHosts(kin).join("\n")}\n`);
    expect(events[portIdx].input).toBe(String(profile.transportPort));
    const flagIdx = events.findIndex(
      (e) => e.cmd === "docker" && e.args[0] === "exec" && e.args.join(" ").includes("/opt/sdlc-orca/auth-guard"),
    );
    const guardCpIdx = events.findIndex(
      (e) => e.cmd === "docker" && e.args[0] === "cp" && e.args.join(" ").includes("keith-auth-guard.mjs"),
    );
    const tmpfsCpIdx = events.findIndex(
      (e) => e.cmd === "docker" && e.args[0] === "cp" && e.args.join(" ").includes("keith-auth-tmpfs.mjs"),
    );
    expect(flagIdx).toBeGreaterThan(-1);
    expect(flagIdx).toBeLessThan(restartIdx);
    expect(guardCpIdx).toBeGreaterThan(-1);
    expect(guardCpIdx).toBeLessThan(restartIdx);
    expect(tmpfsCpIdx).toBeGreaterThan(-1);
    expect(tmpfsCpIdx).toBeLessThan(restartIdx);
  });

  it("sdlc-computer restart does not rewrite egress-allow, transport-port, or auth-guard", async () => {
    const { restart } = await import("../bin/container-computer.mjs");
    const { profileFor } = await import("../bin/lib/keith-computer.mjs");
    const profile = profileFor("sdlc-computer");
    const events = [];
    await restart(state, baseDeps(events, profile));

    const execWrites = events.filter((e) => e.cmd === "docker" && e.args[0] === "exec");
    expect(execWrites).toHaveLength(0);
    const guardCopies = events.filter(
      (e) => e.cmd === "docker" && e.args[0] === "cp" && /keith-auth-/.test(e.args.join(" ")),
    );
    expect(guardCopies).toHaveLength(0);
    expect(events.some((e) => e.cmd === "docker" && e.args[0] === "restart")).toBe(true);
  });

  it("authtest-computer restart still rewrites only its egress-allow from env before docker restart", async () => {
    const { restart } = await import("../bin/container-computer.mjs");
    const { profileFor } = await import("../bin/lib/keith-computer.mjs");
    const { authtestEgressHosts } = await import("../bin/lib/authtest-computer.mjs");
    const profile = profileFor("authtest-computer");
    const env = {};
    const events = [];
    await restart(state, baseDeps(events, profile, { env }));

    const restartIdx = events.findIndex((e) => e.cmd === "docker" && e.args[0] === "restart");
    const egressIdx = events.findIndex(
      (e) => e.cmd === "docker" && e.args[0] === "exec" && e.args.join(" ").includes("/etc/sdlc/egress-allow"),
    );
    const portIdx = events.findIndex(
      (e) => e.cmd === "docker" && e.args[0] === "exec" && e.args.join(" ").includes("/opt/sdlc-orca/transport-port"),
    );
    const flagIdx = events.findIndex(
      (e) => e.cmd === "docker" && e.args[0] === "exec" && e.args.join(" ").includes("/opt/sdlc-orca/auth-guard"),
    );
    const guardCopies = events.filter(
      (e) => e.cmd === "docker" && e.args[0] === "cp" && /keith-auth-/.test(e.args.join(" ")),
    );
    expect(egressIdx).toBeGreaterThan(-1);
    expect(egressIdx).toBeLessThan(restartIdx);
    expect(portIdx).toBe(-1);
    expect(flagIdx).toBe(-1);
    expect(guardCopies).toHaveLength(0);
    expect(events[egressIdx].input).toBe(`${authtestEgressHosts(env).join("\n")}\n`);
  });
});

