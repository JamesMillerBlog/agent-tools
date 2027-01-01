// Single deterministic worker launcher. Placement & local config select model; callers cannot.
import { spawn } from "node:child_process";
import {
  ContractMetadataError,
  requireApprovedContract,
} from "../../src/lib/contract-authority.js";
import { TICKET, preworkMessage } from "../../src/lib/proof-contract.js";
import { ALLOWED_REPOS } from "../../src/lib/grant.js";
import { workspaceInstanceId } from "../../src/commands/recipe.js";
import { readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_SDLC_CONFIG,
  DEPRECATED_HOST_MODEL_PLACEMENTS,
  assertAllowedEffort,
  assertNoHighEffortModelVariant,
  loadSdlcConfig,
  resolveHostPlacement,
} from "../../src/lib/sdlc-config.js";
import { readMarker, validateMarker } from "./computer-proof-marker.mjs";
import { validateComputer } from "../container-computer.mjs";
export const WORKSPACE_TARGET = "workspace";
export const WORKSPACE_RECIPE_ID = "mac-docker";
// Fail-closed recipe dispatch (JAM-392): Orca CLI 1.4.316 documents
// worker-start --environment as a saved paired-server selector, not a recipe id.
// Until the host Orca exposes a verified recipe-dispatch flag pair, this stays
// null and --target workspace refuses to run instead of guessing a flag.
export const WORKSPACE_RECIPE_ARGS = null;
export function parseOptions(args) {
  const options = {};
  const names = {
    "--target": "target",
    "--repo": "repo",
    "--ticket": "ticket",
    "--spec-file": "spec",
    "--item": "item",
    "--name": "name",
    "--host-model-state": "hostModelState",
  };
  while (args.length) {
    const flag = args.shift();
    if (["--model", "--agent", "--effort"].includes(flag))
      throw new Error(
        "Agent, model and effort overrides forbidden; config and placement determine model",
      );
    const key = names[flag];
    const value = args.shift();
    if (!key || !value || options[key])
      throw new Error(
        "Usage: bin/start-agent --target host|workspace|COMPUTER --repo REPO [--ticket JAM-xxx] --spec-file PATH --item N [--name NAME] [--host-model-state PATH]",
      );
    options[key] = value;
  }
  if (
    !options.target ||
    !options.repo ||
    !options.spec ||
    !/^\d+$/.test(options.item || "")
  )
    throw new Error("Target, repo, spec file and numeric item are required");
  return options;
}
// Deprecated for one release: used ONLY when the local SDLC config file is absent.
// New callers should write host.unavailable in ${XDG_CONFIG_HOME:-~/.config}/sdlc/config.json.
export function hostModelStatePath(options, env = process.env) {
  return options?.hostModelState || env.START_AGENT_HOST_MODEL_STATE || null;
}
export async function readHostModelState(path) {
  if (!path)
    return {
      state: null,
      reason: "no host model state file configured; using config default",
    };
  let content;
  try {
    content = (await readFile(path, "utf8")).trim();
  } catch {
    return {
      state: null,
      reason: "host model state file missing or unreadable; using config default",
    };
  }
  if (content === "codex" || content === "sonnet")
    return { state: content, reason: content };
  return {
    state: null,
    reason:
      "host model state file value was not codex or sonnet; using config default",
  };
}
// Resolve host placement from the local SDLC config (preferred) or deprecated
// host-model-state word ("codex" or "sonnet") when config file is absent.
// Claude is allowlisted only as claude-sonnet-5-5 at medium effort.
export function hostPlacement(hostState, config = DEFAULT_SDLC_CONFIG) {
  let placement;
  let fieldPrefix;
  if (hostState === undefined || hostState === null) {
    const resolved = resolveHostPlacement(config);
    fieldPrefix =
      resolved.source === "primary"
        ? "host.workers"
        : `host.${resolved.source}`;
    placement = {
      agent: resolved.agent,
      model: resolved.model,
      effort: resolved.effort,
    };
  } else if (hostState === "sonnet") {
    fieldPrefix = "host.deprecated.sonnet";
    placement = { ...DEPRECATED_HOST_MODEL_PLACEMENTS.sonnet };
  } else if (hostState === "codex") {
    fieldPrefix = "host.deprecated.codex";
    placement = { ...DEPRECATED_HOST_MODEL_PLACEMENTS.codex };
  } else {
    throw new Error("Host model state must be codex or sonnet");
  }
  assertNoHighEffortModelVariant(placement.model, `${fieldPrefix}.model`);
  assertAllowedEffort(placement.effort, `${fieldPrefix}.effort`);
  return placement;
}
export const RETIRED_SDLC_COMPUTER_MESSAGE =
  "sdlc-computer is retired; use `node bin/workspace-agent.mjs --ticket <JAM-n> --repo <owner/repo> --harness <pi|antigravity>` with `--spec-file <path>` (or `--spec-stdin`) to pass the task (claude is unsupported until JAM-432; --target workspace is unavailable while WORKSPACE_RECIPE_ARGS is null)";
