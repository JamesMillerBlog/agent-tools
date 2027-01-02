// @ts-check
import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  constants as fsConstants,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, join, resolve, sep } from "node:path";
import { repository } from "../commands/recipe.js";
import {
  ALLOWED_EFFORTS,
  CORE_ROLES,
  ROLE_HARNESS_COMPAT,
  SdlcConfigError,
  assertAllowedEffort,
  assertNoHighEffortModelVariant,
} from "./sdlc-config.js";

export { ALLOWED_EFFORTS, assertAllowedEffort, assertNoHighEffortModelVariant };

const TICKET_RE = /^[A-Z]+-\d+$/;
const CONTAINER_ID_RE = /^[a-f0-9]{64}$/;
const PROJECT_ROOT_RE = /^\/work\/[\w.-]+$/;
const SPEC_PATH_RE = /^\/run\/sdlc\/[A-Za-z0-9._-]+$/;

export const MAX_SPEC_BYTES = 262144;
export const SPEC_CONTAINER_PATH = "/run/sdlc/task-spec.md";

export const ANTIGRAVITY_MODEL_VARIANTS = Object.freeze({
  "gemini-neon": "Gemini Neon (Medium)",
  "gemini-helium": "Gemini Helium (Medium)",
});

export const ANTIGRAVITY_READONLY_PERMISSIONS = Object.freeze({
  allow: Object.freeze([
    "read_file(/work)",
    "command(whoami)",
    "command(pwd)",
    "command(ls)",
    "command(git status)",
    "command(git rev-parse)",
  ]),
  deny: Object.freeze([
    "read_file(/run/sdlc)",
    "write_file(*)",
    "command(regex:.*/run/+.*sdlc.*)",
    "command(rm)",
    "command(sudo)",
    "command(git push)",
    "command(git commit)",
    "command(git reset)",
    "command(git checkout)",
    "command(git clean)",
  ]),
});

export const ANTIGRAVITY_HEADLESS_SETTINGS = JSON.stringify({
  permissions: {
    allow: [...ANTIGRAVITY_READONLY_PERMISSIONS.allow],
    deny: [...ANTIGRAVITY_READONLY_PERMISSIONS.deny],
  },
});

export const EXPORT_OUT_NODE_SCRIPT = `
// SDLC_OUT_EXPORT
const fs = require("node:fs");
const path = require("node:path");
const root = process.argv[1];
const outRoot = path.join(root, "OUT");
const entries = [];
function walk(dir, relPrefix) {
  const names = fs.readdirSync(dir).sort();
  for (const name of names) {
    const rel = relPrefix ? relPrefix + "/" + name : name;
    const full = path.join(dir, name);
    const st = fs.lstatSync(full);
    if (name === ".git") {
      entries.push({ path: rel, type: "git", contentBase64: "" });
      continue;
    }
    if (st.isSymbolicLink()) {
      entries.push({ path: rel, type: "symlink", contentBase64: "" });
      continue;
    }
    if (st.isDirectory()) {
      walk(full, rel);
      continue;
    }
    if (st.isFile()) {
      entries.push({
        path: rel,
        type: "file",
        contentBase64: fs.readFileSync(full).toString("base64"),
      });
      continue;
    }
    entries.push({ path: rel, type: "other", contentBase64: "" });
  }
}
let rootStat = null;
try {
  rootStat = fs.lstatSync(outRoot);
} catch (err) {
  if (!err || err.code !== "ENOENT") throw err;
}
if (rootStat) {
  if (rootStat.isSymbolicLink()) {
    entries.push({ path: "OUT", type: "symlink", contentBase64: "" });
  } else if (!rootStat.isDirectory()) {
    entries.push({ path: "OUT", type: "other", contentBase64: "" });
  } else {
    walk(outRoot, "");
  }
}
process.stdout.write(JSON.stringify({ entries }) + "\\n");
`;

/**
 * Build role-scoped headless agy 1.6.4 --settings JSON.
 * - planner / reviewer: read_file(/work), write_file ONLY under /work/<repoName>/OUT
 * - builder: read_file(/work), write_file(/work/<repoName>);
 *   denies test runners (run by host verifier), git mutations, gh, curl, wget, .git, and /run/sdlc
 * @param {{ role: string, repo: string }} opts
 * @returns {string}
 */
