// @ts-check
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { readFile, lstat, realpath } from "node:fs/promises";
import { createHash } from "node:crypto";
import { createScope, scanText } from "./privacy.js";
import { canonical, REQ_ID, validArgv } from "./proof-record.js";

const exec = promisify(execFile);
export const CONTEXT_PATH = "/run/sdlc/proof-context.json";
const hex = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
/** Strict host-provisioned enrollment. Production issuer reads trusted base, never PR files.
 * Snapshot digest covers requirement IDs AND verbatim source text; demo cannot enter CI trust.
 * @param {any} value @param {{production?:boolean}} [options] */
export function validateContext(value, { production = false } = {}) {
  const keys = [
    "v",
    "repo",
    "image",
    "base",
    "ticket",
    "requirements",
    "snapshotDigest",
    "source",
    "demoOnly",
  ];
  const hasContract = Boolean(value && Object.hasOwn(value, "contract"));
  const expectedKeys = hasContract ? [...keys, "contract"] : keys;
  if (
    !value ||
    Object.keys(value).sort().join(",") !== expectedKeys.sort().join(",") ||
    value.v !== 1 ||
    !/^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_.-]+$/.test(value.repo) ||
    !/^sha256:[a-f0-9]{64}$/.test(value.image) ||
    !hex.test(value.base) ||
    typeof value.ticket !== "string" ||
    !/^[A-Z][A-Z0-9]*-\d+$/.test(value.ticket) ||
    typeof value.demoOnly !== "boolean" ||
    (production && value.demoOnly) ||
    typeof value.source !== "string" ||
    !value.source ||
    value.source.length > 4096 ||
    !value.requirements ||
    Array.isArray(value.requirements)
  )
    throw new Error("proof enrollment invalid");
  if (hasContract) {
    const c = value.contract;
    if (
      !c ||
      typeof c !== "object" ||
      Array.isArray(c) ||
      Object.keys(c).sort().join(",") !== "approvedAt,hash,ticket" ||
      typeof c.ticket !== "string" ||
      !/^[A-Z][A-Z0-9]*-\d+$/.test(c.ticket) ||
      c.ticket !== value.ticket ||
      typeof c.hash !== "string" ||
      !/^[a-f0-9]{64}$/.test(c.hash) ||
      typeof c.approvedAt !== "string" ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(c.approvedAt) ||
      new Date(c.approvedAt).toISOString() !== c.approvedAt
    )
      throw new Error("proof contract invalid");
  }
  const entries = Object.entries(value.requirements);
  if (
    !entries.length ||
    entries.length > 128 ||
    entries.some(
      ([id, text]) =>
        !REQ_ID.test(id) ||
        typeof text !== "string" ||
        !text.trim() ||
        Buffer.byteLength(text) > 8192,
    )
  )
    throw new Error("proof requirements invalid");
  const digest = `sha256:${createHash("sha256").update(canonical(value.requirements)).digest("hex")}`;
  if (value.snapshotDigest !== digest)
    throw new Error("proof snapshot digest invalid");
  return value;
}
/** Read only fixed tmpfs context, no environment path or PR override.
 * @param {{cwd:string,env:NodeJS.ProcessEnv}} context */
export async function loadContext(context) {
  const info = await lstat(CONTEXT_PATH);
  if (
    !info.isFile() ||
    info.isSymbolicLink() ||
    (info.mode & 0o777) !== 0o400 ||
    info.size > 65536 ||
    (await realpath(CONTEXT_PATH)) !== CONTEXT_PATH
  )
    throw new Error("proof context unsafe");
  let value;
  try {
    value = validateContext(JSON.parse(await readFile(CONTEXT_PATH, "utf8")));
  } catch {
    throw new Error("proof enrollment unavailable or invalid");
  }
  const head = (
    await exec("git", ["rev-parse", "HEAD"], {
      cwd: context.cwd,
      env: context.env,
    })
  ).stdout.trim();
  const root = (
    await exec("git", ["rev-parse", "--show-toplevel"], {
      cwd: context.cwd,
      env: context.env,
    })
  ).stdout.trim();
  if (
    !hex.test(head) ||
    (await realpath(context.cwd)) !== (await realpath(root))
  )
    throw new Error("proof command requires repository root");
  return { ...value, head };
}
/** Privacy errors intentionally contain no input or detector details.
 * @param {{cwd:string,env:NodeJS.ProcessEnv}} context */
export async function privacyScanner(context) {
  const scope = await createScope(context, false);
  return async (/** @type {string} */ text) => {
    if ((await scanText(text, "proof", scope)).length)
      throw new Error("proof privacy refused");
  };
}
/** Shell-free bounded runner. 64KiB published output; separate 1MiB scanning budget.
 * Scan entire observed stream before returning anything. Scan-budget exhaustion refuses persistence.
 * Kill process group on deadline/overflow so child processes cannot retain capture pipes.
 * @param {string[]} argv
 * @param {{cwd:string,env?:NodeJS.ProcessEnv,maxOutputBytes:number,timeoutMs:number,privacy?:(text:string)=>Promise<void>}} options */
export async function runCommand(argv, options) {
  if (!validArgv(argv)) throw new Error("proof command invalid");
  return new Promise((resolve, reject) => {
    const child = spawn(argv[0], argv.slice(1), {
      cwd: options.cwd,
      env: options.env,
      shell: false,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });
    /** @type {Buffer[]} */
    const stdout = [];
    /** @type {Buffer[]} */
    const stderr = [];
    let size = 0;
    let overflow = false;
    let timeout = false;
    let spawnError = false;
    const kill = () => {
      try {
        if (process.platform !== "win32" && child.pid)
          process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {}
    };
    const timer = setTimeout(() => {
      timeout = true;
      kill();
    }, options.timeoutMs);
    timer.unref();
    const collect =
      (/** @type {Buffer[]} */ target) => (/** @type {Buffer} */ chunk) => {
        size += chunk.length;
        if (size > 1024 * 1024) {
          overflow = true;
          kill();
          return;
        }
        if (!overflow) target.push(Buffer.from(chunk));
      };
    child.stdout.on("data", collect(stdout));
    child.stderr.on("data", collect(stderr));
    child.on("error", () => {
      spawnError = true;
    });
    child.on("close", async (exitCode, signal) => {
      clearTimeout(timer);
      try {
        if (overflow) throw new Error("proof privacy scan budget exceeded");
        const out = Buffer.concat(stdout);
        const err = Buffer.concat(stderr);
        // Reject invalid UTF-8 rather than silently normalizing bytes in replay.
        const utf8Valid = [out, err].every((bytes) =>
          Buffer.from(bytes.toString("utf8")).equals(bytes),
        );
        if (!utf8Valid) throw new Error("proof output encoding invalid");
        await options.privacy?.(out.toString("utf8"));
        await options.privacy?.(err.toString("utf8"));
        resolve({
          exitCode,
          signal,
          stdout: out.toString("utf8"),
          stderr: err.toString("utf8"),
          truncated: timeout || spawnError || size > options.maxOutputBytes,
          error: spawnError || timeout,
        });
      } catch {
        reject(new Error("proof execution or privacy scan refused"));
      }
    });
  });
}
