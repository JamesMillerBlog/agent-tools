// JAM-349: tests for bin/lib/keith-auth-guard.mjs with injected fs, clock and logger.
// No Docker, no real /run/sdlc, no real credential values.
import { describe, expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";
import {
  DEFAULT_AUTH_DIR,
  DEFAULT_TARGET,
} from "../bin/keith-auth-tmpfs.mjs";
import {
  AUTH_GUARD_FLAG,
  STRAY_PATTERNS,
  guardTick,
  isStraySibling,
  scanAndRemoveStrays,
  startAuthGuard,
  shouldEnableAuthGuard,
} from "../bin/lib/keith-auth-guard.mjs";

const FAKE_OLD = Buffer.from("FAKE-OLD-CREDENTIAL-0000");
const FAKE_NEW = Buffer.from("FAKE-NEW-CREDENTIAL-99999999");
const SOURCE = "/home/agent/.local/share/orca-computer/profiles/local-default/account-session.json.enc";
const PROFILE_DIR = "/home/agent/.local/share/orca-computer/profiles/local-default";

function makeMemoryFs({ initial = {}, fsTypes = {}, defaultUid = 1001 } = {}) {
  const nodes = new Map();
  nodes.set("/run/sdlc", { type: "dir", mode: 0o700, uid: defaultUid, mtimeMs: 1000, birthtimeMs: 1000 });
  nodes.set("/home/agent/.local/share/orca-computer", { type: "dir", mode: 0o700, uid: defaultUid, mtimeMs: 1000, birthtimeMs: 1000 });
  nodes.set(PROFILE_DIR, { type: "dir", mode: 0o700, uid: defaultUid, mtimeMs: 1000, birthtimeMs: 1000 });
  for (const [p, v] of Object.entries(initial)) {
    nodes.set(p, {
      uid: defaultUid,
      mtimeMs: 1000,
      birthtimeMs: 1000,
      ...v,
    });
  }

  const makeStat = (n) => ({
    mode: n.mode,
    uid: n.uid ?? defaultUid,
    size: n.type === "file" ? (n.data?.length ?? 0) : 0,
    mtimeMs: n.mtimeMs ?? 1000,
    birthtimeMs: n.birthtimeMs ?? n.mtimeMs ?? 1000,
    isFile: () => n.type === "file",
    isDirectory: () => n.type === "dir",
    isSymbolicLink: () => n.type === "symlink",
  });
  const missing = (p) => Object.assign(new Error(`ENOENT: ${p}`), { code: "ENOENT" });

  const written = [];
  const unlinked = [];

  const fs = {
    async lstat(p) {
      const n = nodes.get(p);
      if (!n) throw missing(p);
      return makeStat(n);
    },
    async stat(p) {
      let cur = p;
      for (let i = 0; i < 8; i++) {
        const n = nodes.get(cur);
        if (!n) throw missing(cur);
        if (n.type !== "symlink") return makeStat(n);
        cur = n.target;
      }
      throw new Error(`ELOOP: ${p}`);
    },
    async mkdir(p, opts = {}) {
      if (nodes.has(p)) {
        if (opts.recursive) return;
        throw Object.assign(new Error(`EEXIST: ${p}`), { code: "EEXIST" });
      }
      nodes.set(p, { type: "dir", mode: opts.mode ?? 0o755, uid: defaultUid, mtimeMs: 1000, birthtimeMs: 1000 });
    },
    async chmod(p, mode) {
      const n = nodes.get(p);
      if (!n) throw missing(p);
      n.mode = mode;
    },
    async readdir(p) {
      const prefix = p.endsWith("/") ? p : `${p}/`;
      const names = [];
      for (const k of nodes.keys()) {
        if (k.startsWith(prefix)) {
          const rest = k.slice(prefix.length);
          if (rest && !rest.includes("/")) names.push(rest);
        }
      }
      return names;
    },
    async readFile(p) {
      const n = nodes.get(p);
      if (!n || n.type !== "file") throw missing(p);
      return Buffer.from(n.data);
    },
    async writeFile(p, data, opts = {}) {
      const buf = Buffer.from(data);
      written.push({ path: p, length: buf.length, allZero: buf.every((b) => b === 0) });
      const prev = nodes.get(p);
      nodes.set(p, {
        type: "file",
        mode: opts.mode ?? prev?.mode ?? 0o600,
        uid: prev?.uid ?? defaultUid,
        mtimeMs: prev?.mtimeMs ?? 1000,
        birthtimeMs: prev?.birthtimeMs ?? 1000,
        data: buf,
      });
    },
    async rename(from, to) {
      const n = nodes.get(from);
      if (!n) throw missing(from);
      nodes.set(to, n);
      nodes.delete(from);
    },
    async unlink(p) {
      if (!nodes.has(p)) throw missing(p);
      unlinked.push(p);
      nodes.delete(p);
    },
    async symlink(target, p) {
      nodes.set(p, { type: "symlink", mode: 0o777, uid: defaultUid, target, mtimeMs: 1000, birthtimeMs: 1000 });
    },
    async readlink(p) {
      const n = nodes.get(p);
      if (!n || n.type !== "symlink") throw missing(p);
      return n.target;
    },
    async access(p) {
      if (!nodes.has(p)) throw missing(p);
    },
  };

  const statFsType = async (p) => {
    if (p in fsTypes) return fsTypes[p];
    if (p.startsWith("/run/sdlc")) return "tmpfs";
    return "ext4";
  };

  return { fs, nodes, statFsType, written, unlinked };
}

describe("keith-auth-guard: flag file gating", () => {
  it("enables only when the flag file exists", async () => {
    const off = makeMemoryFs();
    expect(await shouldEnableAuthGuard(AUTH_GUARD_FLAG, { fs: off.fs })).toBe(false);

    const on = makeMemoryFs({
      initial: { [AUTH_GUARD_FLAG]: { type: "file", mode: 0o644, data: Buffer.alloc(0) } },
    });
    expect(await shouldEnableAuthGuard(AUTH_GUARD_FLAG, { fs: on.fs })).toBe(true);
  });

  it("supervisor wires the guard behind the flag file and runs ensure before spawning orcad", async () => {
    const supervisor = await readFile(
      new URL("../bin/lib/computer-supervisor.mjs", import.meta.url),
      "utf8",
    );
    expect(supervisor).toContain("keith-auth-guard.mjs");
    expect(supervisor).toContain("auth-guard");
    expect(supervisor).toContain("access(`${root}/auth-guard`)");
    expect(supervisor).toContain("startAuthGuard");
    const guardIdx = supervisor.indexOf("startAuthGuard");
    const spawnIdx = supervisor.indexOf("const child = spawn(");
    expect(guardIdx).toBeGreaterThan(-1);
    expect(spawnIdx).toBeGreaterThan(guardIdx);
  });
});

describe("keith-auth-guard: guardTick migration and mtime rules", () => {
  it("migrates a non-empty regular file on disk to tmpfs and logs metadata only", async () => {
    const m = makeMemoryFs({
      initial: {
        [SOURCE]: { type: "file", mode: 0o600, data: FAKE_NEW, mtimeMs: 2000, birthtimeMs: 2000 },
      },
    });
    const logs = [];
    const res = await guardTick(
      { source: SOURCE, authDir: DEFAULT_AUTH_DIR, target: DEFAULT_TARGET, startedAtMs: 1500, agentUid: 1001 },
      { fs: m.fs, statFsType: m.statFsType, now: () => "2026-12-21T00:00:00.000Z", log: (l) => logs.push(l) },
    );
    expect(res.action).toBe("migrated");
    expect(m.nodes.get(SOURCE)).toMatchObject({ type: "symlink", target: DEFAULT_TARGET });
    expect(m.nodes.get(DEFAULT_TARGET).data.equals(FAKE_NEW)).toBe(true);
    expect(m.nodes.get(DEFAULT_TARGET).mode).toBe(0o600);
    expect(m.nodes.get(DEFAULT_AUTH_DIR).mode).toBe(0o700);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain("2026-12-21T00:00:00.000Z");
    expect(logs[0]).toContain("migrated");
    expect(logs[0]).toContain("0700");
    expect(logs[0]).toContain("0600");
    expect(logs[0]).not.toContain(FAKE_NEW.toString("utf8"));
    expect(logs[0]).not.toContain(String(FAKE_NEW.length));
  });

  it("prefers newer target by mtime, zeroes and unlinks disk copy, restores symlink", async () => {
    const m = makeMemoryFs({
      initial: {
        [DEFAULT_AUTH_DIR]: { type: "dir", mode: 0o700 },
        [DEFAULT_TARGET]: { type: "file", mode: 0o600, data: FAKE_NEW, mtimeMs: 5000 },
        [SOURCE]: { type: "file", mode: 0o600, data: FAKE_OLD, mtimeMs: 2000 },
      },
    });
    const logs = [];
    const res = await guardTick(
      { source: SOURCE, authDir: DEFAULT_AUTH_DIR, target: DEFAULT_TARGET, startedAtMs: 1500, agentUid: 1001 },
      { fs: m.fs, statFsType: m.statFsType, now: () => "2026-12-21T00:00:01.000Z", log: (l) => logs.push(l) },
    );
    expect(res.action).toBe("kept-newer-target");
    expect(m.nodes.get(DEFAULT_TARGET).data.equals(FAKE_NEW)).toBe(true);
    expect(m.nodes.get(SOURCE)).toMatchObject({ type: "symlink", target: DEFAULT_TARGET });
    expect(m.written.some((w) => w.path === SOURCE && w.allZero)).toBe(true);
    expect(m.unlinked).toContain(SOURCE);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain("kept-newer-target");
    expect(logs[0]).not.toContain(FAKE_OLD.toString("utf8"));
    expect(logs[0]).not.toContain(FAKE_NEW.toString("utf8"));
  });

  it("prefers newer disk file over older tmpfs target", async () => {
    const m = makeMemoryFs({
      initial: {
        [DEFAULT_AUTH_DIR]: { type: "dir", mode: 0o700 },
        [DEFAULT_TARGET]: { type: "file", mode: 0o600, data: FAKE_OLD, mtimeMs: 2000 },
        [SOURCE]: { type: "file", mode: 0o600, data: FAKE_NEW, mtimeMs: 6000 },
      },
    });
    const logs = [];
    const res = await guardTick(
      { source: SOURCE, authDir: DEFAULT_AUTH_DIR, target: DEFAULT_TARGET, startedAtMs: 1500, agentUid: 1001 },
      { fs: m.fs, statFsType: m.statFsType, now: () => "2026-12-21T00:00:02.000Z", log: (l) => logs.push(l) },
    );
    expect(res.action).toBe("migrated");
    expect(m.nodes.get(DEFAULT_TARGET).data.equals(FAKE_NEW)).toBe(true);
    expect(m.nodes.get(SOURCE)).toMatchObject({ type: "symlink", target: DEFAULT_TARGET });
    expect(logs).toHaveLength(1);
  });

  it("ignores empty regular files and already-linked symlinks without logging", async () => {
    const emptyFs = makeMemoryFs({
      initial: { [SOURCE]: { type: "file", mode: 0o600, data: Buffer.alloc(0), mtimeMs: 2000 } },
    });
    const logs = [];
    const r1 = await guardTick(
      { source: SOURCE, authDir: DEFAULT_AUTH_DIR, target: DEFAULT_TARGET, startedAtMs: 1000, agentUid: 1001 },
      { fs: emptyFs.fs, statFsType: emptyFs.statFsType, log: (l) => logs.push(l) },
    );
    expect(r1.action).toBe("noop");
    expect(emptyFs.nodes.get(SOURCE).type).toBe("file");
    expect(logs).toHaveLength(0);

    const linkedFs = makeMemoryFs({
      initial: {
        [DEFAULT_AUTH_DIR]: { type: "dir", mode: 0o700 },
        [DEFAULT_TARGET]: { type: "file", mode: 0o600, data: FAKE_NEW },
        [SOURCE]: { type: "symlink", mode: 0o777, target: DEFAULT_TARGET },
      },
    });
    const r2 = await guardTick(
      { source: SOURCE, authDir: DEFAULT_AUTH_DIR, target: DEFAULT_TARGET, startedAtMs: 1000, agentUid: 1001 },
      { fs: linkedFs.fs, statFsType: linkedFs.statFsType, log: (l) => logs.push(l) },
    );
    expect(r2.action).toBe("noop");
    expect(logs).toHaveLength(0);
  });

  it("logs 'tmpfs missing' and refuses to fall back to disk when tmpfs is not mounted", async () => {
    const m = makeMemoryFs({
      initial: { [SOURCE]: { type: "file", mode: 0o600, data: FAKE_NEW, mtimeMs: 2000 } },
      fsTypes: { "/run/sdlc": "ext4", "/run/sdlc/auth": "ext4" },
    });
    const logs = [];
    const res = await guardTick(
      { source: SOURCE, authDir: DEFAULT_AUTH_DIR, target: DEFAULT_TARGET, startedAtMs: 1000, agentUid: 1001 },
      { fs: m.fs, statFsType: m.statFsType, now: () => "2026-12-21T00:00:03.000Z", log: (l) => logs.push(l) },
    );
    expect(res.action).toBe("tmpfs-missing");
    expect(m.nodes.get(SOURCE).type).toBe("file");
    expect(m.nodes.has(DEFAULT_TARGET)).toBe(false);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain("tmpfs missing");
  });

  it("catches migration errors, logs without crashing, and allows next tick to retry", async () => {
    const m = makeMemoryFs({
      initial: { [SOURCE]: { type: "file", mode: 0o600, data: FAKE_NEW, mtimeMs: 2000 } },
    });
    let failOnce = true;
    const origRename = m.fs.rename;
    m.fs.rename = async (from, to) => {
      if (failOnce) {
        failOnce = false;
        throw new Error("EXDEV: cross-device link");
      }
      return origRename(from, to);
    };
    const logs = [];
    const r1 = await guardTick(
      { source: SOURCE, authDir: DEFAULT_AUTH_DIR, target: DEFAULT_TARGET, startedAtMs: 1000, agentUid: 1001 },
      { fs: m.fs, statFsType: m.statFsType, log: (l) => logs.push(l) },
    );
    expect(r1.action).toBe("error");
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain("error");

    const r2 = await guardTick(
      { source: SOURCE, authDir: DEFAULT_AUTH_DIR, target: DEFAULT_TARGET, startedAtMs: 1000, agentUid: 1001 },
      { fs: m.fs, statFsType: m.statFsType, log: (l) => logs.push(l) },
    );
    expect(r2.action).toBe("migrated");
    expect(m.nodes.get(SOURCE)).toMatchObject({ type: "symlink", target: DEFAULT_TARGET });
  });
});

describe("keith-auth-guard: stray sibling scan", () => {
  it("matches only explicit credential backup/temp sibling patterns", () => {
    expect(STRAY_PATTERNS.length).toBeGreaterThan(0);
    expect(isStraySibling("account-session.json.enc.tmp")).toBe(true);
    expect(isStraySibling("account-session.json.enc.tmp.123")).toBe(true);
    expect(isStraySibling(".account-session.json.enc.tmp")).toBe(true);
    expect(isStraySibling("account-session.json.enc.bak")).toBe(true);
    expect(isStraySibling("account-session.json.enc-journal")).toBe(true);
    expect(isStraySibling("account-session.json.enc-wal")).toBe(true);
    expect(isStraySibling("account-session.json.enc~")).toBe(true);
    expect(isStraySibling("account-session.json.enc")).toBe(false);
    expect(isStraySibling("profile-state.db")).toBe(false);
    expect(isStraySibling("profile-state.db-wal")).toBe(false);
    expect(isStraySibling("profile-state.db-journal")).toBe(false);
    expect(isStraySibling("settings.json")).toBe(false);
  });

  it("removes only matching files owned by agent and created after guard started", async () => {
    const startedAtMs = 5000;
    const m = makeMemoryFs({
      initial: {
        [`${PROFILE_DIR}/account-session.json.enc.tmp`]: { type: "file", mode: 0o600, uid: 1001, data: FAKE_OLD, birthtimeMs: 6000, mtimeMs: 6000 },
        [`${PROFILE_DIR}/account-session.json.enc.bak`]: { type: "file", mode: 0o600, uid: 1001, data: FAKE_OLD, birthtimeMs: 2000, mtimeMs: 2000 },
        [`${PROFILE_DIR}/account-session.json.enc-journal`]: { type: "file", mode: 0o600, uid: 0, data: FAKE_OLD, birthtimeMs: 6000, mtimeMs: 6000 },
        [`${PROFILE_DIR}/profile-state.db`]: { type: "file", mode: 0o600, uid: 1001, data: Buffer.from("db"), birthtimeMs: 6000, mtimeMs: 6000 },
        [`${PROFILE_DIR}/profile-state.db-journal`]: { type: "file", mode: 0o600, uid: 1001, data: Buffer.from("j"), birthtimeMs: 6000, mtimeMs: 6000 },
      },
    });
    const logs = [];
    const removed = await scanAndRemoveStrays(
      { source: SOURCE, startedAtMs, agentUid: 1001 },
      { fs: m.fs, now: () => "2026-12-21T00:00:04.000Z", log: (l) => logs.push(l) },
    );
    expect(removed).toBe(1);
    expect(m.nodes.has(`${PROFILE_DIR}/account-session.json.enc.tmp`)).toBe(false);
    expect(m.written.some((w) => w.path === `${PROFILE_DIR}/account-session.json.enc.tmp` && w.allZero)).toBe(true);
    // Older file, root-owned file, and unrelated profile files remain untouched.
    expect(m.nodes.has(`${PROFILE_DIR}/account-session.json.enc.bak`)).toBe(true);
    expect(m.nodes.has(`${PROFILE_DIR}/account-session.json.enc-journal`)).toBe(true);
    expect(m.nodes.has(`${PROFILE_DIR}/profile-state.db`)).toBe(true);
    expect(m.nodes.has(`${PROFILE_DIR}/profile-state.db-journal`)).toBe(true);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain("remove-stray");
    expect(logs[0]).not.toContain(FAKE_OLD.toString("utf8"));
  });
});

describe("keith-auth-guard: startAuthGuard lifecycle", () => {
  it("runs ensureAuthDir at boot before starting the polling interval", async () => {
    const m = makeMemoryFs();
    let tickFn = null;
    const setIntervalFn = vi.fn((fn, ms) => {
      tickFn = fn;
      return { unref() {} };
    });
    const clearIntervalFn = vi.fn();
    const handle = await startAuthGuard(
      { source: SOURCE, authDir: DEFAULT_AUTH_DIR, target: DEFAULT_TARGET, intervalMs: 1000, agentUid: 1001 },
      {
        fs: m.fs,
        statFsType: m.statFsType,
        setIntervalFn,
        clearIntervalFn,
        nowMs: () => 5000,
        log: () => {},
      },
    );
    expect(m.nodes.get(DEFAULT_AUTH_DIR)).toMatchObject({ type: "dir", mode: 0o700 });
    expect(setIntervalFn).toHaveBeenCalledWith(expect.any(Function), 1000);
    // Simulate Orca rewriting the file as regular file after boot.
    m.nodes.set(SOURCE, { type: "file", mode: 0o600, uid: 1001, data: FAKE_NEW, mtimeMs: 6000, birthtimeMs: 6000 });
    await tickFn();
    expect(m.nodes.get(SOURCE)).toMatchObject({ type: "symlink", target: DEFAULT_TARGET });
    handle.stop();
    expect(clearIntervalFn).toHaveBeenCalledOnce();
  });

  it("logs 'tmpfs missing' at boot and does not throw when tmpfs is unavailable", async () => {
    const m = makeMemoryFs({
      fsTypes: { "/run/sdlc": "overlay", "/run/sdlc/auth": "overlay" },
    });
    const logs = [];
    const handle = await startAuthGuard(
      { source: SOURCE, authDir: DEFAULT_AUTH_DIR, target: DEFAULT_TARGET, intervalMs: 1000 },
      {
        fs: m.fs,
        statFsType: m.statFsType,
        setIntervalFn: vi.fn(() => ({ unref() {} })),
        clearIntervalFn: vi.fn(),
        log: (l) => logs.push(l),
      },
    );
    expect(logs.some((l) => l.includes("tmpfs missing"))).toBe(true);
    handle.stop();
  });
});