export function antigravitySettingsForRole({ role, repo }) {
  if (typeof role !== "string" || !CORE_ROLES.includes(role)) {
    throw new WorkspaceAgentError(
      `Invalid --role "${String(role)}" (expected one of: ${CORE_ROLES.join(", ")})`,
      2,
    );
  }
  /** @type {string} */
  let normalizedRepo;
  try {
    normalizedRepo = repository(repo);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new WorkspaceAgentError(`Invalid --repo: ${detail}`, 2);
  }
  const repoName = normalizedRepo.split("/")[1];
  const workRepo = `/work/${repoName}`;

  if (role === "planner" || role === "reviewer") {
    return JSON.stringify({
      permissions: {
        allow: [
          "read_file(/work)",
          `write_file(${workRepo}/OUT)`,
          "command(whoami)",
          "command(pwd)",
          "command(ls)",
          "command(git status)",
          "command(git rev-parse)",
        ],
        deny: [
          "read_file(/run/sdlc)",
          "write_file(/run/sdlc)",
          `write_file(${workRepo}/.git)`,
          `write_file(${workRepo}/src)`,
          `write_file(${workRepo}/bin)`,
          `write_file(${workRepo}/test)`,
          `write_file(${workRepo}/rules)`,
          `write_file(${workRepo}/.github)`,
          `write_file(${workRepo}/.sdlc)`,
          "command(regex:.*/run/+.*sdlc.*)",
          "command(rm)",
          "command(sudo)",
          "command(git push)",
          "command(git commit)",
          "command(git reset)",
          "command(git checkout)",
          "command(git clean)",
        ],
      },
    });
  }

  return JSON.stringify({
    permissions: {
      allow: [
        "read_file(/work)",
        `write_file(${workRepo})`,
        "command(whoami)",
        "command(pwd)",
        "command(ls)",
        "command(git status)",
        "command(git rev-parse)",
        "command(npm test)",
        "command(npx vitest)",
      ],
      deny: [
        "read_file(/run/sdlc)",
        "write_file(/run/sdlc)",
        `write_file(${workRepo}/.git)`,
        "command(regex:.*/run/+.*sdlc.*)",
        "command(rm)",
        "command(sudo)",
        "command(gh)",
        "command(curl)",
        "command(wget)",
        "command(git add)",
        "command(git commit)",
        "command(git push)",
        "command(git reset)",
        "command(git checkout)",
        "command(git clean)",
        "command(git stash)",
      ],
    },
  });
}

/**
 * Validate and extract plain regular files from a container OUT/ JSON archive.
 * Rejects symlinks, special files, path traversal, absolute paths, .git entries,
 * and missing OUT/DONE. Returns written paths and sorted OUT/test/* SHA-256 digests.
 * @param {Array<{ path: string, type?: string, contentBase64?: string }>} entries
 * @param {string} outDir
 * @returns {{ files: string[], testShas: Array<{ path: string, sha256: string }> }}
 */
