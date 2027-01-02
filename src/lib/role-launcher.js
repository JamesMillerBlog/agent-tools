// @ts-check
import { mkdirSync, openSync, readFileSync, unlinkSync, writeSync, closeSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { repository } from "../commands/recipe.js";
import {
  CORE_ROLES,
  resolveRoleConfig,
} from "./sdlc-config.js";

export const MAX_CONCURRENT_SLOTS = 4;

export const WORKSPACE_AGENT_BIN = fileURLToPath(
  new URL("../../bin/workspace-agent.mjs", import.meta.url),
);

export const STRIPPED_ENV_VARS = Object.freeze([
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "SDLC_GH_TOKEN",
  "OPENCODE_API_KEY",
  "ANTHROPIC_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "ANTIGRAVITY_TOKEN",
  "SDLC_EGRESS_ALLOW_HOSTS",
  "ORCA_PAIRING_CODE",
]);

const TICKET_RE = /^[A-Z]+-\d+$/;
const FORBIDDEN_OVERRIDE_FLAGS = new Set(["--model", "--harness", "--effort"]);

export class RoleLaunchError extends Error {
  /**
   * @param {string} message
   * @param {number} [exitCode=2]
   */
  constructor(message, exitCode = 2) {
    super(message);
    this.name = "RoleLaunchError";
    this.exitCode = exitCode;
  }
}

/**
 * Strip host credentials and sensitive variables before launching a role container.
 * @param {Record<string, string | undefined>} [baseEnv={}]
 * @returns {Record<string, string | undefined>}
 */
export function sanitizeLauncherEnv(baseEnv = {}) {
  /** @type {Record<string, string | undefined>} */
  const out = {};
  const blocked = new Set(STRIPPED_ENV_VARS);
  for (const [key, value] of Object.entries(baseEnv)) {
    if (!blocked.has(key) && value !== undefined) {
      out[key] = value;
    }
  }
  return out;
}

/**
 * Default path for the host-side slot admission lock file.
 * Serializes slot counting through container creation across concurrent launches.
 * @param {Record<string, string | undefined>} [env={}]
 * @returns {string}
 */
export function slotAdmissionLockPath(env = {}) {
  const base = env.XDG_RUNTIME_DIR || env.TMPDIR || tmpdir();
  return join(base, "sdlc", "role-launch-slots.lock");
}

/**
 * Check whether a PID recorded in a lock file is still alive.
 * @param {number} pid
 * @returns {boolean}
 */
function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return /** @type {NodeJS.ErrnoException} */ (err)?.code === "EPERM";
  }
}

/**
 * Acquire an exclusive host-side lock around slot counting and container creation.
 * Callers receive a `release()` function that may be invoked early (once the container
 * is created so `docker ps` now counts it); the lock is always released in `finally`.
 * @template T
 * @param {(release: () => void) => Promise<T>} fn
 * @param {{ lockPath?: string, timeoutMs?: number, retryMs?: number }} [opts={}]
 * @returns {Promise<T>}
 */
export async function withSlotAdmissionLock(
  fn,
  { lockPath = slotAdmissionLockPath(), timeoutMs = 30_000, retryMs = 25 } = {},
) {
  mkdirSync(dirname(lockPath), { recursive: true, mode: 0o700 });
  const deadline = Date.now() + timeoutMs;
  let held = false;

  while (!held) {
    try {
      const fd = openSync(lockPath, "wx", 0o600);
      try {
        writeSync(fd, `${process.pid}\n`);
      } finally {
        closeSync(fd);
      }
      held = true;
    } catch (err) {
      if (/** @type {NodeJS.ErrnoException} */ (err)?.code !== "EEXIST") {
        throw err;
      }
      // Recover stale lock left by a crashed launcher process.
      try {
        const raw = readFileSync(lockPath, "utf8").trim();
        const pid = Number(raw);
        if (raw && (!Number.isInteger(pid) || !isPidAlive(pid))) {
          unlinkSync(lockPath);
          continue;
        }
      } catch {
        // Another process may have just released or rotated the lock.
      }
      if (Date.now() >= deadline) {
        throw new RoleLaunchError(
          `Timed out waiting for slot admission lock at ${lockPath}`,
          75,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, retryMs));
    }
  }

  const release = () => {
    if (!held) return;
    held = false;
    try {
      unlinkSync(lockPath);
    } catch (err) {
      if (/** @type {NodeJS.ErrnoException} */ (err)?.code !== "ENOENT") {
        throw err;
      }
    }
  };

  try {
    return await fn(release);
  } finally {
    release();
  }
}

/**
 * Parse CLI arguments for bin/role-launch.mjs.
 * Refuses caller --model, --harness, --effort overrides and --max-slots > 4 with exit 2.
 * @param {string[]} argv
 */
