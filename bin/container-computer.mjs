#!/usr/bin/env node
// Host-only lifecycle. No shell commands with interpolated secrets; no host mounts.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import {
  readFile,
  writeFile,
  mkdir,
  mkdtemp,
  cp,
  chmod,
  rm,
  rename,
} from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CAP_ADD,
  runProcess as run,
  run as recipe,
  restoreRuntimeSecrets,
} from "../src/commands/recipe.js";

import { proveComputer } from "./lib/computer-prove.mjs";
import { completeComputerCreate } from "./lib/computer-repos.mjs";
import { markerPath } from "./lib/computer-proof-marker.mjs";
import { artifactVersion, safeStartupError } from "./lib/computer-startup.mjs";
import {
  profileFor,
  planComputer,
  evaluateProbe,
  runChecks,
  rollback as keithRollback,
  allowedHosts,
  KEITH_NAME,
  VAULT_TARGET,
  BOT_HOME_TARGET,
} from "./lib/keith-computer.mjs";
import {
  authtestEgressHosts,
  ownedVolumes,
  cleanupAuthtest,
  usageForAuthtest,
} from "./lib/authtest-computer.mjs";
import { installKeithClaude, readKeithClaudeStatus } from "./lib/keith-claude.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
export const NAME = "sdlc-computer";
export const CONTAINER = "orca-mac-docker-computer";
export const REPO = "JamesMillerBlog/agent-tools";
// Active computer identity. Defaults to sdlc-computer; main() switches it for --name.
let P = profileFor(NAME);
const orca =
  process.env.ORCA_CLI_COMMAND ||
  "/Applications/Orca.app/Contents/Resources/bin/orca";
const procEnv = () => ({
  ...process.env,
  ORCA_VM_INSTANCE_ID: P.instance,
  SDLC_REPO: REPO,
  ...keithBinds,
});
const hash = (data) => createHash("sha256").update(data).digest("hex");
function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(
      "Computer operation returned invalid JSON; raw output withheld",
    );
  }
}
const exists = async (path) =>
  readFile(path).then(
    () => true,
    () => false,
  );

const SDLC_PROFILE = profileFor(NAME);
// Only keith-computer may carry binds, and only these two, with the approved writability.
const keithBindAllowed = (m, profile) =>
  profile.kind === "keith" &&
  m.Type === "bind" &&
  ((m.Destination === VAULT_TARGET && m.RW === false) ||
    (m.Destination === BOT_HOME_TARGET && m.RW === true));

export function validateComputer(info, expectedId, profile = SDLC_PROFILE) {
  const h = info.HostConfig || {};
  if (
    info.Name !== `/${profile.container}` ||
    info.Id !== expectedId ||
    info.Config?.Labels?.["dev.sdlc.recipe"] !== "mac-docker" ||
    info.Config?.Labels?.["dev.sdlc.instance"] !== profile.instance ||
    info.Config?.Labels?.["dev.sdlc.repo"] !== REPO
  )
    throw new Error("Refusing computer identity mismatch");
  if (
    JSON.stringify(
      (h.CapAdd || []).map((cap) => cap.replace(/^CAP_/, "")).sort(),
    ) !== JSON.stringify([...CAP_ADD].sort()) ||
    h.Privileged ||
    h.NetworkMode === "host" ||
    info.Mounts?.some((m) => m.Type !== "tmpfs" && !keithBindAllowed(m, profile)) ||
    !h.Tmpfs?.["/run/sdlc"] ||
    !h.CapDrop?.includes("ALL") ||
    !h.SecurityOpt?.includes("no-new-privileges") ||
    !h.SecurityOpt?.some(
      (s) => /^seccomp[=:]/.test(s) && !s.endsWith("unconfined"),
    ) ||
    h.PidsLimit !== 1024 ||
    h.Memory !== 4294967296 ||
    h.MemorySwap !== h.Memory
  )
    throw new Error("Computer hardening mismatch");
  if (
    info.Config.Env.some((e) => e.startsWith("SDLC_EGRESS_ALLOW_HOSTS=")) ||
    !info.Config.Env.includes("SDLC_EGRESS=enforce")
  )
    throw new Error("Computer egress override refused");
  const ports = Object.entries(info.NetworkSettings.Ports || {}).filter(
    ([, value]) => value,
  );
  if (
    ports.length !== 1 ||
    ports[0][0] !== "22/tcp" ||
    ports[0][1].length !== 1 ||
    ports[0][1][0].HostIp !== "127.0.0.1"
  )
    throw new Error("Computer published ports mismatch");
  return info;
}