export function extractOutEntries(entries, outDir) {
  if (!Array.isArray(entries)) {
    throw new WorkspaceAgentError("Invalid OUT/ payload: entries must be an array", 1);
  }
  if (typeof outDir !== "string" || outDir.trim() === "" || outDir.includes("\0")) {
    throw new WorkspaceAgentError("Invalid --out-dir value", 2);
  }

  /** @type {Array<{ relPath: string, data: Buffer }>} */
  const validated = [];
  let hasDone = false;

  for (const entry of entries) {
    if (!entry || typeof entry !== "object") {
      throw new WorkspaceAgentError("Invalid OUT/ entry: expected object", 1);
    }
    if (entry.type !== "file") {
      throw new WorkspaceAgentError(
        `Rejected non-regular OUT/ entry "${String(entry.path)}" (type: ${String(entry.type)})`,
        1,
      );
    }
    const relPath = entry.path;
    if (typeof relPath !== "string" || relPath.length === 0 || relPath.includes("\0")) {
      throw new WorkspaceAgentError("Invalid OUT/ entry path", 1);
    }
    if (isAbsolute(relPath) || relPath.startsWith("/") || relPath.includes("\\")) {
      throw new WorkspaceAgentError(
        `Rejected absolute or invalid OUT/ entry path: "${relPath}"`,
        1,
      );
    }
    const parts = relPath.split("/");
    for (const part of parts) {
      if (part === "" || part === "." || part === ".." || part === ".git") {
        throw new WorkspaceAgentError(
          `Rejected unsafe OUT/ entry path: "${relPath}"`,
          1,
        );
      }
    }
    if (typeof entry.contentBase64 !== "string") {
      throw new WorkspaceAgentError(
        `Invalid OUT/ entry content for "${relPath}"`,
        1,
      );
    }
    const data = Buffer.from(entry.contentBase64, "base64");
    if (relPath === "DONE") hasDone = true;
    validated.push({ relPath, data });
  }

  if (!hasDone) {
    throw new WorkspaceAgentError("Missing required OUT/DONE marker", 1);
  }

  const resolvedOut = resolve(outDir);
  try {
    const outStat = lstatSync(resolvedOut);
    if (outStat.isSymbolicLink() || !outStat.isDirectory()) {
      throw new WorkspaceAgentError(
        `Rejected non-directory or symlink --out-dir: "${outDir}"`,
        1,
      );
    }
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err)?.code !== "ENOENT") {
      throw err;
    }
    mkdirSync(resolvedOut, { recursive: true });
  }
  /** @type {string[]} */
  const files = [];
  /** @type {Array<{ path: string, sha256: string }>} */
  const testShas = [];

  // Write DONE only after every other file succeeds.
  const ordered = [
    ...validated.filter((entry) => entry.relPath !== "DONE"),
    ...validated.filter((entry) => entry.relPath === "DONE"),
  ];

  for (const { relPath, data } of ordered) {
    const dest = resolve(join(resolvedOut, relPath));
    if (dest !== resolvedOut && !dest.startsWith(`${resolvedOut}${sep}`)) {
      throw new WorkspaceAgentError(
        `Rejected OUT/ entry escaping target directory: "${relPath}"`,
        1,
      );
    }
    const parts = relPath.split("/");
    let current = resolvedOut;
    for (let i = 0; i < parts.length - 1; i += 1) {
      current = join(current, parts[i]);
      try {
        const st = lstatSync(current);
        if (st.isSymbolicLink()) {
          throw new WorkspaceAgentError(
            `Rejected symlink directory under --out-dir for "${relPath}"`,
            1,
          );
        }
        if (!st.isDirectory()) {
          throw new WorkspaceAgentError(
            `Rejected non-directory component under --out-dir for "${relPath}"`,
            1,
          );
        }
      } catch (err) {
        if (/** @type {NodeJS.ErrnoException} */ (err)?.code !== "ENOENT") {
          throw err;
        }
        mkdirSync(current);
      }
    }
    try {
      const destStat = lstatSync(dest);
      if (destStat.isSymbolicLink()) {
        throw new WorkspaceAgentError(
          `Rejected symlink destination under --out-dir for "${relPath}"`,
          1,
        );
      }
      if (!destStat.isFile()) {
        throw new WorkspaceAgentError(
          `Rejected non-regular destination under --out-dir for "${relPath}"`,
          1,
        );
      }
    } catch (err) {
      if (/** @type {NodeJS.ErrnoException} */ (err)?.code !== "ENOENT") {
        throw err;
      }
    }
    const flags =
      fsConstants.O_WRONLY |
      fsConstants.O_CREAT |
      fsConstants.O_TRUNC |
      (fsConstants.O_NOFOLLOW ?? 0);
    /** @type {number | undefined} */
    let fd;
    try {
      fd = openSync(dest, flags, 0o644);
      writeFileSync(fd, data);
    } catch (err) {
      if (/** @type {NodeJS.ErrnoException} */ (err)?.code === "ELOOP") {
        throw new WorkspaceAgentError(
          `Rejected symlink destination under --out-dir for "${relPath}"`,
          1,
        );
      }
      throw err;
    } finally {
      if (fd !== undefined) {
        closeSync(fd);
      }
    }
    files.push(relPath);
    if (relPath.startsWith("test/")) {
      testShas.push({
        path: relPath,
        sha256: createHash("sha256").update(data).digest("hex"),
      });
    }
  }

  testShas.sort((a, b) => a.path.localeCompare(b.path));
  return { files, testShas };
}

