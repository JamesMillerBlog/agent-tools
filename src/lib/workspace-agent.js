// @ts-check
import { randomBytes } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { open } from "node:fs/promises";
import { repository } from "../commands/recipe.js";
import {
  ALLOWED_EFFORTS,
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
    "command(git log)",
    "command(git diff)",
    "command(git show)",
    "command(git rev-parse)",
    "command(git ls-files)",
  ]),
  deny: Object.freeze([
    "read_file(/run/sdlc)",
    "write_file(*)",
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

export const HARNESS_DEFAULTS = Object.freeze({
  pi: Object.freeze({
    bin: "pi",
    defaultModel: "opencode/glm-5.3",
    defaultEffort: "medium",
    models: new Set(["opencode/glm-5.3"]),
  }),
  antigravity: Object.freeze({
    bin: "agy",
    defaultModel: "gemini-helium",
    defaultEffort: "medium",
    models: new Set(["gemini-neon", "gemini-helium"]),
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
 * @param {{ harness: string, model: string, specPath?: string, effort?: string }} opts
 * @returns {string[]}
 */
export function harnessCommandFor({ harness, model, specPath, effort }) {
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
        "--settings",
        ANTIGRAVITY_HEADLESS_SETTINGS,
      );
    }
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
 * @param {{ ticket: string, repo: string, harness: string, model: string, effort?: string, spec?: Buffer | null }} opts
 * @param {{
 *   runRecipe: (args: string[], ctx: { env: Record<string, string> }) => Promise<{ exitCode: number, stdout: string }>,
 *   deliverSpec?: (ctx: { containerId: string, projectRoot: string, specPath: string, bytes: Buffer, env: Record<string, string> }) => Promise<void>,
 *   runHarness: (ctx: { containerId: string, projectRoot: string, argv: string[], env: Record<string, string>, stdinInput?: Buffer }) => Promise<any>,
 *   env?: Record<string, string | undefined>,
 * }} deps
 */
export async function launchWorkspaceAgent(
  opts,
  { runRecipe, deliverSpec, runHarness, env = {} },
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
  });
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
    return await runHarness({ containerId, projectRoot, argv, env: wsEnv, stdinInput });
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
