// Host-side collectors for keith-computer. Used only when main() is not given injected deps,
// i.e. on the operator's real run. Metadata only: no credential value is read, printed or stored.
import * as fsp from "node:fs/promises";
import { spawn } from "node:child_process";
import { runSupervisedCheck, runSupervisedJson } from "./computer-terminal.mjs";
import { runProcess as run } from "../../src/commands/recipe.js";
import {
  AGENT_UID,
  BOT_HOME_TARGET,
  VAULT_TARGET,
  KEITH_NAME,
  profileFor,
} from "./keith-computer.mjs";

const OBSERVER = "/opt/sdlc-orca/keith-observe.mjs";
const CREDENTIAL_NAME = /(^|\/)(hosts\.yml|auth\.json|\.env[^/]*|credential|credentials[^/]*|id_(rsa|ed25519|ecdsa)|[^/]*\.pem|[^/]*\.p12)$/i;
const CREDENTIAL_SHAPE = /(sk-ant-[A-Za-z0-9_-]{10,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[0-9A-Za-z_-]{35}|ya29\.[0-9A-Za-z_-]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/;

/** Walk a directory and report only whether credential-like material exists. Never returns content. */
export async function scanBotHome(root, { maxFiles = 20000, maxBytes = 1 << 20 } = {}) {
  let files = 0;
  const walk = async (dir) => {
    for (const entry of await fsp.readdir(dir, { withFileTypes: true })) {
      if (entry.name === ".git" || entry.name === "node_modules") continue;
      const path = `${dir}/${entry.name}`;
      if (entry.isSymbolicLink()) return false;
      if (entry.isDirectory()) {
        if ((await walk(path)) === false) return false;
        continue;
      }
      if (!entry.isFile()) continue;
      if (++files > maxFiles || CREDENTIAL_NAME.test(path)) return false;
      const info = await fsp.stat(path);
      if (info.size > maxBytes) continue;
      if (CREDENTIAL_SHAPE.test(await fsp.readFile(path, "latin1"))) return false;
    }
    return true;
  };
  return (await walk(root)) !== false;
}

const json = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("Probe returned invalid JSON; raw output withheld");
  }
};

/** Operator-supplied input: paths and the optional relay host come from env, never from a file in the repo. */
export function loadInput(env = process.env) {
  const need = (name) => {
    if (!env[name]) throw new Error(`Usage: set ${name} (see docs/keith-computer-runbook.md)`);
    return env[name];
  };
  const profile = profileFor(KEITH_NAME);
  const sdlc = profileFor("sdlc-computer");
  return {
    profile: "keith",
    name: profile.name,
    container: profile.container,
    instance: profile.instance,
    transportPort: profile.transportPort,
    controlPort: profile.controlPort,
    existing: [
      { name: sdlc.name, container: sdlc.container, transportPort: sdlc.transportPort, controlPort: sdlc.controlPort, statePath: sdlc.statePath, volumes: [] },
    ],
    botHome: need("SDLC_KEITH_BOT_HOME"),
    vaultRoot: need("SDLC_KEITH_VAULT_ROOT"),
    // Optional: unset, empty or "none" adds no host (the Mac pairs in over loopback).
    relayHost: env.SDLC_KEITH_RELAY_HOST || undefined,
    slackConnected: env.SDLC_KEITH_SLACK_CONNECTED === "1",
    macBotRestoreArgv: env.SDLC_KEITH_MAC_BOT_RESTORE_ARGV ? json(env.SDLC_KEITH_MAC_BOT_RESTORE_ARGV) : undefined,
  };
}

/** Collect observations from the live container. Credential values are compared in-container only. */
export async function collectObservations(input, {
  execute = run,
  cli = process.env.ORCA_CLI_COMMAND || "/Applications/Orca.app/Contents/Resources/bin/orca",
  scanHome = scanBotHome,
  ...pollOptions
} = {}) {
  const container = input.container;
  const docker = (args, stdin) => execute("docker", args, stdin);
  const exec = (user, args, stdin) => docker(["exec", ...(stdin === undefined ? [] : ["-i"]), "--user", user, container, ...args], stdin);
  // A bot computer has no repository checkout. Register its existing writable home
  // as a folder workspace only when absent; never initialize Git or mount a repo.
  const listing = json(await execute(cli, ["repo", "list", "--environment", input.name, "--json"]));
  if (!listing.ok || !Array.isArray(listing.result?.repos)) throw new Error("Probe workspace listing refused");
  if (!listing.result.repos.some((row) => row.path === BOT_HOME_TARGET)) {
    const added = json(await execute(cli, ["repo", "add", "--environment", input.name, "--path", BOT_HOME_TARGET, "--kind", "folder", "--json"]));
    if (!added.ok) throw new Error("Probe workspace registration refused");
  }
  const inside = await runSupervisedJson({
    ...pollOptions, name: input.name, container, cli, execute,
    worktree: `path:${BOT_HOME_TARGET}`, title: "credential-boundary-probe",
    argv: ["node", OBSERVER, "observe", ...(input.slackConnected ? ["--slack"] : []), "--relay", input.relayHost || "none"],
  });
  const info = json(await docker(["inspect", container]))[0];
  const mounts = [];
  for (const m of info.Mounts || []) {
    if (m.Type !== "bind") continue;
    const opts = (info.HostConfig?.Mounts || []).find((h) => h.Target === m.Destination)?.BindOptions || {};
    mounts.push({
      type: "bind",
      source: m.Source,
      destination: m.Destination,
      writable: m.RW === true,
      recursiveReadOnly: m.RW === false && opts.ReadOnlyForceRecursive === true,
      ...(m.Destination === BOT_HOME_TARGET ? { credentialScanPassed: await scanHome(input.botHome) } : {}),
    });
  }
  for (const target of Object.keys(info.HostConfig?.Tmpfs || {})) mounts.push({ type: "tmpfs", destination: target });
  const observations = { ...inside, mounts };
  if (inside.claudeCredential) {
    // Needle scans run inside the container as root: the value never leaves it.
    const fs = json(await exec("root", ["node", OBSERVER, "scan-fs"]));
    const piped = async (text) => json(await exec("root", ["node", OBSERVER, "scan-stdin"], text)).clean === true;
    const history = await docker(["history", "--no-trunc", info.Image]);
    observations.claudeCredential = {
      ...inside.claudeCredential,
      outsideTmpfsClean: fs.outsideTmpfsClean === true,
      allProcessEnvsClean: fs.allProcessEnvsClean === true,
      imageLayersClean: fs.outsideTmpfsClean === true && (await piped(history)),
      inspectClean: await piped(JSON.stringify(info)),
      logsClean: await piped(await docker(["logs", container])),
    };
  }
  return observations;
}