export const HARNESS_DEFAULTS = Object.freeze({
  pi: Object.freeze({
    bin: "pi",
    defaultModel: ROLE_HARNESS_COMPAT.pi.defaultModel,
    defaultEffort: ROLE_HARNESS_COMPAT.pi.defaultEffort,
    models: new Set(ROLE_HARNESS_COMPAT.pi.models),
  }),
  antigravity: Object.freeze({
    bin: "agy",
    defaultModel: ROLE_HARNESS_COMPAT.antigravity.defaultModel,
    defaultEffort: ROLE_HARNESS_COMPAT.antigravity.defaultEffort,
    models: new Set(ROLE_HARNESS_COMPAT.antigravity.models),
  }),
});

export class WorkspaceAgentError extends Error {
  /**
   * @param {string} message
   * @param {number} [exitCode=2]
   */
  constructor(message, exitCode = 2) {
    super(message);
    this.name = "WorkspaceAgentError";
    this.exitCode = exitCode;
  }
}

/**
 * @param {string | undefined} harness
 */
function resolveHarnessSpec(harness) {
  if (harness === "claude") {
    throw new WorkspaceAgentError(
      'Harness "claude" is unsupported until JAM-432 provisions Claude CLI and sdlc-claude-credential',
      2,
    );
  }
  if (!harness || !Object.hasOwn(HARNESS_DEFAULTS, harness)) {
    throw new WorkspaceAgentError(
      `Unsupported --harness "${harness ?? ""}" (expected pi or antigravity)`,
      2,
    );
  }
  return HARNESS_DEFAULTS[/** @type {keyof typeof HARNESS_DEFAULTS} */ (harness)];
}

/**
 * @param {string} ticket
 */
export function workspaceInstanceId(ticket) {
  const suffix = randomBytes(4).toString("hex");
  return `ws-${ticket.toLowerCase()}-${suffix}`;
}

/**
 * @param {string[]} argv
 */
