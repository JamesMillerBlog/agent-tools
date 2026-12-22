// Orca persists its workspace root on first start. A profile first created while
// HOME=/root keeps /root/orca/workspaces, which the unprivileged agent cannot
// stat. Move only such a profile aside (never delete) so Orca recreates it under
// the agent HOME. Reads settings only; never prints their content.
import { lstat, readdir, readFile, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";

const ORCAD_LOCK_NAME = "orcad.lock";
const ORCAD_SOCKET_RE = /^o-(\d+)-.+\.sock$/;

function defaultIsPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

async function defaultHasLiveOrcad() {
  const entries = await readdir("/proc");
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    const pid = Number(entry);
    if (pid === process.pid) continue;
    try {
      const cmdline = await readFile(`/proc/${entry}/cmdline`, "utf8");
      if (/\borcad\.js\b/.test(cmdline)) return true;
    } catch {
      /* Process exited between readdir and readFile. */
    }
  }
  return false;
}

function parseLockPid(raw) {
  try {
    const parsed = JSON.parse(raw);
    if (Number.isInteger(parsed?.pid) && parsed.pid > 0) return parsed.pid;
  } catch {}
  const plain = raw.match(/^\s*(\d+)\s*$/);
  if (plain) return Number(plain[1]);
  const labeled = raw.match(/\bpid[:=\s]+(\d+)\b/i);
  return labeled ? Number(labeled[1]) : null;
}

/**
 * Remove stale orcad.lock and o-<pid>-*.sock files in the data root when no
 * orcad process is running and no referenced PID is alive in the current PID
 * namespace. Never removes files while an orcad process or lock PID is alive.
 */
export async function cleanupStaleOrcadLock(
  userData,
  { isPidAlive = defaultIsPidAlive, hasLiveOrcad = defaultHasLiveOrcad } = {},
) {
  let entries;
  try {
    entries = await readdir(userData);
  } catch (err) {
    if (err?.code === "ENOENT") return { removed: [], skipped: null };
    throw err;
  }
  const hasLock = entries.includes(ORCAD_LOCK_NAME);
  const sockets = entries.filter((name) => ORCAD_SOCKET_RE.test(name));
  if (!hasLock && sockets.length === 0) return { removed: [], skipped: null };

  try {
    if (await hasLiveOrcad()) return { removed: [], skipped: "orcad-running" };
  } catch {
    return { removed: [], skipped: "proc-unreadable" };
  }

  const removed = [];
  if (hasLock) {
    const lockPath = join(userData, ORCAD_LOCK_NAME);
    let st;
    try {
      st = await lstat(lockPath);
    } catch (err) {
      if (err?.code !== "ENOENT") throw err;
    }
    if (st?.isFile()) {
      let pid = null;
      try {
        pid = parseLockPid(await readFile(lockPath, "utf8"));
      } catch {}
      if (pid && isPidAlive(pid)) {
        return { removed: [], skipped: "lock-pid-alive" };
      }
      await rm(lockPath, { force: true });
      removed.push(ORCAD_LOCK_NAME);
    }
  }

  for (const name of sockets) {
    const match = name.match(ORCAD_SOCKET_RE);
    const sockPid = Number(match[1]);
    if (sockPid > 0 && isPidAlive(sockPid)) continue;
    const sockPath = join(userData, name);
    let st;
    try {
      st = await lstat(sockPath);
    } catch (err) {
      if (err?.code === "ENOENT") continue;
      throw err;
    }
    if (st.isSocket() || st.isFile()) {
      await rm(sockPath, { force: true });
      removed.push(name);
    }
  }
  return { removed, skipped: null };
}
export const ROOT_HOME_WORKSPACE = /^\/root(\/|$)/;
export function needsHomeMigration(settingsPayload) {
  try {
    const dir = JSON.parse(settingsPayload).workspaceDir;
    return typeof dir === "string" && ROOT_HOME_WORKSPACE.test(dir);
  } catch {
    return false;
  }
}
export async function migrateRootHomeProfile(userData, now = Date.now()) {
  const profile = join(userData, "profiles", "local-default");
  const database = join(profile, "profile-state.db");
  try {
    await stat(database);
  } catch {
    return false;
  }
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(database, { readOnly: true });
  let payload;
  try {
    payload = db
      .prepare("select payload from profile_state_documents where domain=?")
      .get("settings")?.payload;
  } finally {
    db.close();
  }
  if (!needsHomeMigration(String(payload ?? ""))) return false;
  await rename(profile, `${profile}.root-home-${now}`);
  return true;
}
