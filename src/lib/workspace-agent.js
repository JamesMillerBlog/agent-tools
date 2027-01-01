// @ts-check
import { randomBytes } from "node:crypto";
import { repository } from "../commands/recipe.js";

const TICKET_RE = /^[A-Z]+-\d+$/;
const CONTAINER_ID_RE = /^[a-f0-9]{64}$/;
const PROJECT_ROOT_RE = /^\/work\/[\w.-]+$/;

export const HARNESS_DEFAULTS = Object.freeze({
  pi: Object.freeze({
    bin: "pi",
    defaultModel: "opencode/glm-5.3",
    models: new Set(["opencode/glm-5.3"]),
  }),
  antigravity: Object.freeze({
    bin: "agy",
    defaultModel: "gemini-helium",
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
      default:
        throw new WorkspaceAgentError(`Unknown or unsupported flag: ${flag}`, 2);
    }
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
  };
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
 * @param {{ harness: string, model: string }} opts
 * @returns {string[]}
 */
export function harnessCommandFor({ harness, model }) {
  const spec = resolveHarnessSpec(harness);
  if (!spec.models.has(model)) {
    throw new WorkspaceAgentError(
      `Invalid model "${model}" for harness "${harness}"`,
      2,
    );
  }
  return [spec.bin, "--model", model];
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
 * @param {{ ticket: string, repo: string, harness: string, model: string }} opts
 * @param {{
 *   runRecipe: (args: string[], ctx: { env: Record<string, string> }) => Promise<{ exitCode: number, stdout: string }>,
 *   runHarness: (ctx: { containerId: string, projectRoot: string, argv: string[], env: Record<string, string> }) => Promise<any>,
 *   env?: Record<string, string | undefined>,
 * }} deps
 */
export async function launchWorkspaceAgent(opts, { runRecipe, runHarness, env = {} }) {
  const wsEnv = buildWorkspaceEnv(opts, env);
  const argv = harnessCommandFor(opts);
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
    return await runHarness({ containerId, projectRoot, argv, env: wsEnv });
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