export function retiredSdlcComputerError() {
  return new Error(RETIRED_SDLC_COMPUTER_MESSAGE);
}
export function planWorkerStart(
  options,
  marker,
  remoteRepoId,
  hostState,
  config = DEFAULT_SDLC_CONFIG,
  recipeArgs = WORKSPACE_RECIPE_ARGS,
) {
  if (options.model || options.agent || options.effort)
    throw new Error("Agent, model and effort overrides forbidden");
  if (options.target === "sdlc-computer") throw retiredSdlcComputerError();
  if (options.target === WORKSPACE_TARGET) {
    // One ephemeral mac-docker container per agent workspace (JAM-392): no shared
    // computer marker, no computer-local repo id; the recipe provisions isolation.
    if (!TICKET.test(options.ticket ?? ""))
      throw new Error("--ticket JAM-xxx is required for workspace worker start");
    if (recipeArgs === null || recipeArgs === undefined)
      throw new Error(
        "unsupported: --target workspace needs a verified host Orca recipe-dispatch " +
          "flag, and WORKSPACE_RECIPE_ARGS is unset (null). Run " +
          "`orca orchestration worker-start --help` and `orca worktree create --help` " +
          "on the host Mac, then set WORKSPACE_RECIPE_ARGS = [\"<flag>\", WORKSPACE_RECIPE_ID]",
      );
    if (
      !Array.isArray(recipeArgs) ||
      recipeArgs.length !== 2 ||
      typeof recipeArgs[0] !== "string" ||
      !recipeArgs[0].startsWith("--") ||
      recipeArgs[0] === "--environment" ||
      recipeArgs[0] === "--on" ||
      typeof recipeArgs[1] !== "string" ||
      recipeArgs[1] !== WORKSPACE_RECIPE_ID
    )
      throw new Error(
        "WORKSPACE_RECIPE_ARGS must be a [flag, value] pair whose flag starts with " +
          "-- (never --environment or --on) and whose value is the workspace recipe id",
      );
    const placement = { ...config.container.workers };
    assertNoHighEffortModelVariant(placement.model, "container.workers.model");
    assertAllowedEffort(placement.effort, "container.workers.effort");
    return [
      "orchestration",
      "worker-start",
      ...recipeArgs,
      "--worktree",
      "new-child",
      "--repo",
      options.repo,
      "--agent",
      placement.agent,
      "--model",
      placement.model,
      "--effort",
      placement.effort,
      "--item",
      options.item,
      "--spec-file",
      resolve(options.spec),
      ...(options.name ? ["--name", options.name] : []),
    ];
  }
  const host = options.target === "host";
  const placement = host
    ? hostPlacement(hostState, config)
    : { ...config.container.workers };
  if (!host) {
    assertNoHighEffortModelVariant(placement.model, "container.workers.model");
    assertAllowedEffort(placement.effort, "container.workers.effort");
  }
  if (!host) validateMarker(marker, options.target);
  if (!host && !/^[a-f0-9-]+$/i.test(remoteRepoId || ""))
    throw new Error("Computer-local repo ID required");
  return [
    "orchestration",
    "worker-start",
    ...(host ? ["--environment", "local"] : ["--on", options.target]),
    "--worktree",
    "new-child",
    "--repo",
    host ? options.repo : `id:${remoteRepoId}`,
    "--agent",
    placement.agent,
    "--model",
    placement.model,
    "--effort",
    placement.effort,
    // Orca rejects --item with --on: the caller comments results on the item.
    ...(host ? ["--item", options.item] : []),
    "--spec-file",
    resolve(options.spec),
    ...(options.name ? ["--name", options.name] : []),
    "--setup",
    "skip",
  ];
}
export function launcherEnv(env = process.env) {
  const result = { ...env };
  for (const key of [
    "ORCA_ENVIRONMENT",
    "ORCA_PAIRING_CODE",
    "ORCA_REMOTE_PAIRING",
    "OPENCODE_API_KEY",
    "SDLC_GH_TOKEN",
  ])
    delete result[key];
  return result;
}
// Workspace launches (JAM-392): strip every host credential selector, then inject
// only the sanitized ticket/repo/instance identity the mac-docker recipe consumes.
export function workspaceLauncherEnv(options, env = process.env) {
  const result = launcherEnv(env);
  delete result.GH_TOKEN;
  delete result.GITHUB_TOKEN;
  result.SDLC_TICKET = options.ticket;
  result.SDLC_REPO = options.repo;
  // Safe default when Orca preserves host env; Orca's own per-workspace ID wins otherwise.
  result.ORCA_VM_INSTANCE_ID = workspaceInstanceId(options.ticket);
  return result;
}
function parseJson(value) {
  try {
    return JSON.parse(value);
  } catch {
    throw new Error("Launcher received invalid JSON; raw output withheld");
  }
}
const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
async function capture(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env: launcherEnv(),
      stdio: ["ignore", "pipe", "ignore"],
    });
    let output = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("Launcher lookup timed out"));
    }, 30000);
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      output += chunk;
    });
    child.once("error", () => {
      clearTimeout(timer);
      reject(new Error("Launcher lookup could not start"));
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      code === 0
        ? resolve(output)
        : reject(new Error("Launcher lookup failed; no local fallback"));
    });
  });
}
export async function resolveHostConfigSelection(options, env = process.env) {
  const loaded = await loadSdlcConfig({ env });
  const deprecatedPath = hostModelStatePath(options, env);
  const warnings = [...loaded.warnings];
  let hostState = null;
  let reason = `config (${loaded.state})`;
  if (!loaded.exists && deprecatedPath) {
    const deprecated = await readHostModelState(deprecatedPath);
    warnings.push(
      `deprecated: --host-model-state / START_AGENT_HOST_MODEL_STATE is deprecated; migrate to ${loaded.path} with host.unavailable`,
    );
    hostState = deprecated.state;
    reason = `deprecated state file: ${deprecated.reason}`;
  } else if (loaded.exists && deprecatedPath) {
    warnings.push(
      `deprecated: ignoring --host-model-state / START_AGENT_HOST_MODEL_STATE because config file exists at ${loaded.path}`,
    );
  } else if (loaded.config.host.unavailable.length > 0) {
    reason = `config (${loaded.state}; unavailable: ${loaded.config.host.unavailable.join(",")})`;
  }
  const placement = hostPlacement(hostState, loaded.config);
  return { loaded, hostState, placement, reason, warnings };
}
export async function main(args, dependencies = {}) {
  const options = parseOptions(args);
  if (options.target === "sdlc-computer") throw retiredSdlcComputerError();
  if (!TICKET.test(options.ticket ?? ""))
    throw new Error("--ticket JAM-xxx required before worker start");
  if (!(await stat(options.spec)).isFile())
    throw new Error("Spec must be a regular file");
  const repo = ALLOWED_REPOS.find(
    (value) => value === options.repo || value.split("/")[1] === options.repo,
  );
  try {
    if (!repo) throw new Error("unsupported contract repository");
    await (dependencies.approveContract || requireApprovedContract)({
      repo,
      ticket: options.ticket,
      env: process.env,
    });
  } catch (error) {
    // A rate-limited/refused metadata read must not masquerade as "no approved contract".
    if (error instanceof ContractMetadataError) throw error;
    throw new Error(preworkMessage(options.ticket));
  }
  const cli =
    process.env.ORCA_CLI_COMMAND ||
    "/Applications/Orca.app/Contents/Resources/bin/orca";
  let marker;
  let repoId;
  let hostSelection;
  let loadedConfig;
  if (options.target === "host") {
    hostSelection = await resolveHostConfigSelection(options, process.env);
    loadedConfig = hostSelection.loaded.config;
    for (const warning of hostSelection.warnings) {
      console.error(`warning: ${warning}`);
    }
  } else if (options.target === WORKSPACE_TARGET) {
    // No computer marker, environment pairing, Docker inspect or repo lookup:
    // the mac-docker recipe provisions the per-workspace container itself.
    const loaded = await loadSdlcConfig({ env: process.env });
    for (const warning of loaded.warnings) {
      console.error(`warning: ${warning}`);
    }
    loadedConfig = loaded.config;
  } else {
    const loaded = await loadSdlcConfig({ env: process.env });
    for (const warning of loaded.warnings) {
      console.error(`warning: ${warning}`);
    }
    loadedConfig = loaded.config;
    marker = await readMarker(options.target);
    const environment = parseJson(
      await capture(cli, ["environment", "list", "--json"]),
    ).result?.environments?.find((row) => row.name === options.target);
    if (environment?.id !== marker.environmentId)
      throw new Error("Computer pairing differs from recorded proof");
    const info = parseJson(
      await capture("docker", ["inspect", marker.containerId]),
    )[0];
    validateComputer(info, marker.containerId);
    if (!info.State.Running) throw new Error("Proven computer is not running");
    const listing = parseJson(
      await capture(cli, [
        "repo",
        "list",
        "--environment",
        options.target,
        "--json",
      ]),
    );
    const rows =
      listing.ok &&
      listing.result?.repos?.filter(
        (row) =>
          row.id === options.repo.replace(/^id:/, "") ||
          row.displayName === options.repo ||
          row.gitRemoteIdentity?.canonicalKey === `github.com/${options.repo}`,
      );
    if (!rows || rows.length !== 1)
      throw new Error("Computer repo missing or ambiguous; no local fallback");
    repoId = rows[0].id;
  }
  const command = planWorkerStart(
    options,
    marker,
    repoId,
    hostSelection?.hostState,
    loadedConfig,
    // Fails closed inside planWorkerStart while WORKSPACE_RECIPE_ARGS is null:
    // never spawn a guessed recipe flag. Tests inject a verified pair here.
    dependencies.recipeArgs ?? WORKSPACE_RECIPE_ARGS,
  );
  if (options.target === "host") {
    const placement = hostSelection.placement;
    console.log(
      `host model: ` +
        `${placement.agent} ${placement.model} --effort ${placement.effort}` +
        ` (${hostSelection.reason})`,
    );
  } else if (options.target !== WORKSPACE_TARGET)
    console.log(
      `note: --item is not accepted with --on; comment results on item ${options.item} yourself`,
    );
  const childEnv =
    options.target === WORKSPACE_TARGET
      ? workspaceLauncherEnv({ repo, ticket: options.ticket }, process.env)
      : launcherEnv();
  return new Promise((resolve, reject) => {
    const child = spawn(cli, command, { env: childEnv, stdio: "inherit" });
    child.once("spawn", () =>
      console.log(
        `worker-start command: ${[cli, ...command].map(quote).join(" ")}`,
      ),
    );
    child.once("error", () =>
      reject(new Error("Worker-start could not execute")),
    );
    child.once("close", (code) => resolve(code ?? 1));
  });
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