export function parseWorkspaceAgentArgs(argv) {
  /** @type {string | undefined} */
  let ticket;
  /** @type {string | undefined} */
  let repo;
  /** @type {string | undefined} */
  let harness;
  /** @type {string | undefined} */
  let model;
  /** @type {string | undefined} */
  let effort;
  /** @type {string | undefined} */
  let specFile;
  let specStdin = false;
  /** @type {string | undefined} */
  let role;
  /** @type {string | undefined} */
  let outDir;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const eq = arg.indexOf("=");
    const flag = eq === -1 ? arg : arg.slice(0, eq);

    const readValue = () => {
      if (eq !== -1) return arg.slice(eq + 1);
      if (i + 1 >= argv.length) {
        throw new WorkspaceAgentError(`Missing value for ${flag}`, 2);
      }
      return argv[++i];
    };

    switch (flag) {
      case "--ticket":
        ticket = readValue();
        break;
      case "--repo":
        repo = readValue();
        break;
      case "--harness":
        harness = readValue();
        break;
      case "--model":
        model = readValue();
        break;
      case "--effort":
        effort = readValue();
        break;
      case "--role":
        role = readValue();
        break;
      case "--out-dir":
        outDir = readValue();
        break;
      case "--spec-file":
        specFile = readValue();
        break;
      case "--spec-stdin":
        if (eq !== -1) {
          throw new WorkspaceAgentError("--spec-stdin does not accept a value", 2);
        }
        specStdin = true;
        break;
      default:
        throw new WorkspaceAgentError(`Unknown or unsupported flag: ${flag}`, 2);
    }
  }

  if (specFile !== undefined && specStdin) {
    throw new WorkspaceAgentError("Cannot combine --spec-file and --spec-stdin", 2);
  }
  if (specFile !== undefined && specFile.trim() === "") {
    throw new WorkspaceAgentError("Invalid or empty --spec-file value", 2);
  }
  if (role !== undefined && !CORE_ROLES.includes(role)) {
    throw new WorkspaceAgentError(
      `Invalid --role "${role}" (expected one of: ${CORE_ROLES.join(", ")})`,
      2,
    );
  }
  if (outDir !== undefined && (outDir.trim() === "" || outDir.includes("\0"))) {
    throw new WorkspaceAgentError("Invalid or empty --out-dir value", 2);
  }

  if (!ticket || !TICKET_RE.test(ticket)) {
    throw new WorkspaceAgentError(
      `Invalid or missing --ticket "${ticket ?? ""}" (expected e.g. JAM-431)`,
      2,
    );
  }

  /** @type {string} */
  let normalizedRepo;
  try {
    normalizedRepo = repository(repo);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new WorkspaceAgentError(`Invalid --repo: ${detail}`, 2);
  }

  const spec = resolveHarnessSpec(harness);
  const resolvedModel = model ?? spec.defaultModel;
  try {
    assertNoHighEffortModelVariant(resolvedModel, "--model");
    if (effort !== undefined) {
      assertAllowedEffort(effort, "--effort");
    }
  } catch (err) {
    throw new WorkspaceAgentError(
      err instanceof SdlcConfigError ? err.message : String(err),
      2,
    );
  }
  if (!spec.models.has(resolvedModel)) {
    throw new WorkspaceAgentError(
      `Invalid --model "${resolvedModel}" for harness "${harness}"`,
      2,
    );
  }

  return {
    ticket,
    repo: normalizedRepo,
    harness: /** @type {keyof typeof HARNESS_DEFAULTS} */ (harness),
    model: resolvedModel,
    ...(effort !== undefined ? { effort } : {}),
    ...(role !== undefined ? { role } : {}),
    ...(outDir !== undefined ? { outDir } : {}),
    specFile,
    specStdin,
  };
}

/**
 * @param {string | Buffer | Uint8Array} raw
 * @returns {Buffer}
 */
export function validateTaskSpec(raw) {
  /** @type {Buffer} */
  let bytes;
  if (typeof raw === "string") {
    bytes = Buffer.from(raw, "utf8");
  } else if (Buffer.isBuffer(raw)) {
    bytes = raw;
  } else if (raw instanceof Uint8Array) {
    bytes = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
  } else {
    throw new WorkspaceAgentError("Task spec must be a string or Buffer", 2);
  }

  if (bytes.length === 0 || bytes.toString("utf8").trim().length === 0) {
    throw new WorkspaceAgentError("Task spec must not be empty or whitespace-only", 2);
  }
  if (bytes.length > MAX_SPEC_BYTES) {
    throw new WorkspaceAgentError(
      `Task spec exceeds maximum size of ${MAX_SPEC_BYTES} bytes`,
      2,
    );
  }
  if (bytes.includes(0x00)) {
    throw new WorkspaceAgentError("Task spec must not contain NUL bytes", 2);
  }
  return bytes;
}

/**
 * Format a task spec as a single-line NDJSON user event for agy stream-json stdin.
 * @param {string | Buffer | Uint8Array} raw
 * @returns {Buffer}
 */
export function formatAntigravityStreamInput(raw) {
  const bytes = validateTaskSpec(raw);
  const line = JSON.stringify({
    event: "user",
    message: { content: bytes.toString("utf8") },
  });
  return Buffer.from(`${line}\n`, "utf8");
}

/**
 * @param {{ specFile?: string, specStdin?: boolean }} opts
 * @param {{
 *   stdin?: AsyncIterable<Buffer | Uint8Array | string>,
 *   openFn?: typeof open,
 * }} [deps={}]
 * @returns {Promise<Buffer | null>}
 */