async function inspect(state) {
  return validateComputer(
    parseJson(await run("docker", ["inspect", P.container]))[0],
    state.id,
    P,
  );
}
async function save(state) {
  await mkdir(P.stateDir, { recursive: true, mode: 0o700 });
  await writeFile(`${P.statePath}.tmp`, JSON.stringify(state), { mode: 0o600 });
  await rename(`${P.statePath}.tmp`, P.statePath);
}
// refresh-token also renews the container attestation certificate (key regenerated if a restart
// cleared tmpfs). restart, create/start, refresh and prove all pass through here.
export async function refresh(state, deps = {}) {
  await (deps.inspect || inspect)(state);
  const result = await (deps.recipe || recipe)(["refresh-token", P.container], {
    env: procEnv(),
    json: true,
  });
  // No data = the token refresh itself failed. With data the token is replaced and only the
  // attestation renewal failed: still restore runtime secrets, then fail loudly.
  if (result.exitCode && !result.data) throw new Error(result.errors.join("; "));
  await (deps.restore || restoreRuntimeSecrets)(P.container, REPO, procEnv());
  if (result.exitCode) throw new Error(result.errors.join("; "));
  return result.data.token_expires_at;
}

// Assemble exactly the shipped common + Linux target manifest. Missing files and
// digest mismatches fail, rather than downloading packages into the sandbox.
export async function stageRuntime(resources, target, stage) {
  const template = join(resources, "orcad-template");
  const manifest = parseJson(
    await readFile(join(template, "orcad-template.json"), "utf8"),
  );
  if (
    !["linux-arm64-glibc", "linux-x64-glibc"].includes(target) ||
    !manifest.targets?.[target]
  )
    throw new Error("Unsupported Orca target manifest");
  const entries = [
    ...Object.entries(manifest.commonSha256).map(([path, sha]) => ({
      path,
      sha,
      sources: [
        join(template, path),
        join(resources, path),
        join(resources, "app.asar.unpacked", path),
      ],
    })),
    ...Object.entries(manifest.targets[target].files).map(([path, sha]) => ({
      path,
      sha,
      sources: [
        join(template, "targets", target, path),
        ...(manifest.targets[target].packagedRipgrep === true &&
        path === `ripgrep/linux-${target.split("-")[1]}/rg`
          ? [join(resources, path)]
          : []),
      ],
    })),
  ];
  for (const { path, sha, sources } of entries) {
    if (path.startsWith("/") || path.split("/").includes(".."))
      throw new Error("Unsafe manifest path");
    let bytes;
    for (const source of sources) {
      try {
        const candidate = await readFile(source);
        if (hash(candidate) === sha) {
          bytes = candidate;
          break;
        }
      } catch {}
    }
    if (!bytes) throw new Error(`Orca manifest missing or mismatched: ${path}`);
    const destination = join(stage, path);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, bytes, {
      mode: /(?:^|\/)(?:orcad|rg|spawn-helper|orca-provider-exec|journal-file-lock|orca-terminal-host|orca-sidecar)$/.test(
        path,
      )
        ? 0o755
        : 0o644,
    });
  }
  return (await readFile(join(stage, ".runtime-node"), "utf8")).trim();
}

// keith-computer only: exact egress allowlist in this container's writable layer (the
// entrypoint reads it on every start) and its own host transport port for pairing.
// Called on both install and restart so allowlist updates reach an existing container.
async function writeKeithConfig(kin, exec = run, profile = P) {
  const sh = (script, input) =>
    exec("docker", ["exec", "-i", profile.container, "sh", "-c", script, "sh"], input);
  await sh(
    "set -eu; install -d -m 755 /etc/sdlc; cat >/etc/sdlc/egress-allow; chmod 644 /etc/sdlc/egress-allow",
    `${allowedHosts(kin).join("\n")}\n`,
  );
  await sh(
    "set -eu; cat >/opt/sdlc-orca/transport-port; chmod 644 /opt/sdlc-orca/transport-port",
    String(profile.transportPort),
  );
  await sh("set -eu; : >/opt/sdlc-orca/auth-guard; chmod 644 /opt/sdlc-orca/auth-guard");
}
async function syncKeithAuthGuard(exec = run, profile = P) {
  await exec("docker", [
    "cp",
    join(root, "bin/lib/keith-auth-guard.mjs"),
    `${profile.container}:/opt/sdlc-orca/keith-auth-guard.mjs`,
  ]);
  await exec("docker", [
    "cp",
    join(root, "bin/keith-auth-tmpfs.mjs"),
    `${profile.container}:/opt/sdlc-orca/keith-auth-tmpfs.mjs`,
  ]);
  await exec("docker", [
    "cp",
    join(root, "bin/lib/keith-observe.mjs"),
    `${profile.container}:/opt/sdlc-orca/keith-observe.mjs`,
  ]);
}
async function installKeith(kin) {
  await writeKeithConfig(kin);
  for (const file of ["keith-observe.mjs", "keith-check-runner.mjs"])
    await run("docker", [
      "cp",
      join(root, "bin/lib", file),
      `${P.container}:/opt/sdlc-orca/${file}`,
    ]);
  await syncKeithAuthGuard();
  await installKeithClaude({ profile: P, exec: run });
}

