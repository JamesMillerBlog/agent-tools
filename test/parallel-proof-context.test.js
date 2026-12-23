// @ts-check
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { generateKeyPair } from "../src/lib/attest.js";
import * as recipeMod from "../src/commands/recipe.js";
import { run as workerRun } from "../src/commands/worker.js";
import { DEFAULT_SDLC_CONFIG } from "../src/lib/sdlc-config.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const PATCH_PATH = join(
  REPO_ROOT,
  "patches/parallel-workspace/bin-start-agent.patch",
);
const REPO = "JamesMillerBlog/agent-tools";
const IMAGE = `sha256:${"c".repeat(64)}`;
const EXP = "2026-12-24T12:00:00.000Z";
const NOW = Date.parse("2026-12-23T12:00:00.000Z");

/** @type {string[]} */
const tempHomes = [];
/** @type {string[]} */
const patchDirs = [];
/** @type {Promise<any> | null} */
let cachedStartAgentPromise = null;

afterEach(async () => {
  for (const dir of tempHomes.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

afterAll(() => {
  for (const dir of patchDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function loadPatchedStartAgent() {
  if (!cachedStartAgentPromise) {
    const livePath = join(REPO_ROOT, "bin/lib/start-agent.mjs");
    const live = readFileSync(livePath, "utf8");
    if (live.includes("export const WORKSPACE_TARGET")) {
      cachedStartAgentPromise = import(pathToFileURL(livePath).href);
      return cachedStartAgentPromise;
    }
    if (!existsSync(PATCH_PATH)) {
      throw new Error(`Missing required admin patch: ${PATCH_PATH}`);
    }
    const dir = mkdtempSync(join(tmpdir(), "par-ws-"));
    patchDirs.push(dir);
    for (const d of ["bin", "src", "rules"]) {
      if (existsSync(join(REPO_ROOT, d))) {
        cpSync(join(REPO_ROOT, d), join(dir, d), { recursive: true });
      }
    }
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ type: "module" }),
    );
    execFileSync("git", ["init", "-q"], { cwd: dir });
    execFileSync("git", ["apply", PATCH_PATH], { cwd: dir });
    cachedStartAgentPromise = import(
      pathToFileURL(join(dir, "bin/lib/start-agent.mjs")).href
    );
  }
  return cachedStartAgentPromise;
}

async function makeTempHome() {
  const home = await mkdtemp(join(tmpdir(), "sdlc-par-home-"));
  tempHomes.push(home);
  await mkdir(join(home, ".config/sdlc/ssh/instances"), { recursive: true });
  await mkdir(join(home, ".ssh"), { recursive: true });
  await writeFile(join(home, ".config/sdlc/ssh/id_ed25519"), "fixture", {
    mode: 0o600,
  });
  await writeFile(
    join(home, ".config/sdlc/private-terms"),
    "FAKE_DENYLIST_SENTINEL\n",
    { mode: 0o600 },
  );
  await writeFile(join(home, ".ssh/known_hosts"), "", { mode: 0o600 });
  return home;
}

/**
 * In-memory fake Docker daemon for recipe create / destroy / prune tests.
 * Zero network, zero real Docker, zero real Keychain.
 */
function makeDockerHarness({
  initialContainers = /** @type {any[]} */ ([]),
} = {}) {
  const ca = generateKeyPair();
  const containerKey = generateKeyPair();
  /** @type {Map<string, any>} */
  const containers = new Map();
  for (const c of initialContainers) {
    containers.set(c.Id, structuredClone(c));
  }
  /** @type {string[]} */
  const removedIds = [];
  /** @type {string[][]} */
  const runInvocations = [];
  let seq = 0;

  const processRunner = vi.fn(async (command, args, input) => {
    if (command === "/usr/bin/security" && args.includes("sdlc-attest-ca")) {
      return ca.privatePem;
    }
    if (command === "/usr/bin/security") {
      return "FAKE_OPENCODE_KEY";
    }
    if (command === "ssh-keygen") {
      return "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAItest host";
    }
    if (command === "ssh") {
      return "";
    }
    if (command !== "docker") {
      return "";
    }
    if (args[0] === "info") return "28.1.1";
    if (args[0] === "image" && args.at(-1)?.includes("RepoDigests")) {
      return JSON.stringify([
        `ghcr.io/jamesmillerblog/agent-tools/sdlc@${IMAGE}`,
      ]);
    }
    if (args[0] === "image") {
      return '["/usr/local/bin/sdlc-entrypoint"]';
    }
    if (args[0] === "ps") {
      const includeStopped = args.some((a) => /^-[a-z]*a/.test(a));
      const filterValues = [];
      for (let i = 0; i < args.length; i++) {
        if (args[i] === "--filter" && args[i + 1]) {
          filterValues.push(args[i + 1]);
        }
      }
      const matches = [...containers.values()].filter((c) => {
        if (!includeStopped && c.State?.Running === false) return false;
        for (const f of filterValues) {
          if (f.startsWith("label=")) {
            const [k, v] = f.slice(6).split("=");
            if (c.Config?.Labels?.[k] !== v) return false;
          }
        }
        return true;
      });
      const fmtIdx = args.indexOf("--format");
      if (fmtIdx >= 0 && args[fmtIdx + 1]?.includes("Names")) {
        return matches.map((c) => c.Name.replace(/^\//, "")).join("\n");
      }
      return matches.map((c) => c.Id).join("\n");
    }
    if (args[0] === "run") {
      runInvocations.push([...args]);
      const name = args[args.indexOf("--name") + 1];
      const labels = /** @type {Record<string, string>} */ ({});
      for (let i = 0; i < args.length; i++) {
        if (args[i] === "--label" && args[i + 1]) {
          const eq = args[i + 1].indexOf("=");
          labels[args[i + 1].slice(0, eq)] = args[i + 1].slice(eq + 1);
        }
      }
      const id = `${String(++seq).padStart(4, "0")}${"a".repeat(60)}`;
      const port = String(49150 + seq);
      const info = {
        Id: id,
        Name: `/${name}`,
        Created: new Date(NOW).toISOString(),
        State: { Running: true },
        Config: { Labels: labels },
        Mounts: [],
        HostConfig: {
          Tmpfs: { "/run/sdlc": "rw,noexec,nosuid,size=1m,mode=0700" },
          CapDrop: ["ALL"],
          SecurityOpt: ["no-new-privileges", "seccomp=profile"],
          PidsLimit: 1024,
          Memory: 4294967296,
        },
        NetworkSettings: {
          Ports: { "22/tcp": [{ HostIp: "127.0.0.1", HostPort: port }] },
        },
        _cert: "",
      };
      containers.set(id, info);
      return id;
    }
    if (args[0] === "inspect") {
      const target = args[1];
      const found =
        containers.get(target) ??
        [...containers.values()].find((c) => c.Name === `/${target}`);
      if (!found) throw new Error("No such container");
      return JSON.stringify([found]);
    }
    if (args[0] === "rm") {
      const target = args.at(-1);
      if (target && containers.has(target)) {
        containers.delete(target);
        removedIds.push(target);
      }
      return "";
    }
    if (args[0] === "exec") {
      const cid = args.find((a) => /^[a-f0-9]{64}$/.test(a));
      const c = cid ? containers.get(cid) : null;
      if (args.includes("write-secret") && args.at(-1) === "attest.cert") {
        if (c) c._cert = String(input ?? "");
        return "";
      }
      if (args.includes("/run/sdlc/attest.cert")) return c?._cert ?? "";
      if (args.includes("/run/sdlc/attest.pub") || args.includes("node")) {
        return containerKey.publicB64;
      }
      if (args.includes("/etc/ssh/ssh_host_ed25519_key.pub")) {
        return `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIhost${cid?.slice(0, 6) ?? "0"}`;
      }
      return "";
    }
    return "";
  });

  return { containers, removedIds, runInvocations, processRunner };
}

describe("JAM-392 parallel one-container-per-agent-workspace", () => {
  it("REQ-PAR-1 workspaceInstanceId generates collision-free safe IDs and rejects invalid tickets", () => {
    expect(typeof recipeMod.workspaceInstanceId).toBe("function");
    const a = recipeMod.workspaceInstanceId("JAM-392");
    const b = recipeMod.workspaceInstanceId("JAM-392");
    expect(a).toMatch(/^ws-jam-392-[a-f0-9]{8}$/);
    expect(b).toMatch(/^ws-jam-392-[a-f0-9]{8}$/);
    expect(a).not.toBe(b);
    expect(recipeMod.containerName(a)).toBe(`orca-mac-docker-${a}`);
    expect(recipeMod.workspaceInstanceId("JAM-392", "deadbeef")).toBe(
      "ws-jam-392-deadbeef",
    );
    for (const bad of ["", "bad", "../JAM-1", "jam-1", "JAM-1;rm"]) {
      expect(() => recipeMod.workspaceInstanceId(bad)).toThrow();
    }
    expect(() => recipeMod.workspaceInstanceId("JAM-392", "../bad")).toThrow();
  });

  it("REQ-PAR-1 dockerRunArgs applies workspace CPU/memory/PID limits and labels without altering persistent baselines", () => {
    expect(recipeMod.CPU_LIMIT).toBe("2");
    expect(recipeMod.PERSISTENT_INSTANCES).toEqual([
      "computer",
      "keith-computer",
      "authtest-computer",
    ]);

    const wsArgs = recipeMod.dockerRunArgs({
      name: "orca-mac-docker-ws-jam-392-deadbeef",
      instance: "ws-jam-392-deadbeef",
      repo: REPO,
      image: "img",
      publicKey: "ssh-ed25519 AAAA",
      cpus: recipeMod.CPU_LIMIT,
      kind: "workspace",
      ticket: "JAM-392",
      createdAt: "2026-12-23T12:00:00.000Z",
    });
    expect(wsArgs[wsArgs.indexOf("--cpus") + 1]).toBe("2");
    expect(wsArgs[wsArgs.indexOf("--memory") + 1]).toBe("4g");
    expect(wsArgs[wsArgs.indexOf("--pids-limit") + 1]).toBe("1024");
    expect(wsArgs).toContain("dev.sdlc.kind=workspace");
    expect(wsArgs).toContain("dev.sdlc.ticket=JAM-392");
    expect(wsArgs).toContain("dev.sdlc.created-at=2026-12-23T12:00:00.000Z");

    // Persistent computer baseline remains unchanged when optional workspace args are omitted.
    const baseline = JSON.parse(
      readFileSync(
        join(REPO_ROOT, "test/golden/computer-profiles-baseline.json"),
        "utf8",
      ),
    );
    const sdlcArgs = recipeMod.dockerRunArgs({
      name: "orca-mac-docker-computer",
      instance: "computer",
      repo: "o/r",
      image: "img",
      publicKey: "ssh-ed25519 AAAA",
    });
    const normalized = sdlcArgs.map((arg) =>
      arg.startsWith("seccomp=") ? "seccomp=<profile>" : arg,
    );
    expect(normalized).toEqual(baseline.runArgs["sdlc-computer"]);
  });

  it("REQ-PAR-2 concurrent recipe create for two tickets provisions isolated containers, tokens, proof contexts, and known_hosts", async () => {
    const home = await makeTempHome();
    const harness = makeDockerHarness();
    let mintCount = 0;
    const mint = vi.fn(async (repo) => ({
      token: `ghs_tok_${++mintCount}`,
      token_expires_at: EXP,
      repo,
    }));
    const provisionContractProofContext = vi.fn(async (input) => ({
      provisioned: true,
      base: "b".repeat(40),
      snapshotDigest: IMAGE,
      contract: {
        ticket: input.ticket,
        hash: "e".repeat(64),
        approvedAt: "2026-12-23T11:00:00.000Z",
      },
    }));

    const baseDeps = {
      platform: "darwin",
      processRunner: harness.processRunner,
      spawnWatcher: vi.fn(),
      mint,
      provisionContractProofContext,
      delay: async () => {},
      now: () => NOW,
    };

    const [resA, resB] = await Promise.all([
      recipeMod.run(
        ["create", "mac-docker"],
        {
          cwd: ".",
          env: {
            HOME: home,
            ORCA_VM_INSTANCE_ID: "ws-jam-101-aaaa1111",
            SDLC_IMAGE: "sdlc-local",
            SDLC_REPO: REPO,
            SDLC_TICKET: "JAM-101",
          },
          stdout: () => {},
          stderr: () => {},
        },
        baseDeps,
      ),
      recipeMod.run(
        ["create", "mac-docker"],
        {
          cwd: ".",
          env: {
            HOME: home,
            ORCA_VM_INSTANCE_ID: "ws-jam-102-bbbb2222",
            SDLC_IMAGE: "sdlc-local",
            SDLC_REPO: REPO,
            SDLC_TICKET: "JAM-102",
          },
          stdout: () => {},
          stderr: () => {},
        },
        baseDeps,
      ),
    ]);

    expect(resA.exitCode).toBe(0);
    expect(resB.exitCode).toBe(0);
    expect(resA.data.userData.containerId).not.toBe(
      resB.data.userData.containerId,
    );
    expect(mint).toHaveBeenCalledTimes(2);
    expect(provisionContractProofContext).toHaveBeenCalledTimes(2);

    const provisioned = provisionContractProofContext.mock.calls.map(
      (c) => c[0],
    );
    const byTicket = Object.fromEntries(provisioned.map((p) => [p.ticket, p]));
    expect(byTicket["JAM-101"].id).toBe(resA.data.userData.containerId);
    expect(byTicket["JAM-102"].id).toBe(resB.data.userData.containerId);
    expect(byTicket["JAM-101"].githubToken).not.toBe(
      byTicket["JAM-102"].githubToken,
    );

    // Workspace labels and CPU limit applied to both containers.
    for (const runArgs of harness.runInvocations) {
      expect(runArgs).toContain("--cpus");
      expect(runArgs).toContain("dev.sdlc.kind=workspace");
    }

    // Both state files and both known_hosts entries exist without clobbering.
    const stateA = JSON.parse(
      await readFile(
        join(
          home,
          ".config/sdlc/ssh/instances/orca-mac-docker-ws-jam-101-aaaa1111.json",
        ),
        "utf8",
      ),
    );
    const stateB = JSON.parse(
      await readFile(
        join(
          home,
          ".config/sdlc/ssh/instances/orca-mac-docker-ws-jam-102-bbbb2222.json",
        ),
        "utf8",
      ),
    );
    const knownHosts = await readFile(join(home, ".ssh/known_hosts"), "utf8");
    expect(knownHosts).toContain(stateA.endpoint);
    expect(knownHosts).toContain(stateB.endpoint);
  });

  it("REQ-PAR-3 maxContainersFromEnv validates bounds and recipe create enforces cap excluding persistent profiles", async () => {
    expect(typeof recipeMod.maxContainersFromEnv).toBe("function");
    expect(recipeMod.maxContainersFromEnv({})).toBe(4);
    expect(recipeMod.maxContainersFromEnv({ SDLC_MAX_CONTAINERS: "2" })).toBe(
      2,
    );
    for (const bad of ["0", "-1", "9", "abc", "2.5"]) {
      expect(() =>
        recipeMod.maxContainersFromEnv({ SDLC_MAX_CONTAINERS: bad }),
      ).toThrow();
    }

    const home = await makeTempHome();
    const mkRunning = (instance, idx) => ({
      Id: `${String(idx).padStart(4, "0")}${"f".repeat(60)}`,
      Name: `/orca-mac-docker-${instance}`,
      Created: new Date(NOW).toISOString(),
      State: { Running: true },
      Config: {
        Labels: {
          "dev.sdlc.recipe": "mac-docker",
          "dev.sdlc.instance": instance,
          "dev.sdlc.repo": REPO,
        },
      },
      Mounts: [],
      HostConfig: {},
      NetworkSettings: { Ports: {} },
    });

    // 2 active workspace containers + 2 persistent computers with cap=2 -> refuse before mint or docker run.
    const fullHarness = makeDockerHarness({
      initialContainers: [
        mkRunning("computer", 1),
        mkRunning("keith-computer", 2),
        mkRunning("ws-jam-101-11111111", 3),
        mkRunning("ws-jam-102-22222222", 4),
      ],
    });
    const mintFull = vi.fn(async () => ({
      token: "ghs_should_not_mint",
      token_expires_at: EXP,
    }));
    const refused = await recipeMod.run(
      ["create", "mac-docker"],
      {
        cwd: ".",
        env: {
          HOME: home,
          ORCA_VM_INSTANCE_ID: "ws-jam-103-33333333",
          SDLC_IMAGE: "sdlc-local",
          SDLC_REPO: REPO,
          SDLC_MAX_CONTAINERS: "2",
        },
        stdout: () => {},
        stderr: () => {},
      },
      {
        platform: "darwin",
        processRunner: fullHarness.processRunner,
        spawnWatcher: vi.fn(),
        mint: mintFull,
        delay: async () => {},
      },
    );
    expect(refused.exitCode).toBe(1);
    expect(refused.errors.join(" ")).toMatch(/limit|concurrent|maximum/i);
    expect(mintFull).not.toHaveBeenCalled();
    expect(fullHarness.runInvocations).toHaveLength(0);

    // Only persistent profiles running with cap=1 -> allowed!
    const persistentOnlyHarness = makeDockerHarness({
      initialContainers: [
        mkRunning("computer", 1),
        mkRunning("keith-computer", 2),
        mkRunning("authtest-computer", 3),
      ],
    });
    const allowed = await recipeMod.run(
      ["create", "mac-docker"],
      {
        cwd: ".",
        env: {
          HOME: home,
          ORCA_VM_INSTANCE_ID: "ws-jam-104-44444444",
          SDLC_IMAGE: "sdlc-local",
          SDLC_REPO: REPO,
          SDLC_MAX_CONTAINERS: "1",
        },
        stdout: () => {},
        stderr: () => {},
      },
      {
        platform: "darwin",
        processRunner: persistentOnlyHarness.processRunner,
        spawnWatcher: vi.fn(),
        mint: vi.fn(async () => ({
          token: "ghs_ok",
          token_expires_at: EXP,
        })),
        delay: async () => {},
      },
    );
    expect(allowed.exitCode).toBe(0);
    expect(persistentOnlyHarness.runInvocations).toHaveLength(1);
  });

  it("REQ-PAR-4 recipe destroy cleans .refresh.log and recipe prune reaps dead/expired/orphaned workspaces without touching persistent profiles", async () => {
    const home = await makeTempHome();
    const instancesDir = join(home, ".config/sdlc/ssh/instances");
    const knownHostsPath = join(home, ".ssh/known_hosts");

    const mkContainer = (instance, idPrefix, { running, createdIso }) => ({
      Id: `${idPrefix}${"b".repeat(60)}`,
      Name: `/orca-mac-docker-${instance}`,
      Created: createdIso,
      State: { Running: running },
      Config: {
        Labels: {
          "dev.sdlc.recipe": "mac-docker",
          "dev.sdlc.instance": instance,
          "dev.sdlc.repo": REPO,
          "dev.sdlc.created-at": createdIso,
        },
      },
      Mounts: [],
      HostConfig: {},
      NetworkSettings: { Ports: {} },
    });

    const freshIso = new Date(NOW - 2 * 3600_000).toISOString();
    const oldIso = new Date(NOW - 30 * 3600_000).toISOString();

    const persistentStopped = mkContainer("computer", "0001", {
      running: false,
      createdIso: oldIso,
    });
    const keithOld = mkContainer("keith-computer", "0002", {
      running: true,
      createdIso: oldIso,
    });
    const wsStopped = mkContainer("ws-jam-201-aaaa1111", "0003", {
      running: false,
      createdIso: freshIso,
    });
    const wsExpired = mkContainer("ws-jam-202-bbbb2222", "0004", {
      running: true,
      createdIso: oldIso,
    });
    const wsFresh = mkContainer("ws-jam-203-cccc3333", "0005", {
      running: true,
      createdIso: freshIso,
    });
    const wsNoReceipt = mkContainer("ws-jam-204-dddd4444", "0006", {
      running: true,
      createdIso: freshIso,
    });

    // Write receipts for wsStopped, wsExpired, wsFresh, and an orphaned receipt whose container is gone.
    const writeReceipt = async (instance, id, port) => {
      const p = join(instancesDir, `orca-mac-docker-${instance}.json`);
      await writeFile(
        p,
        JSON.stringify({
          id,
          repo: REPO,
          port,
          hostKey: `ssh-ed25519 KEY_${port}`,
          endpoint: `[127.0.0.1]:${port}`,
        }),
        { mode: 0o600 },
      );
      await writeFile(`${p}.refresh.log`, "2026-12-23T00:00:00.000Z ok\n", {
        mode: 0o600,
      });
    };
    await writeReceipt("ws-jam-201-aaaa1111", wsStopped.Id, 49201);
    await writeReceipt("ws-jam-202-bbbb2222", wsExpired.Id, 49202);
    await writeReceipt("ws-jam-203-cccc3333", wsFresh.Id, 49203);
    await writeReceipt(
      "ws-jam-205-eeee5555",
      `0009${"b".repeat(60)}`,
      49205,
    );
    await writeFile(
      knownHostsPath,
      [
        "[127.0.0.1]:49201 ssh-ed25519 KEY_49201",
        "[127.0.0.1]:49202 ssh-ed25519 KEY_49202",
        "[127.0.0.1]:49203 ssh-ed25519 KEY_49203",
        "[127.0.0.1]:49205 ssh-ed25519 KEY_49205",
      ].join("\n") + "\n",
      { mode: 0o600 },
    );

    const harness = makeDockerHarness({
      initialContainers: [
        persistentStopped,
        keithOld,
        wsStopped,
        wsExpired,
        wsFresh,
        wsNoReceipt,
      ],
    });
    const deps = {
      platform: "darwin",
      processRunner: harness.processRunner,
      now: () => NOW,
    };

    // Dry-run reports candidates without mutating Docker or files.
    const dry = await recipeMod.run(
      ["prune", "--dry-run", "--max-age-hours", "24"],
      { cwd: ".", env: { HOME: home }, json: true },
      deps,
    );
    expect(dry.exitCode).toBe(0);
    expect(dry.data.dryRun).toBe(true);
    expect(harness.removedIds).toHaveLength(0);
    expect(
      existsSync(join(instancesDir, "orca-mac-docker-ws-jam-205-eeee5555.json")),
    ).toBe(true);

    // Real prune removes stopped, expired, receiptless containers and orphaned receipt,
    // while keeping fresh workspace and NEVER touching persistent profiles.
    const real = await recipeMod.run(
      ["prune", "--max-age-hours", "24"],
      { cwd: ".", env: { HOME: home }, json: true },
      deps,
    );
    expect(real.exitCode).toBe(0);
    expect(harness.removedIds).toContain(wsStopped.Id);
    expect(harness.removedIds).toContain(wsExpired.Id);
    expect(harness.removedIds).toContain(wsNoReceipt.Id);
    expect(harness.removedIds).not.toContain(wsFresh.Id);
    expect(harness.removedIds).not.toContain(persistentStopped.Id);
    expect(harness.removedIds).not.toContain(keithOld.Id);
    expect(
      existsSync(join(instancesDir, "orca-mac-docker-ws-jam-205-eeee5555.json")),
    ).toBe(false);
    expect(
      existsSync(
        join(instancesDir, "orca-mac-docker-ws-jam-205-eeee5555.json.refresh.log"),
      ),
    ).toBe(false);

    // Destroy on wsFresh removes its container, receipt, known_hosts entry, AND .refresh.log.
    const destroyed = await recipeMod.run(
      ["destroy", "mac-docker"],
      {
        cwd: ".",
        env: { HOME: home, ORCA_VM_INSTANCE_ID: "ws-jam-203-cccc3333" },
        json: true,
      },
      deps,
    );
    expect(destroyed.exitCode).toBe(0);
    expect(
      existsSync(join(instancesDir, "orca-mac-docker-ws-jam-203-cccc3333.json")),
    ).toBe(false);
    expect(
      existsSync(
        join(instancesDir, "orca-mac-docker-ws-jam-203-cccc3333.json.refresh.log"),
      ),
    ).toBe(false);
    const remainingHosts = await readFile(knownHostsPath, "utf8");
    expect(remainingHosts).not.toContain("49203");
    expect(remainingHosts).not.toContain("49205");
  });

  it("REQ-PAR-5 sdlc worker start forwards SDLC_TICKET into recipe create mac-docker for concurrent workers", async () => {
    const home = await makeTempHome();
    const taskFile = join(home, "task.txt");
    await writeFile(taskFile, "Implement requirement.");

    /** @type {Array<{ticket: string | undefined, instanceId: string | undefined}>} */
    const seen = [];
    let counter = 0;
    const recipe = vi.fn(async ([operation], ctx) => {
      if (operation === "create") {
        seen.push({
          ticket: ctx?.env?.SDLC_TICKET,
          instanceId: ctx?.env?.ORCA_VM_INSTANCE_ID,
        });
        return {
          exitCode: 0,
          errors: [],
          data: {
            userData: {
              containerId: `${String(++counter).padStart(4, "0")}${"c".repeat(60)}`,
              instanceId: ctx?.env?.ORCA_VM_INSTANCE_ID,
            },
            connection: { projectRoot: "/work/agent-tools" },
          },
        };
      }
      return { exitCode: 0, errors: [], data: { removed: 1 } };
    });
    const processRunner = vi.fn(async () => "");
    const streamRunner = vi.fn(async (_args, log) => {
      await log(
        '{"type":"message_end","message":{"role":"assistant","stopReason":"stop"}}\n',
      );
      return 0;
    });

    const deps = {
      recipe,
      processRunner,
      streamRunner,
      approveContract: async () => ({}),
    };

    const [r1, r2] = await Promise.all([
      workerRun(
        [
          "start",
          "--repo",
          REPO,
          "--ticket",
          "JAM-301",
          "--task-file",
          taskFile,
        ],
        { env: { HOME: home }, json: true, stderr: () => {} },
        deps,
      ),
      workerRun(
        [
          "start",
          "--repo",
          REPO,
          "--ticket",
          "JAM-302",
          "--task-file",
          taskFile,
        ],
        { env: { HOME: home }, json: true, stderr: () => {} },
        deps,
      ),
    ]);

    expect(r1.exitCode).toBe(0);
    expect(r2.exitCode).toBe(0);
    expect(seen.map((s) => s.ticket).sort()).toEqual(["JAM-301", "JAM-302"]);
    expect(seen[0].instanceId).not.toBe(seen[1].instanceId);
  });

  it("REQ-PAR-6 admin patch adds --target workspace to start-agent with fail-closed recipe constant and sanitized SDLC_TICKET env", async () => {
    const startAgent = await loadPatchedStartAgent();
    expect(startAgent.WORKSPACE_TARGET).toBe("workspace");
    expect(startAgent.WORKSPACE_RECIPE_ID).toBe("mac-docker");
    expect("WORKSPACE_RECIPE_ARGS" in startAgent).toBe(true);
    expect(typeof startAgent.workspaceLauncherEnv).toBe("function");

    const wsOptions = {
      target: "workspace",
      repo: REPO,
      ticket: "JAM-392",
      spec: "/tmp/task.md",
      item: "42",
      name: "jam-392-builder",
    };

    // Fail closed when host Orca lacks a verified recipe-dispatch flag (WORKSPACE_RECIPE_ARGS is null).
    // Never silently emit --environment mac-docker (which targets a paired server, not a recipe).
    if (startAgent.WORKSPACE_RECIPE_ARGS === null) {
      expect(() =>
        startAgent.planWorkerStart(
          wsOptions,
          undefined,
          undefined,
          null,
          DEFAULT_SDLC_CONFIG,
        ),
      ).toThrow(/unsupported|recipe/i);
    }

    // Never allow --environment or --on as recipe-selection args (paired-server confusion).
    for (const badRecipeArgs of [
      ["--environment", "mac-docker"],
      ["--on", "mac-docker"],
      ["--recipe", "other-recipe"],
      ["--recipe"],
    ]) {
      expect(() =>
        startAgent.planWorkerStart(
          wsOptions,
          undefined,
          undefined,
          null,
          DEFAULT_SDLC_CONFIG,
          badRecipeArgs,
        ),
      ).toThrow();
    }

    // When a verified recipe-selection argument pair is supplied (or configured in WORKSPACE_RECIPE_ARGS),
    // planWorkerStart emits that exact pair with container GLM placement and no --on / --environment / --setup.
    const verifiedRecipeArgs = startAgent.WORKSPACE_RECIPE_ARGS ?? [
      "--recipe",
      startAgent.WORKSPACE_RECIPE_ID,
    ];
    const wsArgs = startAgent.planWorkerStart(
      wsOptions,
      undefined,
      undefined,
      null,
      DEFAULT_SDLC_CONFIG,
      verifiedRecipeArgs,
    );
    const flagIdx = wsArgs.indexOf(verifiedRecipeArgs[0]);
    expect(flagIdx).toBeGreaterThan(-1);
    expect(wsArgs[flagIdx + 1]).toBe(verifiedRecipeArgs[1]);
    expect(wsArgs).toContain("--worktree");
    expect(wsArgs[wsArgs.indexOf("--worktree") + 1]).toBe("new-child");
    expect(wsArgs[wsArgs.indexOf("--repo") + 1]).toBe(REPO);
    expect(wsArgs[wsArgs.indexOf("--agent") + 1]).toBe("pi");
    expect(wsArgs[wsArgs.indexOf("--model") + 1]).toBe("opencode/glm-5.3");
    expect(wsArgs[wsArgs.indexOf("--effort") + 1]).toBe("medium");
    expect(wsArgs[wsArgs.indexOf("--item") + 1]).toBe("42");
    expect(wsArgs).not.toContain("--environment");
    expect(wsArgs).not.toContain("--on");
    expect(wsArgs).not.toContain("--setup");

    // Refuses model/agent/effort override and missing ticket.
    expect(() =>
      startAgent.planWorkerStart(
        {
          target: "workspace",
          repo: REPO,
          ticket: "JAM-392",
          spec: "/tmp/task.md",
          item: "42",
          model: "opencode/glm-5.3",
        },
        undefined,
        undefined,
        null,
        DEFAULT_SDLC_CONFIG,
        verifiedRecipeArgs,
      ),
    ).toThrow(/override/i);
    expect(() =>
      startAgent.planWorkerStart(
        {
          target: "workspace",
          repo: REPO,
          spec: "/tmp/task.md",
          item: "42",
        },
        undefined,
        undefined,
        null,
        DEFAULT_SDLC_CONFIG,
        verifiedRecipeArgs,
      ),
    ).toThrow(/ticket/i);

    // Launcher env strips host secrets and sets canonical SDLC_REPO, SDLC_TICKET, ORCA_VM_INSTANCE_ID.
    const env = startAgent.workspaceLauncherEnv(
      { repo: REPO, ticket: "JAM-392" },
      {
        PATH: "/usr/bin",
        GH_TOKEN: "ghp_secret",
        GITHUB_TOKEN: "ghp_secret2",
        OPENCODE_API_KEY: "oc_secret",
        ORCA_ENVIRONMENT: "old",
        ORCA_PAIRING_CODE: "code",
        ORCA_REMOTE_PAIRING: "remote",
      },
    );
    expect(env.GH_TOKEN).toBeUndefined();
    expect(env.GITHUB_TOKEN).toBeUndefined();
    expect(env.OPENCODE_API_KEY).toBeUndefined();
    expect(env.ORCA_ENVIRONMENT).toBeUndefined();
    expect(env.ORCA_PAIRING_CODE).toBeUndefined();
    expect(env.ORCA_REMOTE_PAIRING).toBeUndefined();
    expect(env.SDLC_TICKET).toBe("JAM-392");
    expect(env.SDLC_REPO).toBe(REPO);
    expect(env.ORCA_VM_INSTANCE_ID).toMatch(/^ws-jam-392-[a-f0-9]{8}$/);

    // Existing host target remains unchanged.
    const hostArgs = startAgent.planWorkerStart({
      target: "host",
      repo: REPO,
      ticket: "JAM-392",
      spec: "/tmp/task.md",
      item: "42",
    });
    expect(hostArgs[hostArgs.indexOf("--environment") + 1]).toBe("local");
    expect(hostArgs).toContain("--setup");
  });
});