export async function readTaskSpec(opts, deps = {}) {
  const { specFile, specStdin } = opts ?? {};
  if (specFile !== undefined && specStdin) {
    throw new WorkspaceAgentError("Cannot combine --spec-file and --spec-stdin", 2);
  }

  if (specFile !== undefined) {
    if (typeof specFile !== "string" || specFile.trim() === "") {
      throw new WorkspaceAgentError("Invalid or empty --spec-file value", 2);
    }
    const openHandle = deps.openFn ?? open;
    const openFlags =
      fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0);
    /** @type {import("node:fs/promises").FileHandle} */
    let fh;
    try {
      fh = await openHandle(specFile, openFlags);
    } catch (err) {
      const code = /** @type {NodeJS.ErrnoException} */ (err)?.code;
      if (code === "ELOOP" || code === "EISDIR") {
        throw new WorkspaceAgentError(
          `--spec-file must be a regular file (not a symlink, directory, or device): ${specFile}`,
          2,
        );
      }
      throw err;
    }
    try {
      const info = await fh.stat();
      if (!info.isFile()) {
        throw new WorkspaceAgentError(
          `--spec-file must be a regular file (not a symlink, directory, or device): ${specFile}`,
          2,
        );
      }
      if (info.size > MAX_SPEC_BYTES) {
        throw new WorkspaceAgentError(
          `Task spec exceeds maximum size of ${MAX_SPEC_BYTES} bytes`,
          2,
        );
      }
      /** @type {Buffer} */
      let raw;
      if (typeof fh.read === "function") {
        /** @type {Buffer[]} */
        const chunks = [];
        let total = 0;
        const maxRead = MAX_SPEC_BYTES + 1;
        while (total < maxRead) {
          const remaining = maxRead - total;
          const buf = Buffer.allocUnsafe(Math.min(65536, remaining));
          const { bytesRead } = await fh.read(buf, 0, buf.length, null);
          if (!bytesRead) break;
          total += bytesRead;
          if (total > MAX_SPEC_BYTES) {
            throw new WorkspaceAgentError(
              `Task spec exceeds maximum size of ${MAX_SPEC_BYTES} bytes`,
              2,
            );
          }
          chunks.push(bytesRead === buf.length ? buf : buf.subarray(0, bytesRead));
        }
        raw = Buffer.concat(chunks, total);
      } else {
        raw = await fh.readFile();
      }
      return validateTaskSpec(raw);
    } finally {
      await fh.close();
    }
  }

  if (specStdin) {
    const stream = deps.stdin ?? process.stdin;
    /** @type {Buffer[]} */
    const chunks = [];
    let total = 0;
    for await (const chunk of stream) {
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk);
      total += buf.length;
      if (total > MAX_SPEC_BYTES) {
        throw new WorkspaceAgentError(
          `Task spec exceeds maximum size of ${MAX_SPEC_BYTES} bytes`,
          2,
        );
      }
      chunks.push(buf);
    }
    return validateTaskSpec(Buffer.concat(chunks, total));
  }

  return null;
}

/**
 * @param {{ ticket: string, repo: string, harness: string, model: string }} opts
 * @param {Record<string, string | undefined>} [baseEnv={}]
 * @returns {Record<string, string>}
 */
export function buildWorkspaceEnv({ ticket, repo, harness, model }, baseEnv = {}) {
  /** @type {Record<string, string>} */
  const env = {
    PATH: baseEnv.PATH || "/usr/bin",
    SDLC_TICKET: ticket,
    SDLC_REPO: repo,
    ORCA_VM_INSTANCE_ID: workspaceInstanceId(ticket),
    SDLC_AGENT_HARNESS: harness,
    SDLC_AGENT_MODEL: model,
  };
  if (baseEnv.HOME) env.HOME = baseEnv.HOME;
  return env;
}

/**
 * @param {{ harness: string, model: string, specPath?: string, effort?: string, role?: string, repo?: string }} opts
 * @returns {string[]}
 */