// authtest-computer only (JAM-349): exact egress allowlist and its own host transport port.
// No observer scripts, no provider config, no credential of any kind.
async function writeAuthtestEgress(hosts, exec = run, profile = P) {
  await exec(
    "docker",
    ["exec", "-i", profile.container, "sh", "-c", "set -eu; install -d -m 755 /etc/sdlc; cat >/etc/sdlc/egress-allow; chmod 644 /etc/sdlc/egress-allow", "sh"],
    `${hosts.join("\n")}\n`,
  );
}
async function installAuthtest(hosts) {
  await writeAuthtestEgress(hosts);
  await run(
    "docker",
    ["exec", "-i", P.container, "sh", "-c", "set -eu; cat >/opt/sdlc-orca/transport-port; chmod 644 /opt/sdlc-orca/transport-port", "sh"],
    String(P.transportPort),
  );
}

async function install(state, resources, nodeBinary, kin) {
  const arch = (await run("docker", ["exec", P.container, "uname", "-m"])).trim();
  const stage = await mkdtemp(join(tmpdir(), "sdlc-computer-"));
  try {
    const target = arch === "aarch64" ? "linux-arm64-glibc" : "linux-x64-glibc";
    const manifest = parseJson(
      await readFile(
        join(resources, "orcad-template/orcad-template.json"),
        "utf8",
      ),
    );
    const expected = await stageRuntime(resources, target, stage);
    const versionText = `${await artifactVersion(stage, manifest, target)}\n`;
    await writeFile(join(stage, ".version"), versionText, { mode: 0o644 });
    await mkdir(join(stage, "bin"), { recursive: true });
    if (nodeBinary) await cp(nodeBinary, join(stage, "bin/node"));
    else {
      // Explicit host-side download, never a new container egress exception.
      const archive = join(stage, "node.tar.xz");
      const platform = arch === "aarch64" ? "arm64" : "x64";
      await run("/usr/bin/curl", [
        "--fail",
        "--silent",
        "--show-error",
        "--proto",
        "=https",
        "--tlsv1.2",
        "-o",
        archive,
        `https://nodejs.org/dist/v24.22.3/node-v24.22.3-linux-${platform}.tar.xz`,
      ]);
      await run("tar", [
        "-xJf",
        archive,
        "-C",
        stage,
        "--strip-components=1",
        `node-v24.22.3-linux-${platform}/bin/node`,
      ]);
      await rm(archive);
    }
    if (hash(await readFile(join(stage, "bin/node"))) !== expected)
      throw new Error("Node binary does not match Orca runtime pin");
    await chmod(join(stage, "bin/node"), 0o755);
    const runtimeRelative = `runtimes/node-${expected}/bin/node`;
    await mkdir(dirname(join(stage, runtimeRelative)), { recursive: true });
    await rename(join(stage, "bin/node"), join(stage, runtimeRelative));
    await cp(
      join(root, "bin/lib/computer-verify.mjs"),
      join(stage, "computer-verify.mjs"),
    );
    for (const file of [
      "computer-startup.mjs",
      "computer-prestart.mjs",
      "computer-provider.mjs",
    ])
      await cp(join(root, "bin/lib", file), join(stage, file));
    for (const file of ["computer-supervisor.mjs", "computer-home.mjs"])
      await cp(join(root, "bin/lib", file), join(stage, file));
    await writeFile(
      join(stage, "bin/orca"),
      '#!/bin/sh\nexec /opt/sdlc-orca/bin/node /opt/sdlc-orca/out/cli/index.js "$@"\n',
      { mode: 0o755 },
    );
    await run("docker", ["exec", P.container, "mkdir", "-p", "/opt/sdlc-orca"]);
    await run("docker", ["cp", `${stage}/.`, `${P.container}:/opt/sdlc-orca`]);
    // orcad's pinned runtime reference is relative to the SLOT'S PARENT.
    await run("docker", [
      "exec",
      P.container,
      "mkdir",
      "-p",
      `/opt/${dirname(runtimeRelative)}`,
    ]);
    await run("docker", [
      "exec",
      P.container,
      "mv",
      `/opt/sdlc-orca/${runtimeRelative}`,
      `/opt/${runtimeRelative}`,
    ]);
    const slotFiles = {
      ...manifest.commonSha256,
      ...manifest.targets[target].files,
      ".version": hash(versionText),
    };
    const files = {
      ...Object.fromEntries(
        Object.entries(slotFiles).map(([path, sha]) => [
          `sdlc-orca/${path}`,
          sha,
        ]),
      ),
      [runtimeRelative]: expected,
    };
    const verification = parseJson(
      await run(
        "docker",
        [
          "exec",
          "-i",
          "--user",
          "agent",
          P.container,
          "node",
          "/opt/sdlc-orca/computer-verify.mjs",
          "--report",
        ],
        JSON.stringify(files),
      ),
    );
    if (verification.issues.length)
      throw new Error(
        `Installed manifest mismatch: ${verification.issues.map((issue) => `${issue.path}:${issue.issue}`).join(", ")}`,
      );
    await run("docker", [
      "exec",
      P.container,
      "ln",
      "-sf",
      `/opt/${runtimeRelative}`,
      "/opt/sdlc-orca/bin/node",
    ]);
    await run("docker", [
      "exec",
      "--user",
      "agent",
      P.container,
      "/opt/sdlc-orca/bin/node",
      "/opt/sdlc-orca/orcad.js",
      "--version",
    ]);
    const prestart = parseJson(
      await run("docker", [
        "exec",
        P.container,
        "node",
        "/opt/sdlc-orca/computer-prestart.mjs",
        "--report",
      ]),
    );
    if (prestart.prestart !== "ready")
      throw new Error(`Prestart failed: ${prestart.firstError}`);
    await run("docker", [
      "exec",
      P.container,
      "sh",
      "-c",
      "set -eu; test -f /usr/local/bin/sdlc-entrypoint.base || cp /usr/local/bin/sdlc-entrypoint /usr/local/bin/sdlc-entrypoint.base; ln -sf /opt/sdlc-orca/bin/orca /usr/local/bin/orca; ln -sf /opt/sdlc-orca/bin/orca /usr/local/bin/orca-ide",
    ]);
    await run("docker", [
      "cp",
      join(root, "bin/lib/computer-entrypoint.sh"),
      `${P.container}:/usr/local/bin/sdlc-entrypoint`,
    ]);
    await run("docker", [
      "exec",
      P.container,
      "chmod",
      "755",
      "/usr/local/bin/sdlc-entrypoint",
    ]);
    if (P.kind === "keith") await installKeith(kin);
    else if (P.kind === "authtest") await installAuthtest(authtestEgressHosts(process.env));
    else
      // No host auth.json or extensions cross this boundary.
      await run("docker", [
        "exec",
        "--user",
        "agent",
        P.container,
        "node",
        "/opt/sdlc-orca/computer-provider.mjs",
      ]);
    await run("docker", ["update", "--restart", "unless-stopped", P.container]);
    state.installed = true;
    state.layoutVersion = 3;
    await save(state);
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

async function ready() {
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      const result = JSON.parse(
        await run("docker", [
          "exec",
          "--user",
          "agent",
          P.container,
          "cat",
          "/run/sdlc/computer-ready",
        ]),
      );
      if (result.type === "orca_server_ready") return result;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  let firstError;
  try {
    const sanitized = await run("docker", [
      "exec",
      P.container,
      "cat",
      "/var/log/sdlc-computer/server.stderr",
    ]);
    firstError = sanitized.split("\n").map(safeStartupError).find(Boolean);
  } catch {}
  throw new Error(
    `Computer readiness timed out: ${firstError || "no safe startup error title emitted"}`,
  );
}
export async function startBridge(state, profile = P, deps = {}) {
  const doFetch = deps.fetch ?? fetch;
  const doSpawn = deps.spawn ?? spawn;
  const sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const url = `http://127.0.0.1:${profile.controlPort}/health`;
  // Only this computer service owns the private PID receipt. Never kill a PID
  // merely because it is present in a stale file; use authenticated health.
  try {
    const response = await doFetch(url);
    if ((await response.text()) === state.id) return;
    throw new Error("Computer bridge port belongs to another service");
  } catch (error) {
    if (error.message === "Computer bridge port belongs to another service")
      throw error;
  }
  const child = doSpawn(
    process.execPath,
    [join(root, "bin/lib/computer-bridge.mjs"), state.id, root, profile.name],
    {
      detached: true,
      stdio: "ignore",
      env: { ...process.env, ORCA_CLI_COMMAND: orca },
    },
  );
  child.unref();
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      if ((await (await doFetch(url)).text()) === state.id) return;
    } catch {}
    await sleep(200);
  }
  throw new Error("Computer bridge failed to start");
}
// Lifecycle-owned scripts are re-synced on every restart so fixes reach an
// already-installed computer without a full runtime reinstall.
export async function syncScripts() {
  for (const file of [
    "computer-supervisor.mjs",
    "computer-home.mjs",
    "computer-startup.mjs",
  ])
    await run("docker", [
      "cp",
      join(root, "bin/lib", file),
      `${P.container}:/opt/sdlc-orca/${file}`,
    ]);
  await run("docker", [
    "cp",
    join(root, "bin/lib/computer-entrypoint.sh"),
    `${P.container}:/usr/local/bin/sdlc-entrypoint`,
  ]);
  await run("docker", [
    "exec",
    P.container,
    "chmod",
    "755",
    "/usr/local/bin/sdlc-entrypoint",
  ]);
}
export async function restart(state, deps = {}) {
  const profile = deps.profile ?? P;
  const exec = deps.run ?? run;
  const doInspect = deps.inspect ?? inspect;
  const doSync = deps.syncScripts ?? syncScripts;
  const doReady = deps.ready ?? ready;
  const doStartBridge = deps.startBridge ?? startBridge;
  await doInspect(state);
  await doSync();
  // The allowlist is re-written before restart so changes reach an existing container.
  if (profile.kind === "authtest")
    await writeAuthtestEgress(authtestEgressHosts(deps.env ?? process.env), exec, profile);
  if (profile.kind === "keith") {
    await writeKeithConfig(deps.kin, exec, profile);
    await syncKeithAuthGuard(exec, profile);
    await (deps.installKeithClaude ?? installKeithClaude)({ profile, exec });
  }
  await exec("docker", ["restart", profile.container]);
  if (deps.refresh) await deps.refresh(state);
  else await refresh(state);
  await doReady();
  await doStartBridge(state);
}
async function pair(state) {
  const value = await ready();
  if (!value.pairing?.url) throw new Error("No runtime pairing offer");
  // Pairing offer remains in memory/tmpfs, never console, proof or log.
  const result = parseJson(
    await run(orca, [
      "environment",
      "add",
      "--name",
      P.name,
      "--pairing-code",
      value.pairing.url,
      "--json",
    ]),
  );
  if (!result.ok) throw new Error("Orca computer pairing refused");
  state.paired = true;
  await save(state);
}

