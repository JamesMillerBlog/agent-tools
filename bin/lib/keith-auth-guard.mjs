// JAM-349: Guard loop that keeps keith-computer's Orca account credential on tmpfs
// (/run/sdlc/auth/credential) behind a symlink after orcad rewrites it on disk.
// Runs as agent inside computer-supervisor.mjs ONLY when /opt/sdlc-orca/auth-guard exists.
// Reuses ensureAuthDir / moveAuthToTmpfs from keith-auth-tmpfs.mjs without duplicating them.
// Logs timestamp, action, fsType and modes only — never credential contents or sizes.
import * as fsp from "node:fs/promises";
import { writeSync } from "node:fs";
import { dirname, join } from "node:path";

const tmpfsModule = await import("./keith-auth-tmpfs.mjs").catch(
  () => import("../keith-auth-tmpfs.mjs"),
);
const {
  ensureAuthDir,
  moveAuthToTmpfs,
  defaultSourcePath,
  DEFAULT_AUTH_DIR,
  DEFAULT_TARGET,
} = tmpfsModule;

export const AUTH_GUARD_FLAG = "/opt/sdlc-orca/auth-guard";
export const DEFAULT_POLL_INTERVAL_MS = 1000;
const MAX_ZERO_BYTES = 1024 * 1024;

// Explicit sibling patterns for backup/temp copies of account-session.json.enc only.
// Never matches account-session.json.enc itself or unrelated profile files (e.g. profile-state.db).
export const STRAY_PATTERNS = Object.freeze([
  /^account-session\.json\.enc\.tmp(?:\..+)?$/,
  /^\.account-session\.json\.enc(?:\..+)?$/,
  /^account-session\.json\.enc\.bak(?:\..+)?$/,
  /^account-session\.json\.enc-journal$/,
  /^account-session\.json\.enc-wal$/,
  /^account-session\.json\.enc-shm$/,
  /^account-session\.json\.enc\.[^/]+\.tmp$/,
  /^account-session\.json\.enc~$/,
]);

const octal = (mode) => `0${(mode & 0o777).toString(8)}`;

function defaultLog(line) {
  try {
    writeSync(3, `${line}\n`);
  } catch {
    try {
      process.stderr.write(`${line}\n`);
    } catch {}
  }
}

export function isStraySibling(name) {
  if (!name || typeof name !== "string") return false;
  return STRAY_PATTERNS.some((re) => re.test(name));
}

export async function shouldEnableAuthGuard(flagPath = AUTH_GUARD_FLAG, { fs = fsp } = {}) {
  try {
    await fs.access(flagPath);
    return true;
  } catch (err) {
    if (err?.code === "ENOENT") return false;
    return false;
  }
}

async function zeroAndUnlink(path, size, fs) {
  if (size > 0 && size <= MAX_ZERO_BYTES) {
    try {
      await fs.writeFile(path, Buffer.alloc(size));
    } catch {
      /* Best-effort zero overwrite before unlink. */
    }
  }
  await fs.unlink(path);
}

/**
 * Scan the credential's directory (non-recursive) for stray backup/temp siblings
 * matching STRAY_PATTERNS, owned by agentUid, and created at or after startedAtMs.
 * Zeroes (when small) and unlinks them. Logs metadata only.
 */
export async function scanAndRemoveStrays(
  {
    source,
    startedAtMs,
    agentUid = typeof process.getuid === "function" ? process.getuid() : 0,
  },
  {
    fs = fsp,
    now = () => new Date().toISOString(),
    log = defaultLog,
  } = {},
) {
  const dir = dirname(source);
  let entries;
  try {
    entries = await fs.readdir(dir);
  } catch {
    return 0;
  }
  let removed = 0;
  for (const name of entries) {
    if (!isStraySibling(name)) continue;
    const fullPath = join(dir, name);
    let st;
    try {
      st = await fs.lstat(fullPath);
    } catch {
      continue;
    }
    if (!st.isFile()) continue;
    if (st.uid !== agentUid) continue;
    const createdMs = st.birthtimeMs ?? st.mtimeMs;
    if (createdMs < startedAtMs) continue;
    try {
      await zeroAndUnlink(fullPath, st.size, fs);
      removed += 1;
      log(`${now()} auth-guard action=remove-stray mode=${octal(st.mode)}`);
    } catch (err) {
      log(`${now()} auth-guard action=error code=${err?.code || "UNLINK_ERR"}`);
    }
  }
  return removed;
}

/**
 * Single guard tick:
 * - lstat the credential path; if non-empty regular file, verify tmpfs via ensureAuthDir
 * - if tmpfs target exists and is newer by mtime, zero/unlink disk copy and symlink back
 * - otherwise migrate via moveAuthToTmpfs (from keith-auth-tmpfs.mjs)
 * - scan for stray sibling temp/backup files
 * Never reads or prints credential contents or sizes. Never crashes.
 */
