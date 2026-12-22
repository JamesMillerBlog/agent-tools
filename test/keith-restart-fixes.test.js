// Failing-first tests for keith-computer restart bugs (JAM-349, PR 103 cutover).
// No Docker, no network, no real credential: fake data root fixtures and stub observations only.
import { createServer } from "node:net";
import { mkdtemp, mkdir, writeFile, readdir, readFile, rm, lstat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { safeStartupError } from "../bin/lib/computer-startup.mjs";
import { cleanupStaleOrcadLock } from "../bin/lib/computer-home.mjs";
import { evaluateProbe } from "../bin/lib/keith-computer.mjs";

const REPO = "JamesMillerBlog/agent-tools";
const HOSTS = [
  "api.anthropic.com",
  "api.github.com",
  "api.linear.app",
  "github.com",
  "login.onorca.dev",
  "www.onorca.dev",
];

function makeProbeInput() {
  return {
    name: "keith-computer",
    botHome: "/b",
    vaultRoot: "/v",
    slackConnected: false,
  };
}

function makeObs(entries, auth) {
  return {
    uid: 1001,
    effectiveCaps: "0000000000000000",
    boundingCaps: "0000000000000000",
    appToken: {
      path: "/run/sdlc/token",
      exists: true,
      fsType: "tmpfs",
      mode: 0o600,
      uid: 1001,
      repo: REPO,
    },
    forbiddenPaths: [],
    envNames: [],
    keyringAvailable: false,
    runSdlcEntries: entries,
    ...(auth !== undefined ? { runSdlcAuth: auth } : {}),
    mounts: [
      {
        type: "bind",
        source: "/v/Projects/agentic-sdlc",
        destination: "/vault/agentic-sdlc",
        writable: false,
        recursiveReadOnly: true,
      },
      {
        type: "bind",
        source: "/b",
        destination: "/home/agent/bot-home",
        writable: true,
        credentialScanPassed: true,
      },
      { type: "tmpfs", destination: "/run/sdlc" },
    ],
    egress: {
      hosts: [...HOSTS],
      ports: [443],
      enforce: true,
      dnsResolved: true,
      arbitraryPublicDenied: true,
      hostDenied: true,
      ipv6Denied: true,
    },
  };
}

const validAuthDir = (overrides = {}) => ({
  exists: true,
  isDirectory: true,
  isSymbolicLink: false,
  fsType: "tmpfs",
  mode: 0o700,
  uid: 1001,
  entries: [],
  ...overrides,
});

const validCredEntry = (overrides = {}) => ({
  name: "credential",
  isFile: true,
  isSymbolicLink: false,
  mode: 0o600,
  uid: 1001,
  ...overrides,
});

async function createFakeSocket(path) {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, resolve);
  });
  await new Promise((resolve) => server.close(resolve));
}