export function createAction(state, running) {
  if (!state.installed || state.layoutVersion !== 3) return "install";
  return running ? "keep" : "start";
}

const LIFECYCLE = ["create", "status", "restart", "destroy", "refresh", "prove"];
const KEITH_OPS = ["plan", "probe", "checks", "rollback"];
const USAGE =
  "Usage: bin/container-computer.mjs [--name sdlc-computer|keith-computer|authtest-computer] create [--resources PATH] [--node-binary PATH] | status | restart | refresh | prove | destroy | (keith-computer only) plan | probe | checks [--docker-exec] | rollback --host-confirmed [--dry-run]. keith-computer env: SDLC_KEITH_BOT_HOME, SDLC_KEITH_VAULT_ROOT required; SDLC_KEITH_RELAY_HOST optional (unset or none adds no host). " +
  usageForAuthtest();
// Host bind sources for keith-computer create, handed to the recipe via env (never argv).
let keithBinds = {};

async function keithOperation(operation, options, deps, kin) {
  const input = kin;
  if (operation === "plan") return planComputer(input);
  if (operation === "probe")
    return evaluateProbe(
      input,
      deps.observations ?? (await (await import("./lib/keith-host.mjs")).collectObservations(input)),
    );
  const host = await import("./lib/keith-host.mjs");
  if (operation === "checks")
    return runChecks(input, {
      execute: deps.execute ?? host.defaultExecute({ dockerExec: options["--docker-exec"] === true }),
      correlationId: deps.correlationId ?? (() => createHash("sha256").update(`${Date.now()}${process.pid}`).digest("hex").slice(0, 16)),
      now: deps.now ?? (() => new Date().toISOString()),
      cli: fileURLToPath(import.meta.url),
    });
  let stateId = input.stateId;
  if (!deps.input && !stateId)
    try {
      stateId = JSON.parse(await readFile(P.statePath, "utf8")).id;
    } catch {}
  return keithRollback(
    { ...input, stateId },
    {
      execute: deps.execute ?? host.defaultExecute(),
      insideContainer: deps.insideContainer ?? false,
    },
    { hostConfirmed: options["--host-confirmed"], dryRun: options["--dry-run"] },
  );
}