export function harnessCommandFor({ harness, model, specPath, effort, role, repo }) {
  const spec = resolveHarnessSpec(harness);
  try {
    assertNoHighEffortModelVariant(model, "model");
  } catch (err) {
    throw new WorkspaceAgentError(
      err instanceof SdlcConfigError ? err.message : String(err),
      2,
    );
  }
  if (!spec.models.has(model)) {
    throw new WorkspaceAgentError(
      `Invalid model "${model}" for harness "${harness}"`,
      2,
    );
  }
  const resolvedCliModel =
    harness === "antigravity"
      ? Object.hasOwn(ANTIGRAVITY_MODEL_VARIANTS, model)
        ? ANTIGRAVITY_MODEL_VARIANTS[/** @type {keyof typeof ANTIGRAVITY_MODEL_VARIANTS} */ (model)]
        : undefined
      : model;
  if (!resolvedCliModel) {
    throw new WorkspaceAgentError(
      `Invalid model "${model}" for harness "${harness}"`,
      2,
    );
  }
  const cmd = [spec.bin, "--model", resolvedCliModel];
  if (effort !== undefined) {
    try {
      assertAllowedEffort(effort, "effort");
    } catch (err) {
      throw new WorkspaceAgentError(
        err instanceof SdlcConfigError ? err.message : String(err),
        2,
      );
    }
    if (harness === "antigravity" && effort !== "medium") {
      throw new WorkspaceAgentError(
        `Harness "antigravity" (agy) only supports effort "medium" (received "${effort}")`,
        2,
      );
    }
    if (harness === "pi") {
      cmd.push("--thinking", effort === "none" ? "off" : effort);
    }
  }
  if (specPath !== undefined) {
    if (typeof specPath !== "string" || !SPEC_PATH_RE.test(specPath)) {
      throw new WorkspaceAgentError(
        `Invalid specPath "${specPath}" (must match /run/sdlc/<name>)`,
        2,
      );
    }
    const basename = specPath.slice("/run/sdlc/".length);
    if (basename === "." || basename === "..") {
      throw new WorkspaceAgentError(
        `Invalid specPath "${specPath}" (must match /run/sdlc/<name>)`,
        2,
      );
    }
    if (harness === "pi") {
      cmd.push("-p", `@${specPath}`);
    } else if (harness === "antigravity") {
      cmd.push(
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
      );
    }
  }
  if (harness === "antigravity" && (role !== undefined || specPath !== undefined)) {
    const settings =
      role !== undefined
        ? antigravitySettingsForRole({ role, repo: repo ?? "" })
        : ANTIGRAVITY_HEADLESS_SETTINGS;
    cmd.push("--settings", settings);
  }
  return cmd;
}

/**
 * @param {string} stdout
 * @returns {{ containerId: string, projectRoot: string }}
 */
export function parseRecipeResult(stdout) {
  /** @type {any} */
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new WorkspaceAgentError("Invalid recipe result: output is not valid JSON", 1);
  }
  const containerId = parsed?.userData?.containerId;
  const projectRoot = parsed?.connection?.projectRoot;
  if (typeof containerId !== "string" || !CONTAINER_ID_RE.test(containerId)) {
    throw new WorkspaceAgentError(
      "Invalid recipe result: userData.containerId must be 64 lowercase hex characters",
      1,
    );
  }
  if (typeof projectRoot !== "string" || !PROJECT_ROOT_RE.test(projectRoot)) {
    throw new WorkspaceAgentError(
      "Invalid recipe result: connection.projectRoot must match /work/<name>",
      1,
    );
  }
  return { containerId, projectRoot };
}

/**
 * @param {{ ticket: string, repo: string, harness: string, model: string, effort?: string, role?: string, outDir?: string, spec?: Buffer | null }} opts
 * @param {{
 *   runRecipe: (args: string[], ctx: { env: Record<string, string> }) => Promise<{ exitCode: number, stdout: string }>,
 *   deliverSpec?: (ctx: { containerId: string, projectRoot: string, specPath: string, bytes: Buffer, env: Record<string, string> }) => Promise<void>,
 *   runHarness: (ctx: { containerId: string, projectRoot: string, argv: string[], env: Record<string, string>, stdinInput?: Buffer }) => Promise<any>,
 *   copyOut?: (ctx: { containerId: string, projectRoot: string, outDir: string, env: Record<string, string> }) => Promise<any>,
 *   onContainerCreated?: () => void,
 *   env?: Record<string, string | undefined>,
 * }} deps
 */