export async function guardTick(
  {
    source,
    authDir = DEFAULT_AUTH_DIR,
    target = join(authDir, "credential"),
    startedAtMs = 0,
    agentUid = typeof process.getuid === "function" ? process.getuid() : 0,
  },
  {
    fs = fsp,
    statFsType,
    now = () => new Date().toISOString(),
    log = defaultLog,
  } = {},
) {
  const tmpfsDeps = statFsType ? { fs, statFsType } : { fs };
  let result = { action: "noop" };

  try {
    let srcStat;
    try {
      srcStat = await fs.lstat(source);
    } catch (err) {
      if (err?.code === "ENOENT") {
        await scanAndRemoveStrays({ source, startedAtMs, agentUid }, { fs, now, log });
        return result;
      }
      throw err;
    }

    if (srcStat.isFile() && srcStat.size > 0) {
      let ensured;
      try {
        ensured = await ensureAuthDir({ source, authDir, target }, tmpfsDeps);
      } catch (err) {
        if (/tmpfs/i.test(String(err?.message || ""))) {
          log(`${now()} auth-guard action=tmpfs-missing tmpfs missing`);
          return { action: "tmpfs-missing" };
        }
        throw err;
      }

      let preferTarget = false;
      let targetMode = "0600";
      try {
        const targetStat = await fs.stat(target);
        if (targetStat.isFile() && targetStat.mtimeMs > srcStat.mtimeMs) {
          preferTarget = true;
          targetMode = octal(targetStat.mode);
        }
      } catch (err) {
        if (err?.code !== "ENOENT") throw err;
      }

      if (preferTarget) {
        await fs.chmod(target, 0o600);
        await zeroAndUnlink(source, srcStat.size, fs);
        await fs.symlink(target, source);
        log(
          `${now()} auth-guard action=kept-newer-target fsType=${ensured.fsType} dirMode=${ensured.authDirMode} targetMode=0600`,
        );
        result = {
          action: "kept-newer-target",
          fsType: ensured.fsType,
          dirMode: ensured.authDirMode,
          targetMode,
        };
      } else {
        const migrated = await moveAuthToTmpfs({ source, authDir, target }, tmpfsDeps);
        log(
          `${now()} auth-guard action=migrated fsType=${migrated.fsType} dirMode=${migrated.authDirMode} targetMode=${migrated.targetMode || "none"}`,
        );
        result = {
          action: "migrated",
          fsType: migrated.fsType,
          dirMode: migrated.authDirMode,
          targetMode: migrated.targetMode,
        };
      }
    }
  } catch (err) {
    if (/tmpfs/i.test(String(err?.message || ""))) {
      log(`${now()} auth-guard action=tmpfs-missing tmpfs missing`);
      return { action: "tmpfs-missing" };
    }
    log(`${now()} auth-guard action=error code=${err?.code || "ERR"}`);
    result = { action: "error" };
  }

  await scanAndRemoveStrays({ source, startedAtMs, agentUid }, { fs, now, log });
  return result;
}

/**
 * Boot step (--ensure) followed by a non-overlapping polling loop.
 * Never throws on missing tmpfs or migration errors; retries next tick.
 */
export async function startAuthGuard(
  {
    userData,
    source = defaultSourcePath(userData),
    authDir = DEFAULT_AUTH_DIR,
    target = DEFAULT_TARGET,
    intervalMs = DEFAULT_POLL_INTERVAL_MS,
    agentUid = typeof process.getuid === "function" ? process.getuid() : 0,
  } = {},
  {
    fs = fsp,
    statFsType,
    now = () => new Date().toISOString(),
    nowMs = () => Date.now(),
    log = defaultLog,
    setIntervalFn = setInterval,
    clearIntervalFn = clearInterval,
  } = {},
) {
  const startedAtMs = nowMs();
  const tmpfsDeps = statFsType ? { fs, statFsType } : { fs };

  try {
    const ensured = await ensureAuthDir({ source, authDir, target }, tmpfsDeps);
    log(
      `${now()} auth-guard action=ensure fsType=${ensured.fsType} dirMode=${ensured.authDirMode}`,
    );
  } catch (err) {
    if (/tmpfs/i.test(String(err?.message || ""))) {
      log(`${now()} auth-guard action=tmpfs-missing tmpfs missing`);
    } else {
      log(`${now()} auth-guard action=error code=${err?.code || "ENSURE_ERR"}`);
    }
  }

  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await guardTick(
        { source, authDir, target, startedAtMs, agentUid },
        { fs, statFsType, now, log },
      );
    } finally {
      running = false;
    }
  };

  const timer = setIntervalFn(tick, intervalMs);
  if (timer && typeof timer.unref === "function") timer.unref();

  return {
    startedAtMs,
    source,
    authDir,
    target,
    tick,
    stop() {
      clearIntervalFn(timer);
    },
  };
}