export async function main(args, deps = {}) {
  const [operation, ...flags] = args;
  if (![...LIFECYCLE, ...KEITH_OPS].includes(operation)) throw new Error(USAGE);
  const options = {};
  const valued = {
    create: ["--resources", "--node-binary", "--bot-home", "--vault-root"],
  }[operation] || [];
  const booleans = operation === "rollback" ? ["--host-confirmed", "--dry-run"]
    : operation === "checks" ? ["--docker-exec"] : [];
  while (flags.length) {
    const flag = flags.shift();
    if (booleans.includes(flag) && !options[flag]) {
      options[flag] = true;
      continue;
    }
    if (flag !== "--name" && !valued.includes(flag))
      throw new Error("Unknown, duplicate or missing computer option");
    const value = flags.shift();
    if (!value || options[flag])
      throw new Error("Unknown, duplicate or missing computer option");
    options[flag] = flag === "--name" ? value : resolve(value);
  }
  P = profileFor(options["--name"] || NAME);
  keithBinds = {};
  if (P.kind === "authtest") {
    // Disposable computer: no host binds and no keith-only operations, ever.
    if (
      KEITH_OPS.includes(operation) ||
      operation === "prove" ||
      options["--bot-home"] ||
      options["--vault-root"]
    )
      throw new Error(`Usage: ${usageForAuthtest()}`);
    authtestEgressHosts(process.env); // validate before any docker call
  }
  if (KEITH_OPS.includes(operation) && P.kind !== "keith") throw new Error(USAGE);
  if (P.kind === "keith" && operation === "prove")
    throw new Error(
      "Usage: keith-computer is proven with `probe` and `checks`, not the GLM `prove`",
    );
  let kin;
  if (P.kind === "keith" && (KEITH_OPS.includes(operation) || operation === "create")) {
    kin = deps.input ?? (await import("./lib/keith-host.mjs")).loadInput({
      ...process.env,
      ...(options["--bot-home"] ? { SDLC_KEITH_BOT_HOME: options["--bot-home"] } : {}),
      ...(options["--vault-root"] ? { SDLC_KEITH_VAULT_ROOT: options["--vault-root"] } : {}),
    });
    keithBinds = { SDLC_KEITH_BOT_HOME: kin.botHome, SDLC_KEITH_VAULT_ROOT: kin.vaultRoot };
  } else if (P.kind === "keith" && operation === "restart") {
    kin = deps.input ?? { relayHost: process.env.SDLC_KEITH_RELAY_HOST };
  }
  if (KEITH_OPS.includes(operation)) return keithOperation(operation, options, deps, kin);
  let state;
  try {
    state = JSON.parse(await readFile(P.statePath, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (operation === "destroy" && P.kind === "authtest") {
    // Only this container's own volumes, state dir, marker and watcher log; never another profile's.
    // Identity is checked by ownedVolumes (name + label) and by the recipe's own label-filtered
    // destroy, which refuses any container outside this instance.
    let volumes = [];
    if (state)
      try {
        volumes = ownedVolumes(parseJson(await run("docker", ["inspect", P.container]))[0], P);
      } catch {}
    if (state?.paired)
      await run(orca, ["environment", "rm", "--environment", P.name, "--json"]);
    try {
      await fetch(`http://127.0.0.1:${P.controlPort}/stop`, { method: "POST", body: state?.id ?? "" });
    } catch {}
    const result = await recipe(["destroy", "mac-docker"], { env: procEnv(), json: true });
    if (result.exitCode) throw new Error(result.errors.join("; "));
    await rm(markerPath(P.name), { force: true });
    await cleanupAuthtest({ profile: P, volumes, execute: run, remove: rm });
    return { name: P.name, removed: result.data.removed };
  }
  if (operation === "destroy") {
    if (!state) return { name: P.name, removed: 0 };
    await inspect(state);
    await rm(markerPath(P.name), { force: true });
    if (state.paired)
      await run(orca, ["environment", "rm", "--environment", P.name, "--json"]);
    try {
      await fetch(`http://127.0.0.1:${P.controlPort}/stop`, {
        method: "POST",
        body: state.id,
      });
    } catch {}
    const result = await recipe(["destroy", "mac-docker"], { env: procEnv(), json: true });
    if (result.exitCode) throw new Error(result.errors.join("; "));
    await rm(P.statePath);
    return { name: P.name, removed: result.data.removed };
  }
  if (!state && operation === "create") {
    if (P.kind === "keith" && !(await (await import("./lib/keith-host.mjs")).scanBotHome(kin.botHome)))
      throw new Error("Bot home credential scan failed; refusing to mount it");
    // Adopt only the explicitly assigned inherited recipe instance, matching its
    // recipe receipt and full hardening. No arbitrary containers are adopted.
    const receiptPath = join(
      process.env.XDG_CONFIG_HOME || join(homedir(), ".config"),
      "sdlc/ssh/instances",
      `${P.container}.json`,
    );
    let receipt;
    if (await exists(receiptPath))
      receipt = parseJson(await readFile(receiptPath, "utf8"));
    else {
      const result = await recipe(["create", "mac-docker"], {
        env: procEnv(),
        json: true,
      });
      if (result.exitCode) throw new Error(result.errors.join("; "));
      receipt = { id: result.data.userData.containerId };
    }
    state = {
      id: receipt.id,
      name: P.name,
      container: P.container,
      installed: false,
      paired: false,
    };
    await inspect(state);
    await save(state);
  }
  if (!state) throw new Error("Computer not created");
  await inspect(state);
  if (operation === "create") {
    const action = createAction(state, (await inspect(state)).State.Running);
    if (action === "install") {
      await install(
        state,
        options["--resources"] || "/Applications/Orca.app/Contents/Resources",
        options["--node-binary"],
        kin,
      );
      await restart(state, { kin });
    } else {
      if (action === "start") {
        await run("docker", ["start", P.container]);
        await refresh(state);
        await ready();
      }
      await startBridge(state);
    }
    await completeComputerCreate({
      state, pair, execute: run, cli: orca, name: P.name, container: P.container,
    });
  } else if (operation === "restart") await restart(state, { kin });
  else if (operation === "refresh") await refresh(state);
  const proof =
    operation === "prove"
      ? await proveComputer({
          state,
          name: P.name,
          container: P.container,
          root,
          cli: orca,
          execute: run,
          restart,
          inspect,
        })
      : undefined;
  const info = await inspect(state);
  // A successful remote read proves stored pairing, not merely container state.
  let pairedReachable = false;
  if (state.paired) {
    const response = parseJson(
      await run(orca, ["repo", "list", "--environment", P.name, "--json"]),
    );
    pairedReachable = response.ok === true;
    if (!pairedReachable)
      throw new Error("Stored computer pairing is not reachable");
  }
  let claudeCli;
  if (P.kind === "keith" && info.State.Running) {
    try {
      claudeCli = await readKeithClaudeStatus(P, { exec: run });
    } catch {
      claudeCli = { installed: false, detected: false, error: "claude status probe failed" };
    }
  }
  return {
    name: P.name,
    container: P.container,
    id: state.id,
    running: info.State.Running,
    restartPolicy: info.HostConfig.RestartPolicy.Name,
    pairedReachable,
    installed: state.installed,
    ...(claudeCli ? { claudeCli } : {}),
    ...(proof ? { proof } : {}),
  };
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main(process.argv.slice(2), {
    insideContainer: existsSync("/.dockerenv"),
  })
    .then((result) => {
      console.log(JSON.stringify(result));
      if (result?.exitCode) process.exitCode = result.exitCode;
    })
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
}