export function parseRoleLaunchArgs(argv) {
  /** @type {string | undefined} */
  let role;
  /** @type {string | undefined} */
  let ticket;
  /** @type {string | undefined} */
  let repo;
  /** @type {string | undefined} */
  let specFile;
  let specStdin = false;
  /** @type {string | undefined} */
  let outDir;
  let printArgv = false;
  let maxSlots = MAX_CONCURRENT_SLOTS;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const eq = arg.indexOf("=");
    const flag = eq === -1 ? arg : arg.slice(0, eq);

    if (FORBIDDEN_OVERRIDE_FLAGS.has(flag)) {
      throw new RoleLaunchError(
        `Caller override flag ${flag} is refused; configure roles in ~/.config/sdlc/config.json`,
        2,
      );
    }

    const readValue = () => {
      if (eq !== -1) return arg.slice(eq + 1);
      if (i + 1 >= argv.length) {
        throw new RoleLaunchError(`Missing value for ${flag}`, 2);
      }
      return argv[++i];
    };

    switch (flag) {
      case "--role":
        role = readValue();
        break;
      case "--ticket":
        ticket = readValue();
        break;
      case "--repo":
        repo = readValue();
        break;
      case "--spec-file":
        specFile = readValue();
        break;
      case "--spec-stdin":
        if (eq !== -1) {
          throw new RoleLaunchError("--spec-stdin does not accept a value", 2);
        }
        specStdin = true;
        break;
      case "--out-dir":
        outDir = readValue();
        break;
      case "--print-argv":
        if (eq !== -1) {
          throw new RoleLaunchError("--print-argv does not accept a value", 2);
        }
        printArgv = true;
        break;
      case "--max-slots": {
        const rawSlots = readValue();
        if (!/^\d+$/.test(rawSlots)) {
          throw new RoleLaunchError(
            `Invalid --max-slots "${rawSlots}" (expected integer 1..${MAX_CONCURRENT_SLOTS})`,
            2,
          );
        }
        const parsedSlots = Number(rawSlots);
        if (parsedSlots < 1 || parsedSlots > MAX_CONCURRENT_SLOTS) {
          throw new RoleLaunchError(
            `Invalid --max-slots ${parsedSlots} (hard cap is ${MAX_CONCURRENT_SLOTS})`,
            2,
          );
        }
        maxSlots = parsedSlots;
        break;
      }
      default:
        throw new RoleLaunchError(`Unknown or unsupported flag: ${flag}`, 2);
    }
  }

  if (!role || !CORE_ROLES.includes(role)) {
    throw new RoleLaunchError(
      `Invalid or missing --role "${role ?? ""}" (expected one of: ${CORE_ROLES.join(", ")})`,
      2,
    );
  }
  if (!ticket || !TICKET_RE.test(ticket)) {
    throw new RoleLaunchError(
      `Invalid or missing --ticket "${ticket ?? ""}" (expected e.g. JAM-468)`,
      2,
    );
  }
  /** @type {string} */
  let normalizedRepo;
  try {
    normalizedRepo = repository(repo);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new RoleLaunchError(`Invalid --repo: ${detail}`, 2);
  }
  if (specFile !== undefined && specStdin) {
    throw new RoleLaunchError("Cannot combine --spec-file and --spec-stdin", 2);
  }
  if (specFile !== undefined && specFile.trim() === "") {
    throw new RoleLaunchError("Invalid or empty --spec-file value", 2);
  }
  if (outDir !== undefined && (outDir.trim() === "" || outDir.includes("\0"))) {
    throw new RoleLaunchError("Invalid or empty --out-dir value", 2);
  }

  return {
    role,
    ticket,
    repo: normalizedRepo,
    specFile,
    specStdin,
    outDir,
    printArgv,
    maxSlots,
  };
}

/**
 * Resolve role config and build a shell-free argv array for bin/workspace-agent.mjs.
 * @param {{
 *   role: string,
 *   ticket: string,
 *   repo: string,
 *   specFile?: string,
 *   specStdin?: boolean,
 *   outDir?: string,
 *   config: any,
 * }} opts
 */
export function buildRoleLaunchArgv({
  role,
  ticket,
  repo,
  specFile,
  specStdin,
  outDir,
  config,
}) {
  const resolved = resolveRoleConfig(config, role);
  const wsArgs = [
    "--ticket",
    ticket,
    "--repo",
    repo,
    "--harness",
    resolved.harness,
    "--model",
    resolved.model,
    "--effort",
    resolved.effort,
    "--role",
    role,
  ];
  if (specFile !== undefined) {
    wsArgs.push("--spec-file", specFile);
  } else if (specStdin) {
    wsArgs.push("--spec-stdin");
  }
  if (outDir !== undefined) {
    wsArgs.push("--out-dir", outDir);
  }
  const argv = [process.execPath, WORKSPACE_AGENT_BIN, ...wsArgs];
  return { resolved, wsArgs, argv };
}