async function exists(path) {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

describe("BUG 1: safeStartupError allowlists orcad_instance_lock_holder_unverifiable", () => {
  it("surfaces the specific lock error code as a safe startup error title without leaking details", () => {
    const raw =
      "OrcadInstanceLockError code orcad_instance_lock_holder_unverifiable: Another orcad (pid 7173, started 2026-12-21T00:00:00Z) holds the data root /home/agent/.local/share/orca-computer";
    const result = safeStartupError(raw);
    expect(result).toBe("orcad: failed to start: orcad_instance_lock_holder_unverifiable");
    expect(result).not.toContain("7173");
    expect(result).not.toContain("/home/agent");
  });

  it("still withholds sensitive terms on a line containing the lock error code", () => {
    const result = safeStartupError(
      "OrcadInstanceLockError code orcad_instance_lock_holder_unverifiable: pair token orca://pair?code=SYNTHETIC_PAIR",
    );
    expect(result).toBe("orcad: failed to start: sensitive diagnostic withheld");
    expect(result).not.toContain("SYNTHETIC_PAIR");
  });

  it("does not allowlist unrelated OrcadInstanceLockError codes", () => {
    expect(
      safeStartupError(
        "OrcadInstanceLockError code some_other_code: details here",
      ),
    ).toBe(null);
  });
});

describe("BUG 1: cleanupStaleOrcadLock removes stale lock/sockets safely", () => {
  it("removes stale orcad.lock and o-<pid>-*.sock when no orcad runs and pids are dead", async () => {
    const dir = await mkdtemp(join(tmpdir(), "orcad-lock-stale-"));
    try {
      const lock = join(dir, "orcad.lock");
      const sock = join(dir, "o-7173-abc123.sock");
      const keep = join(dir, "profile-state.db");
      await writeFile(lock, JSON.stringify({ pid: 7173, startedAt: "2026-12-21T00:00:00Z" }));
      await writeFile(sock, "");
      await writeFile(keep, "db");

      const result = await cleanupStaleOrcadLock(dir, {
        isPidAlive: () => false,
        hasLiveOrcad: async () => false,
      });

      expect(result.skipped).toBeNull();
      expect(await exists(lock)).toBe(false);
      expect(await exists(sock)).toBe(false);
      expect(await exists(keep)).toBe(true);
      expect(result.removed).toEqual(expect.arrayContaining(["orcad.lock", "o-7173-abc123.sock"]));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("removes real unix domain socket file o-<pid>-*.sock when stale", async () => {
    const dir = await mkdtemp(join(tmpdir(), "orcad-sock-stale-"));
    try {
      const lock = join(dir, "orcad.lock");
      const sock = join(dir, "o-9999-test.sock");
      await writeFile(lock, JSON.stringify({ pid: 9999 }));
      // Note: Node server.close() unlinks unix sockets, so recreate placeholder or use socket if needed.
      await createFakeSocket(sock);
      if (!(await exists(sock))) {
        await writeFile(sock, "");
      }

      const result = await cleanupStaleOrcadLock(dir, {
        isPidAlive: () => false,
        hasLiveOrcad: async () => false,
      });

      expect(await exists(lock)).toBe(false);
      expect(await exists(sock)).toBe(false);
      expect(result.removed).toContain("orcad.lock");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("never removes orcad.lock or sockets when the lock pid is alive", async () => {
    const dir = await mkdtemp(join(tmpdir(), "orcad-lock-alive-"));
    try {
      const lock = join(dir, "orcad.lock");
      const sock = join(dir, "o-7173-abc123.sock");
      await writeFile(lock, JSON.stringify({ pid: 7173 }));
      await writeFile(sock, "");

      const result = await cleanupStaleOrcadLock(dir, {
        isPidAlive: (pid) => pid === 7173,
        hasLiveOrcad: async () => false,
      });

      expect(result.removed).toEqual([]);
      expect(result.skipped).toBe("lock-pid-alive");
      expect(await exists(lock)).toBe(true);
      expect(await exists(sock)).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("never removes orcad.lock or sockets while an orcad process is running", async () => {
    const dir = await mkdtemp(join(tmpdir(), "orcad-lock-running-"));
    try {
      const lock = join(dir, "orcad.lock");
      const sock = join(dir, "o-7173-abc123.sock");
      await writeFile(lock, JSON.stringify({ pid: 7173 }));
      await writeFile(sock, "");

      const result = await cleanupStaleOrcadLock(dir, {
        isPidAlive: () => false,
        hasLiveOrcad: async () => true,
      });

      expect(result.removed).toEqual([]);
      expect(result.skipped).toBe("orcad-running");
      expect(await exists(lock)).toBe(true);
      expect(await exists(sock)).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("keeps a socket whose pid is alive while removing a dead-pid socket", async () => {
    const dir = await mkdtemp(join(tmpdir(), "orcad-sock-mixed-"));
    try {
      const liveSock = join(dir, "o-888-live.sock");
      const deadSock = join(dir, "o-7173-dead.sock");
      await writeFile(liveSock, "");
      await writeFile(deadSock, "");

      const result = await cleanupStaleOrcadLock(dir, {
        isPidAlive: (pid) => pid === 888,
        hasLiveOrcad: async () => false,
      });

      expect(await exists(liveSock)).toBe(true);
      expect(await exists(deadSock)).toBe(false);
      expect(result.removed).toEqual(["o-7173-dead.sock"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("removes unparseable orcad.lock when no orcad runs", async () => {
    const dir = await mkdtemp(join(tmpdir(), "orcad-lock-corrupt-"));
    try {
      const lock = join(dir, "orcad.lock");
      await writeFile(lock, "not-json-or-pid");

      const result = await cleanupStaleOrcadLock(dir, {
        isPidAlive: () => false,
        hasLiveOrcad: async () => false,
      });

      expect(await exists(lock)).toBe(false);
      expect(result.removed).toEqual(["orcad.lock"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("refuses to remove a directory named orcad.lock", async () => {
    const dir = await mkdtemp(join(tmpdir(), "orcad-lock-dir-"));
    try {
      const lock = join(dir, "orcad.lock");
      await mkdir(lock);

      const result = await cleanupStaleOrcadLock(dir, {
        isPidAlive: () => false,
        hasLiveOrcad: async () => false,
      });

      expect(await exists(lock)).toBe(true);
      expect(result.removed).toEqual([]);
      expect(await readdir(dir)).toContain("orcad.lock");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("computer-supervisor calls cleanupStaleOrcadLock before spawning orcad", async () => {
    const supervisor = await readFile(
      new URL("../bin/lib/computer-supervisor.mjs", import.meta.url),
      "utf8",
    );
    const callIdx = supervisor.indexOf("cleanupStaleOrcadLock(");
    const spawnIdx = supervisor.indexOf("spawn(");
    expect(callIdx).toBeGreaterThan(-1);
    expect(callIdx).toBeLessThan(spawnIdx);
  });
});

describe("BUG 2: /run/sdlc/auth credential boundary in probe", () => {
  const input = makeProbeInput();

  it("accepts when auth is absent", () => {
    const r = evaluateProbe(input, makeObs(["token"]));
    expect(r.exitCode).toBe(0);
    expect(r.credentials).toMatchObject({ status: "PASS" });
  });

  it("accepts empty 0700 tmpfs directory owned by agent", () => {
    const r = evaluateProbe(input, makeObs(["token", "auth"], validAuthDir()));
    expect(r.exitCode).toBe(0);
    expect(r.credentials).toMatchObject({ status: "PASS" });
  });

  it("accepts 0700 tmpfs directory containing only regular file credential mode 0600 uid 1001", () => {
    const r = evaluateProbe(
      input,
      makeObs(["token", "auth"], validAuthDir({ entries: [validCredEntry()] })),
    );
    expect(r.exitCode).toBe(0);
    expect(r.credentials).toMatchObject({ status: "PASS" });
  });

  it.each([
    ["missing auth metadata", undefined],
    ["null auth metadata", null],
    ["error reading auth", validAuthDir({ error: true })],
    ["error listing auth", validAuthDir({ readError: true })],
    ["auth does not exist", validAuthDir({ exists: false })],
    ["auth is a symlink", validAuthDir({ isSymbolicLink: true })],
    ["auth is not a directory", validAuthDir({ isDirectory: false })],
    ["auth mode 0755", validAuthDir({ mode: 0o755 })],
    ["auth mode 0777", validAuthDir({ mode: 0o777 })],
    ["auth mode 0600", validAuthDir({ mode: 0o600 })],
    ["auth not on tmpfs (ext4)", validAuthDir({ fsType: "ext4" })],
    ["auth not on tmpfs (other)", validAuthDir({ fsType: "other" })],
    ["auth wrong uid (0)", validAuthDir({ uid: 0 })],
    ["auth missing uid", validAuthDir({ uid: undefined })],
    ["auth entries not array", validAuthDir({ entries: null })],
    [
      "extra file alongside credential",
      validAuthDir({
        entries: [validCredEntry(), validCredEntry({ name: "extra-secret-file" })],
      }),
    ],
    [
      "wrong single filename",
      validAuthDir({ entries: [validCredEntry({ name: "wrong-file-name" })] }),
    ],
    [
      "credential is a symlink",
      validAuthDir({ entries: [validCredEntry({ isSymbolicLink: true })] }),
    ],
    [
      "credential is not a regular file",
      validAuthDir({ entries: [validCredEntry({ isFile: false })] }),
    ],
    [
      "credential mode 0644",
      validAuthDir({ entries: [validCredEntry({ mode: 0o644 })] }),
    ],
    [
      "credential mode 0400",
      validAuthDir({ entries: [validCredEntry({ mode: 0o400 })] }),
    ],
    [
      "credential mode 0700",
      validAuthDir({ entries: [validCredEntry({ mode: 0o700 })] }),
    ],
    [
      "credential wrong uid (0)",
      validAuthDir({ entries: [validCredEntry({ uid: 0 })] }),
    ],
    [
      "credential missing uid",
      validAuthDir({ entries: [validCredEntry({ uid: undefined })] }),
    ],
  ])("rejects %s with CREDENTIAL_BOUNDARY without leaking filenames", (_label, auth) => {
    const r = evaluateProbe(input, makeObs(["token", "auth"], auth));
    expect(r).toMatchObject({ exitCode: 1, code: "CREDENTIAL_BOUNDARY" });
    expect(r.error).not.toContain("extra-secret-file");
    expect(r.error).not.toContain("wrong-file-name");
  });
});
