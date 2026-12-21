#!/usr/bin/env node
// Deterministic host supervisor for paired-computer bridges. No model use.
// Restarts ONLY a dead bridge via the existing startBridge path. Never restarts
// containers, never touches tmpfs, credentials or keith-computer env.
import { appendFile, mkdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runProcess } from "../src/commands/recipe.js";
import { profileFor } from "./lib/keith-computer.mjs";

export const COMPUTERS = ["sdlc-computer", "keith-computer"];
const configBase = () => process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
export const logPath = () => join(configBase(), "sdlc/computer-bridge-supervise.log");
const orcaCli = () =>
  process.env.ORCA_CLI_COMMAND || "/Applications/Orca.app/Contents/Resources/bin/orca";
const FOREIGN = "Computer bridge port belongs to another service";

export const exitCodeFor = (results) =>
  results.every((r) => ["healthy", "restarted", "skipped"].includes(r.action)) ? 0 : 1;

async function superviseOne(name, d) {
  const profile = d.profile(name);
  const url = `http://127.0.0.1:${profile.controlPort}/health`;
  const state = await d.readState(profile);
  if (!state?.id) return { name, action: "skipped", detail: "no state" };
  if (!(await d.containerRunning(profile)))
    return { name, action: "skipped", detail: "container not running" };
  let text;
  try {
    text = await d.fetchHealth(url);
  } catch {
    text = undefined; // nothing answering: dead bridge
  }
  if (text === state.id) return { name, action: "healthy" };
  if (text !== undefined)
    return { name, action: "refused", detail: "port owned by another service" };
  try {
    await d.startBridge(state, profile);
  } catch (error) {
    const foreign = error.message === FOREIGN;
    return {
      name,
      action: foreign ? "refused" : "failed",
      detail: foreign ? "port owned by another service" : "bridge restart failed",
    };
  }
  let paired = false;
  try {
    paired = (await d.listEnvironments()).includes(name);
  } catch {}
  return paired
    ? { name, action: "restarted", paired }
    : { name, action: "failed", paired, detail: "restarted but pairing not listed" };
}

export async function supervise(d) {
  const results = [];
  for (const name of COMPUTERS) {
    let r;
    try {
      r = await superviseOne(name, d);
    } catch {
      r = { name, action: "failed", detail: "supervision error" };
    }
    const extra = r.detail ? ` ${r.detail}` : "";
    await d.log(`${new Date().toISOString()} ${name} ${r.action}${extra}`);
    results.push(r);
  }
  return results;
}

async function realDeps() {
  const { startBridge } = await import("./container-computer.mjs");
  const file = logPath();
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  return {
    profile: (n) => profileFor(n),
    readState: async (p) => {
      try {
        return JSON.parse(await readFile(p.statePath, "utf8"));
      } catch {
        return null;
      }
    },
    containerRunning: async (p) => {
      try {
        const out = await runProcess("docker", ["inspect", "-f", "{{.State.Running}}", p.container]);
        return String(out).trim() === "true";
      } catch {
        return false;
      }
    },
    fetchHealth: async (url) => {
      const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
      return res.text();
    },
    startBridge: (state, profile) => startBridge(state, profile),
    listEnvironments: async () => {
      const parsed = JSON.parse(await runProcess(orcaCli(), ["environment", "list", "--json"]));
      return (parsed.result?.environments ?? []).map((e) => e.name);
    },
    log: (line) => {
      console.log(line);
      return appendFile(file, `${line}\n`, { mode: 0o600 }).catch(() => {});
    },
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const results = await supervise(await realDeps());
    process.exitCode = exitCodeFor(results);
  } catch {
    console.error("bridge supervisor failed");
    process.exitCode = 1;
  }
}
