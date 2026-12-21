// JAM-349: tests for bin/keith-auth-tmpfs.mjs with an injected fs layer.
// No Docker, no real /run/sdlc, no real credential values.
import { describe, expect, it } from "vitest";
import {
  moveAuthToTmpfs,
  ensureAuthDir,
  DEFAULT_AUTH_DIR,
  DEFAULT_TARGET,
} from "../bin/keith-auth-tmpfs.mjs";

const FAKE_BYTES = Buffer.from("FAKE-ENC-CREDENTIAL-PAYLOAD-NOT-REAL-0000");

function makeMemoryFs({ initial = {}, fsTypes = {} } = {}) {
  const nodes = new Map();
  // Seed defaults
  nodes.set("/run/sdlc", { type: "dir", mode: 0o700 });
  nodes.set("/home/agent/.config/orca/profiles/local-default", {
    type: "dir",
    mode: 0o700,
  });
  for (const [p, v] of Object.entries(initial)) nodes.set(p, { ...v });

  const makeStat = (n) => ({
    mode: n.mode,
    isFile: () => n.type === "file",
    isDirectory: () => n.type === "dir",
    isSymbolicLink: () => n.type === "symlink",
  });
  const missing = (p) => Object.assign(new Error(`ENOENT: ${p}`), { code: "ENOENT" });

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
      nodes.set(p, { type: "dir", mode: opts.mode ?? 0o755 });
    },
    async chmod(p, mode) {
      const n = nodes.get(p);
      if (!n) throw missing(p);
      n.mode = mode;
    },
    async readFile(p) {
      const n = nodes.get(p);
      if (!n || n.type !== "file") throw missing(p);
      return Buffer.from(n.data);
    },
    async writeFile(p, data, opts = {}) {
      nodes.set(p, {
        type: "file",
        mode: opts.mode ?? 0o600,
        data: Buffer.from(data),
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
      nodes.delete(p);
    },
    async symlink(target, p) {
      nodes.set(p, { type: "symlink", mode: 0o777, target });
    },
    async readlink(p) {
      const n = nodes.get(p);
      if (!n || n.type !== "symlink") throw missing(p);
      return n.target;
    },
  };

  const statFsType = async (p) => {
    if (p in fsTypes) return fsTypes[p];
    if (p.startsWith("/run/sdlc")) return "tmpfs";
    return "ext4";
  };

  return { fs, nodes, statFsType };
}

const SOURCE = "/home/agent/.config/orca/profiles/local-default/account-session.json.enc";

