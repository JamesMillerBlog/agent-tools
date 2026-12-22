// Single deterministic worker launcher. Placement selects model; callers cannot.
import { spawn } from "node:child_process";
import { requireApprovedContract } from "../../src/lib/contract-authority.js";
import { TICKET, preworkMessage } from "../../src/lib/proof-contract.js";
import { ALLOWED_REPOS } from "../../src/lib/grant.js";
import { readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readMarker, validateMarker } from "./computer-proof-marker.mjs";
import { validateComputer } from "../container-computer.mjs";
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
        "Agent, model and effort overrides forbidden; placement determines model",
      );
    const key = names[flag];
    const value = args.shift();
    if (!key || !value || options[key])
      throw new Error(
        "Usage: bin/start-agent --target host|COMPUTER --repo REPO --spec-file PATH --item N [--name NAME] [--host-model-state PATH]",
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
// The coordinator's probe script writes one word, "antigravity", "codex" or
// "sonnet", to a host state file; the launcher only ever reads it, never writes it.
export function hostModelStatePath(options, env = process.env) {
  return options?.hostModelState || env.START_AGENT_HOST_MODEL_STATE || null;
}
export async function readHostModelState(path) {
  if (!path)
    return {
      state: "antigravity",
      reason: "no host model state file configured; using primary",
    };
  let content;
  try {
    content = (await readFile(path, "utf8")).trim();
  } catch {
    return {
      state: "antigravity",
      reason: "host model state file missing or unreadable; using primary",
    };
  }
  if (content === "antigravity" || content === "codex" || content === "sonnet")
    return { state: content, reason: content };
  return {
    state: "antigravity",
    reason:
      "host model state file value was not antigravity, codex or sonnet; using primary",
  };
}
// Until Pi + GLM 5.3 is proven in the container, host workers default to
// antigravity gemini-helium at medium effort. Codex (pi openai-codex/gpt-6.1-sol
// medium) and Claude (claude-sonnet-5-5 medium) are allowed only when explicitly
// selected by the host state file; no other model is ever chosen.
export function hostPlacement(hostState) {
  if (hostState === "antigravity")
    return { agent: "antigravity", model: "gemini-helium", effort: "medium" };
  if (hostState === "sonnet")
    return { agent: "claude", model: "claude-sonnet-5-5", effort: "medium" };
  if (hostState === "codex")
    return { agent: "pi", model: "openai-codex/gpt-6.1-sol", effort: "medium" };
  throw new Error("Host model state must be antigravity, codex or sonnet");
}
export function planWorkerStart(options, marker, remoteRepoId, hostState) {
  if (options.model || options.agent || options.effort)
    throw new Error("Agent, model and effort overrides forbidden");
  const host = options.target === "host";
  const placement = host
    ? hostPlacement(hostState === undefined ? "antigravity" : hostState)
    : { agent: "pi", model: "opencode/glm-5.3", effort: "medium" };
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
  ])
    delete result[key];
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
export async function main(args, dependencies = {}) {
  const options = parseOptions(args);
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
    });
  } catch {
    throw new Error(preworkMessage(options.ticket));
  }
  const cli =
    process.env.ORCA_CLI_COMMAND ||
    "/Applications/Orca.app/Contents/Resources/bin/orca";
  let marker;
  let repoId;
  let hostModel;
  if (options.target === "host") {
    hostModel = await readHostModelState(hostModelStatePath(options));
  } else {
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
  const command = planWorkerStart(options, marker, repoId, hostModel?.state);
  if (options.target === "host") {
    const placement = hostPlacement(hostModel.state);
    console.log(
      `host model: ` +
        `${placement.agent} ${placement.model} --effort ${placement.effort}` +
        ` (state file: ${hostModel.reason})`,
    );
  } else
    console.log(
      `note: --item is not accepted with --on; comment results on item ${options.item} yourself`,
    );
  return new Promise((resolve, reject) => {
    const child = spawn(cli, command, { env: launcherEnv(), stdio: "inherit" });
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