/** Bounded subprocess adapter. Stderr and raw errors never leave this boundary. */
function checkProcess(file, args, timeoutMs = 15_000) {
  return new Promise((resolve) => {
    let stdout = "";
    const child = spawn(file, args, { stdio: ["ignore", "pipe", "ignore"] });
    child.stdout.on("data", (d) => {
      if (stdout.length < 1 << 20) stdout += d;
    });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolve({ code: 124, stdout: "" });
    }, timeoutMs);
    child.on("error", () => { clearTimeout(timer); resolve({ code: 127, stdout: "" }); });
    child.on("close", (code) => { clearTimeout(timer); resolve({ code, stdout }); });
  });
}

/** Default checks run supervised; Docker exec is an explicit diagnostic fallback only. */
export function defaultExecute({
  dockerExec = false,
  cli = process.env.ORCA_CLI_COMMAND || "/Applications/Orca.app/Contents/Resources/bin/orca",
  processRunner = checkProcess,
  execute = async (file, args) => {
    const out = await processRunner(file, args);
    if (out.code !== 0) throw new Error("Check subprocess failed; raw output withheld");
    return out.stdout;
  },
  ...pollOptions
} = {}) {
  return async (command) => {
    if (!dockerExec && command.environment === KEITH_NAME) {
      return runSupervisedCheck({
        ...pollOptions, name: KEITH_NAME, container: command.argv[4], cli, execute,
        argv: command.argv.slice(5), correlationId: command.correlationId,
      });
    }
    const [file, ...args] = command.argv;
    const out = processRunner === checkProcess
      ? await checkProcess(file, args, 330_000)
      : await processRunner(file, args);
    let body;
    try {
      body = JSON.parse(out.stdout);
    } catch {
      body = undefined;
    }
    if (command.environment === "host" && command.check === "mac-rollback") {
      const r = body?.rollback;
      const verified =
        out.code === 0 &&
        r?.environment === "host" &&
        r.dryRun === true &&
        r.stopped === KEITH_NAME &&
        r.preservedBotHome === true &&
        r.sdlcComputerUnchanged === true &&
        r.restoreAfterStop === true &&
        Array.isArray(r.deletes) &&
        r.deletes.length === 0;
      return { exitCode: out.code, assertions: { verified }, evidence: r || {} };
    }
    let exitCode = out.code;
    if (exitCode === 0) exitCode = Number.isInteger(body?.exitCode) ? body.exitCode : null;
    return { exitCode, assertions: body?.assertions, evidence: body?.evidence };
  };
}

// Mirrors SECRET_WRITE in src/commands/recipe.js: tmpfs-checked, atomic, stdin only.
// Setup-token design (JAM-349): writes to /run/sdlc/claude/oauth-token (dir 0700, file 0400,
// uid 1001, tmpfs verified).
export const CLAUDE_WRITE =
  'set -eu; umask 077; test "$(stat -f -c %T /run/sdlc)" = tmpfs; install -d -o 1001 -g 1001 -m 700 /run/sdlc/claude; test "$(stat -f -c %T /run/sdlc/claude)" = tmpfs; t=$(mktemp /run/sdlc/claude/.oauth.XXXXXX); trap \'rm -f "$t"\' EXIT; cat >"$t"; test -s "$t"; chmod 0400 "$t"; chown 1001:1001 "$t"; mv -f "$t" /run/sdlc/claude/oauth-token; printf stdin >/run/sdlc/.claude-credential.delivery; chmod 0444 /run/sdlc/.claude-credential.delivery';

/** Operator-invoked only; never called from create, restart or any lifecycle path.
 * `credential` is a long-lived setup-token piped on stdin (old OAuth JSON blobs refused).
 * Nothing is logged or returned of it. */
export async function injectClaudeCredential(credential, { container = profileFor(KEITH_NAME).container, execute = run } = {}) {
  if (container !== profileFor(KEITH_NAME).container) throw new Error("Refusing to inject outside keith-computer");
  if (typeof credential !== "string" || credential.trim().length < 8)
    throw new Error("Credential on stdin is empty or too short; nothing written");
  if (credential.trimStart().startsWith("{"))
    throw new Error("Refusing OAuth JSON blob; pipe a setup-token from `claude setup-token` instead");
  await execute("docker", ["exec", "-i", container, "sh", "-c", CLAUDE_WRITE, "write-claude"], credential);
  return { injected: true, path: "/run/sdlc/claude/oauth-token", mode: "0400", uid: AGENT_UID };
}

export { VAULT_TARGET };
