// @ts-check
import { createHash } from "node:crypto";

/** @typedef {"pi" | "antigravity" | "claude"} WorkspaceHarness */

export const HARNESS_DEFAULTS = Object.freeze({
  pi: Object.freeze({
    defaultModel: "opencode/glm-5.3",
    allowedModels: new Set(["opencode/glm-5.3"]),
  }),
  antigravity: Object.freeze({
    defaultModel: "gemini-helium",
    allowedModels: new Set(["gemini-neon", "gemini-helium"]),
  }),
  claude: Object.freeze({
    defaultModel: "claude-sonnet-5-5",
    allowedModels: new Set(["claude-sonnet-5-5"]),
  }),
});

const TICKET_RE = /^[A-Z][A-Z0-9]+-\d+$/;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/**
 * Deterministic instance ID for an ephemeral child-workspace container.
 * @param {string} ticket
 * @returns {string}
 */
export function workspaceInstanceId(ticket) {
  const hash = createHash("sha256").update(String(ticket)).digest("hex").slice(0, 8);
  return `ws-${String(ticket).toLowerCase()}-${hash}`;
}

/**
 * Parse and validate CLI arguments for the child-workspace launcher.
 * Fails closed on unknown/bind/mount flags, invalid ticket/repo, or unsupported harness/model.
 * @param {string[]} argv
 * @returns {{ ticket: string, repo: string, harness: WorkspaceHarness, model: string }}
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

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];
    switch (arg) {
      case "--ticket":
        if (!next || next.startsWith("-")) throw new Error("Missing value for --ticket");
        ticket = next;
        i += 1;
        break;
      case "--repo":
        if (!next || next.startsWith("-")) throw new Error("Missing value for --repo");
        repo = next;
        i += 1;
        break;
      case "--harness":
        if (!next || next.startsWith("-")) throw new Error("Missing value for --harness");
        harness = next;
        i += 1;
        break;
      case "--model":
        if (!next || next.startsWith("-")) throw new Error("Missing value for --model");
        model = next;
        i += 1;
        break;
      default:
        throw new Error(`Unknown flag: ${arg}`);
    }
  }

  if (!ticket || !TICKET_RE.test(ticket)) {
    throw new Error(`Invalid ticket: ${ticket ?? ""}`);
  }
  if (!repo || !REPO_RE.test(repo) || repo.includes("..")) {
    throw new Error(`Invalid repo: ${repo ?? ""}`);
  }
  if (!harness || !Object.hasOwn(HARNESS_DEFAULTS, harness)) {
    throw new Error(`Unsupported harness: ${harness ?? ""}`);
  }

  const typedHarness = /** @type {WorkspaceHarness} */ (harness);
  const spec = HARNESS_DEFAULTS[typedHarness];
  const resolvedModel = model ?? spec.defaultModel;
  if (!spec.allowedModels.has(resolvedModel)) {
    throw new Error(`Unsupported model "${resolvedModel}" for harness "${typedHarness}"`);
  }

  return { ticket, repo, harness: typedHarness, model: resolvedModel };
}

/**
 * Build a fresh, minimal container environment, stripping all host credentials and ORCA_* vars.
 * @param {{ ticket: string, repo: string, harness: WorkspaceHarness, model: string }} opts
 * @param {Record<string, string | undefined>} [baseEnv]
 * @returns {Record<string, string>}
 */
export function buildWorkspaceEnv({ ticket, repo, harness, model }, baseEnv = {}) {
  return {
    PATH: baseEnv.PATH || "/usr/bin",
    SDLC_TICKET: ticket,
    SDLC_REPO: repo,
    ORCA_VM_INSTANCE_ID: workspaceInstanceId(ticket),
    SDLC_AGENT_HARNESS: harness,
    SDLC_AGENT_MODEL: model,
  };
}

/**
 * Return deterministic non-shell argv for the selected harness and model.
 * @param {{ harness: WorkspaceHarness, model: string }} opts
 * @returns {string[]}
 */
export function harnessCommandFor({ harness, model }) {
  if (!Object.hasOwn(HARNESS_DEFAULTS, harness)) {
    throw new Error(`Unsupported harness: ${harness}`);
  }
  const spec = HARNESS_DEFAULTS[harness];
  if (!spec.allowedModels.has(model)) {
    throw new Error(`Unsupported model "${model}" for harness "${harness}"`);
  }
  const bin = harness === "antigravity" ? "agy" : harness;
  return [bin, "--model", model];
}

/**
 * Create an ephemeral container, run the harness, and always destroy the container on exit.
 * @param {{ ticket: string, repo: string, harness: WorkspaceHarness, model: string }} opts
 * @param {{
 *   runRecipe: (args: string[], options: { env: Record<string, string> }) => Promise<any>,
 *   runHarness: (argv: string[], options: { env: Record<string, string>, container: any }) => Promise<any>,
 *   env?: Record<string, string | undefined>,
 * }} deps
 */
export async function launchWorkspaceAgent(opts, { runRecipe, runHarness, env = {} }) {
  const wsEnv = buildWorkspaceEnv(opts, env);
  const created = await runRecipe(["create"], { env: wsEnv });
  try {
    return await runHarness(harnessCommandFor(opts), { env: wsEnv, container: created });
  } finally {
    await runRecipe(["destroy"], { env: wsEnv });
  }
}
