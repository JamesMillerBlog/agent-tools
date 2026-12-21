#!/usr/bin/env node
// Host-only lifecycle. No shell commands with interpolated secrets; no host mounts.
import { spawn } from "node:child_process";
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
import { markerPath } from "./lib/computer-proof-marker.mjs";
import { artifactVersion, safeStartupError } from "./lib/computer-startup.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
export const NAME = "sdlc-computer";
export const CONTAINER = "orca-mac-docker-computer";
export const REPO = "JamesMillerBlog/agent-tools";
const stateDir = join(
  process.env.XDG_CONFIG_HOME || join(homedir(), ".config"),
  "sdlc/computer",
);
const statePath = join(stateDir, "state.json");
const orca =
  process.env.ORCA_CLI_COMMAND ||
  "/Applications/Orca.app/Contents/Resources/bin/orca";
const env = {
  ...process.env,
  ORCA_VM_INSTANCE_ID: "computer",
  SDLC_REPO: REPO,
};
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

export function validateComputer(info, expectedId) {
  const h = info.HostConfig || {};
  if (
    info.Name !== `/${CONTAINER}` ||
    info.Id !== expectedId ||
    info.Config?.Labels?.["dev.sdlc.recipe"] !== "mac-docker" ||
    info.Config?.Labels?.["dev.sdlc.instance"] !== "computer" ||
    info.Config?.Labels?.["dev.sdlc.repo"] !== REPO
  )
    throw new Error("Refusing computer identity mismatch");
  if (
    JSON.stringify(
      (h.CapAdd || []).map((cap) => cap.replace(/^CAP_/, "")).sort(),
    ) !== JSON.stringify([...CAP_ADD].sort()) ||
    h.Privileged ||
    h.NetworkMode === "host" ||
    info.Mounts?.some((m) => m.Type !== "tmpfs") ||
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
    parseJson(await run("docker", ["inspect", CONTAINER]))[0],
    state.id,
  );
}
async function save(state) {
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  await writeFile(`${statePath}.tmp`, JSON.stringify(state), { mode: 0o600 });
  await rename(`${statePath}.tmp`, statePath);
}
// refresh-token also renews the container attestation certificate (key regenerated if a restart
// cleared tmpfs). restart, create/start, refresh and prove all pass through here.
export async function refresh(state, deps = {}) {
  await (deps.inspect || inspect)(state);
  const result = await (deps.recipe || recipe)(["refresh-token", CONTAINER], {
    env,
    json: true,
  });
  // No data = the token refresh itself failed. With data the token is replaced and only the
  // attestation renewal failed: still restore runtime secrets, then fail loudly.
  if (result.exitCode && !result.data) throw new Error(result.errors.join("; "));
  await (deps.restore || restoreRuntimeSecrets)(CONTAINER, REPO, env);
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

async function install(state, resources, nodeBinary) {
  const arch = (await run("docker", ["exec", CONTAINER, "uname", "-m"])).trim();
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
    await run("docker", ["exec", CONTAINER, "mkdir", "-p", "/opt/sdlc-orca"]);
    await run("docker", ["cp", `${stage}/.`, `${CONTAINER}:/opt/sdlc-orca`]);
    // orcad's pinned runtime reference is relative to the SLOT'S PARENT.
    await run("docker", [
      "exec",
      CONTAINER,
      "mkdir",
      "-p",
      `/opt/${dirname(runtimeRelative)}`,
    ]);
    await run("docker", [
      "exec",
      CONTAINER,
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
          CONTAINER,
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
      CONTAINER,
      "ln",
      "-sf",
      `/opt/${runtimeRelative}`,
      "/opt/sdlc-orca/bin/node",
    ]);
    await run("docker", [
      "exec",
      "--user",
      "agent",
      CONTAINER,
      "/opt/sdlc-orca/bin/node",
      "/opt/sdlc-orca/orcad.js",
      "--version",
    ]);
    const prestart = parseJson(
      await run("docker", [
        "exec",
        CONTAINER,
        "node",
        "/opt/sdlc-orca/computer-prestart.mjs",
        "--report",
      ]),
    );
    if (prestart.prestart !== "ready")
      throw new Error(`Prestart failed: ${prestart.firstError}`);
    await run("docker", [
      "exec",
      CONTAINER,
      "sh",
      "-c",
      "set -eu; test -f /usr/local/bin/sdlc-entrypoint.base || cp /usr/local/bin/sdlc-entrypoint /usr/local/bin/sdlc-entrypoint.base; ln -sf /opt/sdlc-orca/bin/orca /usr/local/bin/orca; ln -sf /opt/sdlc-orca/bin/orca /usr/local/bin/orca-ide",
    ]);
    await run("docker", [
      "cp",
      join(root, "bin/lib/computer-entrypoint.sh"),
      `${CONTAINER}:/usr/local/bin/sdlc-entrypoint`,
    ]);
    await run("docker", [
      "exec",
      CONTAINER,
      "chmod",
      "755",
      "/usr/local/bin/sdlc-entrypoint",
    ]);
    // No host auth.json or extensions cross this boundary.
    await run("docker", [
      "exec",
      "--user",
      "agent",
      CONTAINER,
      "node",
      "/opt/sdlc-orca/computer-provider.mjs",
    ]);
    await run("docker", ["update", "--restart", "unless-stopped", CONTAINER]);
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
          CONTAINER,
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
      CONTAINER,
      "cat",
      "/var/log/sdlc-computer/server.stderr",
    ]);
    firstError = sanitized.split("\n").map(safeStartupError).find(Boolean);
  } catch {}
  throw new Error(
    `Computer readiness timed out: ${firstError || "no safe startup error title emitted"}`,
  );
}
async function startBridge(state) {
  // Only this computer service owns the private PID receipt. Never kill a PID
  // merely because it is present in a stale file; use authenticated health.
  try {
    const response = await fetch("http://127.0.0.1:17679/health");
    if ((await response.text()) === state.id) return;
    throw new Error("Computer bridge port belongs to another service");
  } catch (error) {
    if (error.message === "Computer bridge port belongs to another service")
      throw error;
  }
  const child = spawn(
    process.execPath,
    [join(root, "bin/lib/computer-bridge.mjs"), state.id, root],
    {
      detached: true,
      stdio: "ignore",
      env: { ...process.env, ORCA_CLI_COMMAND: orca },
    },
  );
  child.unref();
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      if (
        (await (await fetch("http://127.0.0.1:17679/health")).text()) ===
        state.id
      )
        return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error("Computer bridge failed to start");
}
// Lifecycle-owned scripts are re-synced on every restart so fixes reach an
// already-installed computer without a full runtime reinstall.
export async function syncScripts() {
  for (const file of ["computer-supervisor.mjs", "computer-home.mjs"])
    await run("docker", [
      "cp",
      join(root, "bin/lib", file),
      `${CONTAINER}:/opt/sdlc-orca/${file}`,
    ]);
  await run("docker", [
    "cp",
    join(root, "bin/lib/computer-entrypoint.sh"),
    `${CONTAINER}:/usr/local/bin/sdlc-entrypoint`,
  ]);
  await run("docker", [
    "exec",
    CONTAINER,
    "chmod",
    "755",
    "/usr/local/bin/sdlc-entrypoint",
  ]);
}
async function restart(state) {
  await inspect(state);
  await syncScripts();
  await run("docker", ["restart", CONTAINER]);
  await refresh(state);
  await ready();
  await startBridge(state);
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
      NAME,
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

export async function main(args) {
  const [operation, ...flags] = args;
  if (
    !["create", "status", "restart", "destroy", "refresh", "prove"].includes(
      operation,
    )
  )
    throw new Error(
      "Usage: bin/container-computer.mjs create [--resources PATH] [--node-binary PATH] | status | restart | refresh | prove | destroy",
    );
  const options = {};
  while (flags.length) {
    const flag = flags.shift();
    const value = flags.shift();
    if (
      operation !== "create" ||
      !["--resources", "--node-binary"].includes(flag) ||
      !value ||
      options[flag]
    )
      throw new Error("Unknown, duplicate or missing computer option");
    options[flag] = resolve(value);
  }
  let state;
  try {
    state = JSON.parse(await readFile(statePath, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (operation === "destroy") {
    if (!state) return { name: NAME, removed: 0 };
    await inspect(state);
    await rm(markerPath(NAME), { force: true });
    if (state.paired)
      await run(orca, ["environment", "rm", "--environment", NAME, "--json"]);
    try {
      await fetch("http://127.0.0.1:17679/stop", {
        method: "POST",
        body: state.id,
      });
    } catch {}
    const result = await recipe(["destroy", "mac-docker"], { env, json: true });
    if (result.exitCode) throw new Error(result.errors.join("; "));
    await rm(statePath);
    return { name: NAME, removed: result.data.removed };
  }
  if (!state && operation === "create") {
    // Adopt only the explicitly assigned inherited recipe instance, matching its
    // recipe receipt and full hardening. No arbitrary containers are adopted.
    const receiptPath = join(
      env.XDG_CONFIG_HOME || join(homedir(), ".config"),
      "sdlc/ssh/instances",
      `${CONTAINER}.json`,
    );
    let receipt;
    if (await exists(receiptPath))
      receipt = parseJson(await readFile(receiptPath, "utf8"));
    else {
      const result = await recipe(["create", "mac-docker"], {
        env,
        json: true,
      });
      if (result.exitCode) throw new Error(result.errors.join("; "));
      receipt = { id: result.data.userData.containerId };
    }
    state = {
      id: receipt.id,
      name: NAME,
      container: CONTAINER,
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
      );
      await restart(state);
    } else {
      if (action === "start") {
        await run("docker", ["start", CONTAINER]);
        await refresh(state);
        await ready();
      }
      await startBridge(state);
    }
    if (!state.paired) await pair(state);
    await run("docker", [
      "exec",
      "--user",
      "agent",
      CONTAINER,
      "sh",
      "-c",
      "test -d /work/blog/.git || git clone https://github.com/JamesMillerBlog/blog.git /work/blog",
    ]);
    for (const path of ["/work/agent-tools", "/work/blog"]) {
      const result = parseJson(
        await run(orca, [
          "repo",
          "add",
          "--environment",
          NAME,
          "--path",
          path,
          "--json",
        ]),
      );
      if (!result.ok) throw new Error("Remote repo registration refused");
    }
  } else if (operation === "restart") await restart(state);
  else if (operation === "refresh") await refresh(state);
  const proof =
    operation === "prove"
      ? await proveComputer({
          state,
          name: NAME,
          container: CONTAINER,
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
      await run(orca, ["repo", "list", "--environment", NAME, "--json"]),
    );
    pairedReachable = response.ok === true;
    if (!pairedReachable)
      throw new Error("Stored computer pairing is not reachable");
  }
  return {
    name: NAME,
    container: CONTAINER,
    id: state.id,
    running: info.State.Running,
    restartPolicy: info.HostConfig.RestartPolicy.Name,
    pairedReachable,
    installed: state.installed,
    ...(proof ? { proof } : {}),
  };
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main(process.argv.slice(2))
    .then((result) => console.log(JSON.stringify(result)))
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
}
