#!/usr/bin/env node
// @ts-check
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  launchWorkspaceAgent,
  parseWorkspaceAgentArgs,
} from "../src/lib/workspace-agent.js";

/**
 * Run a recipe subcommand with the sanitized workspace environment only.
 * @param {string[]} args
 * @param {{ env: Record<string, string> }} options
 */
async function defaultRunRecipe(args, { env }) {
  const res = spawnSync("mac-docker", args, {
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (res.status !== 0) {
    throw new Error(`mac-docker ${args.join(" ")} failed (exit ${res.status ?? 1})`);
  }
  return { exitCode: res.status ?? 0, stdout: res.stdout };
}

/**
 * Execute the selected harness command with non-shell argv and sanitized env.
 * @param {string[]} argv
 * @param {{ env: Record<string, string> }} options
 */
async function defaultRunHarness(argv, { env }) {
  const [cmd, ...args] = argv;
  const res = spawnSync(cmd, args, {
    env,
    stdio: "inherit",
  });
  if (res.status !== 0) {
    throw new Error(`harness ${cmd} failed (exit ${res.status ?? 1})`);
  }
  return { exitCode: res.status ?? 0 };
}

async function main() {
  let opts;
  try {
    opts = parseWorkspaceAgentArgs(process.argv.slice(2));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`${message}\n`);
    process.exit(2);
  }

  await launchWorkspaceAgent(opts, {
    runRecipe: defaultRunRecipe,
    runHarness: defaultRunHarness,
    env: process.env,
  });
}

const isDirectRun =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main().catch((err) => {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`${message}\n`);
    process.exit(1);
  });
}