describe("keith-auth-tmpfs: moveAuthToTmpfs", () => {
  it("moves credential file to tmpfs dir (0700) / file (0600), leaves symlink, prints metadata only", async () => {
    const m = makeMemoryFs({
      initial: { [SOURCE]: { type: "file", mode: 0o600, data: FAKE_BYTES } },
    });
    const res = await moveAuthToTmpfs(
      { source: SOURCE, authDir: DEFAULT_AUTH_DIR, target: DEFAULT_TARGET },
      { fs: m.fs, statFsType: m.statFsType },
    );
    expect(res).toMatchObject({
      ok: true,
      mode: "migrate",
      alreadyLinked: false,
      authDir: DEFAULT_AUTH_DIR,
      authDirMode: "0700",
      target: DEFAULT_TARGET,
      targetMode: "0600",
      targetExists: true,
      source: SOURCE,
      symlinkTarget: DEFAULT_TARGET,
      fsType: "tmpfs",
    });
    expect(JSON.stringify(res)).not.toContain(FAKE_BYTES.toString("utf8"));
    expect(m.nodes.get(DEFAULT_AUTH_DIR)).toMatchObject({ type: "dir", mode: 0o700 });
    expect(m.nodes.get(DEFAULT_TARGET)).toMatchObject({ type: "file", mode: 0o600 });
    expect(m.nodes.get(DEFAULT_TARGET).data.equals(FAKE_BYTES)).toBe(true);
    expect(m.nodes.get(SOURCE)).toEqual({ type: "symlink", mode: 0o777, target: DEFAULT_TARGET });
  });

  it("refuses unless /run/sdlc/auth is on tmpfs by stat -f", async () => {
    const m = makeMemoryFs({
      initial: { [SOURCE]: { type: "file", mode: 0o600, data: FAKE_BYTES } },
      fsTypes: { "/run/sdlc": "ext4", "/run/sdlc/auth": "ext4" },
    });
    await expect(
      moveAuthToTmpfs(
        { source: SOURCE, authDir: DEFAULT_AUTH_DIR, target: DEFAULT_TARGET },
        { fs: m.fs, statFsType: m.statFsType },
      ),
    ).rejects.toThrow(/tmpfs/i);
    // Original file untouched
    expect(m.nodes.get(SOURCE).type).toBe("file");
    expect(m.nodes.has(DEFAULT_TARGET)).toBe(false);
  });

  it("is idempotent when source is already symlinked to target", async () => {
    const m = makeMemoryFs({
      initial: {
        [DEFAULT_AUTH_DIR]: { type: "dir", mode: 0o755 },
        [DEFAULT_TARGET]: { type: "file", mode: 0o644, data: FAKE_BYTES },
        [SOURCE]: { type: "symlink", mode: 0o777, target: DEFAULT_TARGET },
      },
    });
    const res = await moveAuthToTmpfs(
      { source: SOURCE, authDir: DEFAULT_AUTH_DIR, target: DEFAULT_TARGET },
      { fs: m.fs, statFsType: m.statFsType },
    );
    expect(res).toMatchObject({
      ok: true,
      alreadyLinked: true,
      authDirMode: "0700",
      targetMode: "0600",
      targetExists: true,
    });
    expect(m.nodes.get(DEFAULT_AUTH_DIR).mode).toBe(0o700);
    expect(m.nodes.get(DEFAULT_TARGET).mode).toBe(0o600);
    expect(JSON.stringify(res)).not.toContain(FAKE_BYTES.toString("utf8"));
  });

  it("refuses when source is a symlink pointing to an unexpected target", async () => {
    const m = makeMemoryFs({
      initial: { [SOURCE]: { type: "symlink", mode: 0o777, target: "/tmp/other" } },
    });
    await expect(
      moveAuthToTmpfs(
        { source: SOURCE, authDir: DEFAULT_AUTH_DIR, target: DEFAULT_TARGET },
        { fs: m.fs, statFsType: m.statFsType },
      ),
    ).rejects.toThrow(/symlink/i);
  });

  it("refuses when source does not exist", async () => {
    const m = makeMemoryFs();
    await expect(
      moveAuthToTmpfs(
        { source: SOURCE, authDir: DEFAULT_AUTH_DIR, target: DEFAULT_TARGET },
        { fs: m.fs, statFsType: m.statFsType },
      ),
    ).rejects.toThrow(/not found|sign in/i);
  });

  it("refuses when source is a directory", async () => {
    const m = makeMemoryFs({
      initial: { [SOURCE]: { type: "dir", mode: 0o700 } },
    });
    await expect(
      moveAuthToTmpfs(
        { source: SOURCE, authDir: DEFAULT_AUTH_DIR, target: DEFAULT_TARGET },
        { fs: m.fs, statFsType: m.statFsType },
      ),
    ).rejects.toThrow(/regular file/i);
  });
});

describe("keith-auth-tmpfs: --ensure mode", () => {
  it("creates /run/sdlc/auth (0700) without creating any credential file", async () => {
    const m = makeMemoryFs({
      initial: { [SOURCE]: { type: "symlink", mode: 0o777, target: DEFAULT_TARGET } },
    });
    const res = await ensureAuthDir(
      { source: SOURCE, authDir: DEFAULT_AUTH_DIR, target: DEFAULT_TARGET },
      { fs: m.fs, statFsType: m.statFsType },
    );
    expect(res).toMatchObject({
      ok: true,
      mode: "ensure",
      authDir: DEFAULT_AUTH_DIR,
      authDirMode: "0700",
      fsType: "tmpfs",
      targetExists: false,
      symlinkOk: true,
    });
    expect(m.nodes.get(DEFAULT_AUTH_DIR)).toMatchObject({ type: "dir", mode: 0o700 });
    expect(m.nodes.has(DEFAULT_TARGET)).toBe(false);
  });

  it("refuses when parent or auth dir is not tmpfs", async () => {
    const m = makeMemoryFs({
      fsTypes: { "/run/sdlc": "overlay", "/run/sdlc/auth": "overlay" },
    });
    await expect(
      ensureAuthDir(
        { authDir: DEFAULT_AUTH_DIR, target: DEFAULT_TARGET },
        { fs: m.fs, statFsType: m.statFsType },
      ),
    ).rejects.toThrow(/tmpfs/i);
    expect(m.nodes.has(DEFAULT_AUTH_DIR)).toBe(false);
  });

  it("is idempotent and fixes permissive directory mode to 0700", async () => {
    const m = makeMemoryFs({
      initial: { [DEFAULT_AUTH_DIR]: { type: "dir", mode: 0o755 } },
    });
    const res = await ensureAuthDir(
      { authDir: DEFAULT_AUTH_DIR, target: DEFAULT_TARGET },
      { fs: m.fs, statFsType: m.statFsType },
    );
    expect(res.ok).toBe(true);
    expect(res.authDirMode).toBe("0700");
    expect(m.nodes.get(DEFAULT_AUTH_DIR).mode).toBe(0o700);
  });
});