export async function launchWorkspaceAgent(
  opts,
  { runRecipe, deliverSpec, runHarness, copyOut, onContainerCreated, env = {} },
) {
  const specBytes = opts.spec != null ? validateTaskSpec(opts.spec) : null;
  const specPath = specBytes ? SPEC_CONTAINER_PATH : undefined;
  const stdinInput =
    specBytes && opts.harness === "antigravity"
      ? formatAntigravityStreamInput(specBytes)
      : undefined;
  const wsEnv = buildWorkspaceEnv(opts, env);
  const forwardedEffort = opts.effort ?? resolveHarnessSpec(opts.harness).defaultEffort;
  const argv = harnessCommandFor({
    harness: opts.harness,
    model: opts.model,
    specPath,
    effort: forwardedEffort,
    role: opts.role,
    repo: opts.repo,
  });
  if (opts.outDir !== undefined) {
    const resolvedOut = resolve(opts.outDir);
    try {
      const outStat = lstatSync(resolvedOut);
      if (outStat.isSymbolicLink() || !outStat.isDirectory()) {
        throw new WorkspaceAgentError(
          `Rejected non-directory or symlink --out-dir: "${opts.outDir}"`,
          2,
        );
      }
      if (readdirSync(resolvedOut).length > 0) {
        throw new WorkspaceAgentError(
          `Refusing non-empty --out-dir: "${opts.outDir}"`,
          2,
        );
      }
    } catch (err) {
      if (/** @type {NodeJS.ErrnoException} */ (err)?.code !== "ENOENT") {
        throw err;
      }
    }
  }

  let created = false;
  let destroyed = false;
  let hasPrimaryError = false;

  try {
    created = true;
    const res = await runRecipe(["create", "mac-docker"], { env: wsEnv });
    if (res?.exitCode !== 0) {
      throw new WorkspaceAgentError(
        `recipe create mac-docker failed (exit ${res?.exitCode ?? "unknown"})`,
        1,
      );
    }
    const { containerId, projectRoot } = parseRecipeResult(res.stdout);
    onContainerCreated?.();
    if (specBytes) {
      if (typeof deliverSpec !== "function") {
        throw new WorkspaceAgentError(
          "Spec delivery handler is required when a task spec is provided",
          1,
        );
      }
      await deliverSpec({
        containerId,
        projectRoot,
        specPath: SPEC_CONTAINER_PATH,
        bytes: specBytes,
        env: wsEnv,
      });
    }
    const harnessResult = await runHarness({
      containerId,
      projectRoot,
      argv,
      env: wsEnv,
      stdinInput,
    });
    const harnessFailed =
      harnessResult !== null &&
      typeof harnessResult === "object" &&
      typeof harnessResult.exitCode === "number" &&
      harnessResult.exitCode !== 0;
    if (opts.outDir !== undefined) {
      if (typeof copyOut !== "function") {
        if (harnessFailed) {
          return {
            ...harnessResult,
            copyOutError: new WorkspaceAgentError(
              "OUT/ copy-back handler is required when --out-dir is provided",
              1,
            ),
          };
        }
        throw new WorkspaceAgentError(
          "OUT/ copy-back handler is required when --out-dir is provided",
          1,
        );
      }
      try {
        await copyOut({
          containerId,
          projectRoot,
          outDir: opts.outDir,
          env: wsEnv,
        });
      } catch (err) {
        if (harnessFailed) {
          return { ...harnessResult, copyOutError: err };
        }
        throw err;
      }
    }
    return harnessResult;
  } catch (err) {
    hasPrimaryError = true;
    throw err;
  } finally {
    if (created && !destroyed) {
      destroyed = true;
      /** @type {unknown} */
      let cleanupError;
      try {
        const destroyRes = await runRecipe(["destroy", "mac-docker", "--json"], { env: wsEnv });
        if (destroyRes?.exitCode !== 0) {
          cleanupError = new WorkspaceAgentError(
            `recipe destroy mac-docker failed (exit ${destroyRes?.exitCode ?? "unknown"})`,
            1,
          );
        }
      } catch (err) {
        cleanupError = err;
      }
      if (!hasPrimaryError && cleanupError !== undefined) {
        throw cleanupError;
      }
    }
  }
}
