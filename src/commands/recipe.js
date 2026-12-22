// @ts-check
import { provisionAttestation, renewAttestation } from "../lib/attest-host.js";
import { provisionContractProofContext } from "../../bin/provision-proof-context.mjs";
import { TICKET } from "../lib/proof-contract.js";
import { watchToken } from "../lib/refresh-watch.js";
import { spawn } from "node:child_process";
import {
  mkdir,
  readFile,
  rename,
  rm,
  rmdir,
  writeFile,
  chmod,
} from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { mintInstallationToken } from "./token.js";
import { denylistPath, loadDenylist } from "../lib/privacy.js";

const LABEL = "dev.sdlc.recipe";
const ROOT = new URL("../../", import.meta.url);

class RecipeError extends Error {
  constructor(message, exitCode = 1) {
    super(message);
    this.exitCode = exitCode;
  }
}

/** Run without a shell; child errors/output may contain secrets, so never echo them. */
export function runProcess(command, args, input = "") {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"] });
    let output = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      output += chunk;
    });
    child.stderr.resume();
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new RecipeError(`${command} timed out`));
    }, 600_000);
    timer.unref();
    child.on("error", () => {
      clearTimeout(timer);
      reject(new RecipeError(`${command} could not start`));
    });
    child.stdin.on("error", () => {});
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(output);
      else
        reject(
          new RecipeError(`${command} failed; no subprocess output printed`),
        );
    });
    child.stdin.end(input);
  });
}

export function containerName(instance) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,100}$/.test(instance || "")) {
    throw new RecipeError(
      "ORCA_VM_INSTANCE_ID must be a safe nonempty instance identifier",
      2,
    );
  }
  return `orca-mac-docker-${instance}`;
}

export function repository(value) {
  const match =
    /^(?:https:\/\/github\.com\/)?([A-Za-z0-9][A-Za-z0-9-]*)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/.exec(
      value || "",
    );
  if (!match || [".", ".."].includes(match[2]))
    throw new RecipeError(
      "Repository must be owner/repo or credential-free GitHub HTTPS URL",
      2,
    );
  return `${match[1]}/${match[2]}`;
}

/** Docker's default seccomp profile, vendored: some daemons (Docker Desktop
 * here) report seccomp=unconfined, so the default is applied explicitly. */
export const SECCOMP_PROFILE = fileURLToPath(
  new URL("recipes/mac-docker/seccomp-default.json", ROOT),
);
/** Only what the root entrypoint/sshd need. Agent sessions end with CapEff=0. */
export const CAP_ADD = [
  "CHOWN",
  "DAC_OVERRIDE",
  "FOWNER",
  "KILL",
  "NET_ADMIN",
  "SETGID",
  "SETPCAP",
  "SETUID",
  "SYS_CHROOT",
];
export const PIDS_LIMIT = "1024";
export const MEMORY_LIMIT = "4g";

/** Only public SSH key is in container env; credentials never enter docker argv. */
/** Exact host binds, only for the keith-computer instance and only when both host paths are
 * supplied. Anything else keeps the zero-bind rule. Returns [] for every other instance. */
const KEITH_INSTANCE = "keith-computer";
export const KEITH_VAULT_TARGET = "/vault/agentic-sdlc";
export const KEITH_BOT_HOME_TARGET = "/home/agent/bot-home";
export function keithMounts(env) {
  if (env.ORCA_VM_INSTANCE_ID !== "keith-computer") return [];
  const { SDLC_KEITH_VAULT_ROOT: vault, SDLC_KEITH_BOT_HOME: bot } = env;
  if (!vault || !bot) return [];
  for (const path of [vault, bot])
    if (!path.startsWith("/") || /[,"\n\r\0]/.test(path) || path.split("/").includes(".."))
      throw new RecipeError("Unsafe keith-computer bind path", 2);
  return [
    {
      source: `${vault.replace(/\/+$/, "")}/Projects/agentic-sdlc`,
      target: KEITH_VAULT_TARGET,
      readonly: true,
    },
    { source: bot.replace(/\/+$/, ""), target: KEITH_BOT_HOME_TARGET, readonly: false },
  ];
}

/** What credentials an instance receives, matched by exact instance name. keith-computer gets no
 * provider key; authtest-computer (disposable, JAM-349) gets neither a provider key nor the git
 * credential helper. It still receives the app token that create needs to clone. */
export function credentialPlan(instance) {
  return {
    providerKey: instance !== KEITH_INSTANCE && instance !== "authtest-computer",
    gitHelper: instance !== "authtest-computer",
  };
}

export function dockerRunArgs({ name, instance, repo, image, publicKey, mounts = [] }) {
  return [
    "run",
    "-d",
    "--name",
    name,
    "--cap-drop",
    "ALL",
    ...CAP_ADD.flatMap((cap) => ["--cap-add", cap]),
    "--security-opt",
    "no-new-privileges",
    "--security-opt",
    `seccomp=${SECCOMP_PROFILE}`,
    "--pids-limit",
    PIDS_LIMIT,
    "--memory",
    MEMORY_LIMIT,
    "--memory-swap",
    MEMORY_LIMIT,
    "--label",
    `${LABEL}=mac-docker`,
    "--label",
    `dev.sdlc.instance=${instance}`,
    "--label",
    `dev.sdlc.repo=${repo}`,
    "-p",
    "127.0.0.1::22",
    "--tmpfs",
    "/run/sdlc:rw,noexec,nosuid,size=1m,mode=0700",
    ...mounts.flatMap((m) => [
      "--mount",
      `type=bind,source=${m.source},target=${m.target}${m.readonly ? ",readonly,bind-recursive=readonly,bind-propagation=rprivate" : ""}`,
    ]),
    "-e",
    `ORCA_SSH_PUBLIC_KEY=${publicKey}`,
    "-e",
    "SDLC_EGRESS=enforce",
    "-e",
    "SDLC_PRIVATE_TERMS=/run/sdlc/private-terms",
    image,
  ];
}

/** Atomically replace a secret using stdin, never argv or env. */
export const SECRET_WRITE =
  'set -eu; umask 077; test "$(stat -f -c %T /run/sdlc)" = tmpfs; chown agent:agent /run/sdlc; chmod 700 /run/sdlc; t=$(mktemp /run/sdlc/.secret.XXXXXX); trap \'rm -f "$t"\' EXIT; cat >"$t"; test -s "$t"; chmod 600 "$t"; chown agent:agent "$t"; mv -f "$t" "/run/sdlc/$1"';

// No token literals: temporary askpass and permanent helper read the tmpfs file.
const ASKPASS =
  '#!/bin/sh\ncase "$1" in *Username*) printf "%s\\n" x-access-token;; *) cat /run/sdlc/token;; esac\n';
const HELPER =
  '#!/bin/sh\n[ "$1" = get ] || exit 0\nprotocol= host= path=\nwhile IFS="=" read -r key value; do case "$key" in protocol) protocol=$value;; host) host=$value;; path) path=$value;; esac; done\n[ "$protocol" = https ] && [ "$host" = github.com ] || exit 0\nrepo=$(cat /run/sdlc/repo)\n[ "$path" = "$repo" ] || [ "$path" = "$repo.git" ] || exit 0\nprintf "username=x-access-token\\npassword="\ncat /run/sdlc/token\nprintf "\\n"\n';

async function atomicJson(path, value) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${randomBytes(8).toString("hex")}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(value)}\n`, {
      mode: 0o600,
      flag: "wx",
    });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

/** Serialize recipe writers across processes; never steal a potentially live lock. */
export async function updateKnownHosts(path, endpoint, key, remove = false) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const lock = `${path}.sdlc-lock`;
  let acquired = false;
  for (let attempt = 0; attempt < 200; attempt++) {
    try {
      await mkdir(lock, { mode: 0o700 });
      acquired = true;
      break;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
  if (!acquired)
    throw new RecipeError(
      "known_hosts recipe lock busy; verify no recipe runs before removing stale lock",
    );
  try {
    await rewriteKnownHosts(path, endpoint, key, remove);
  } finally {
    await rmdir(lock);
  }
}

/** Preserve all unrelated host entries. Only trust keys obtained through Docker. */
async function rewriteKnownHosts(path, endpoint, key, remove) {
  let text = "";
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const lines = text.split("\n").filter(Boolean);
  const result = [];
  for (const line of lines) {
    const fields = line.split(/\s+/);
    const hosts = fields[0].split(",");
    if (
      !hosts.includes(endpoint) ||
      (remove && `${fields[1]} ${fields[2]}` !== key)
    )
      result.push(line);
    else {
      const remaining = hosts.filter((host) => host !== endpoint);
      if (remaining.length)
        result.push([remaining.join(","), ...fields.slice(1)].join(" "));
    }
  }
  if (!remove) result.push(`${endpoint} ${key}`);
  // Atomic replacement prevents partial trust files if a writer is interrupted.
  const temporary = `${path}.${randomBytes(8).toString("hex")}.tmp`;
  try {
    await writeFile(temporary, `${result.join("\n")}\n`, {
      mode: 0o600,
      flag: "wx",
    });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function imageReference(env) {
  if (env.SDLC_IMAGE) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_./:@-]*$/.test(env.SDLC_IMAGE))
      throw new RecipeError("Invalid SDLC_IMAGE", 2);
    return env.SDLC_IMAGE;
  }
  const lock = await readFile(new URL("image.lock", ROOT), "utf8");
  const digest = lock.match(/^digest:\s*(sha256:[a-f0-9]{64})\s*$/m)?.[1];
  if (!digest)
    throw new RecipeError(
      "image.lock has no published digest; build image and explicitly set SDLC_IMAGE=sdlc-local for local proof",
    );
  return `ghcr.io/jamesmillerblog/agent-tools/sdlc@${digest}`;
}

function settings(env) {
  const instance = env.ORCA_VM_INSTANCE_ID;
  const name = containerName(instance);
  const home = env.HOME || homedir();
  const sshDir = join(env.XDG_CONFIG_HOME || join(home, ".config"), "sdlc/ssh");
  return {
    instance,
    name,
    home,
    sshDir,
    identity: join(sshDir, "id_ed25519"),
    knownHosts: join(home, ".ssh/known_hosts"),
    statePath: join(sshDir, "instances", `${name}.json`),
  };
}

function parseDockerJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    throw new RecipeError("Docker returned invalid JSON");
  }
}

async function inspectOwned(id, config, execute) {
  const info = parseDockerJson(await execute("docker", ["inspect", id]))[0];
  if (
    info?.Config?.Labels?.[LABEL] !== "mac-docker" ||
    info.Config.Labels["dev.sdlc.instance"] !== config.instance ||
    info.Name !== `/${config.name}`
  )
    throw new RecipeError("Refusing container outside this recipe instance");
  return info;
}

/** Install credential-command config, never a credential or environment value. */
export async function configureAgentProvider(id, execute = runProcess) {
  if (!/^[a-f0-9]{64}$/.test(id))
    throw new RecipeError("Invalid provider container identity");
  const script = await readFile(
    new URL("bin/lib/computer-provider.mjs", ROOT),
    "utf8",
  );
  await execute(
    "docker",
    ["exec", "-i", "--user", "agent", id, "node", "--input-type=module"],
    `${script}\nawait configureProvider('/home/agent/.pi/agent/models.json');\nawait removeLegacyShellExport('/home/agent/.bashrc');\n`,
  );
}

async function create(env, dependencies, stderr) {
  const config = settings(env);
  const repo = repository(
    env.SDLC_REPO || env.ORCA_REPO_URL || "JamesMillerBlog/agent-tools",
  );
  const ref = env.SDLC_REPO_REF || env.ORCA_REPO_REF || "";
  if (ref && (ref.startsWith("-") || /[\s\x00-\x1f]/.test(ref)))
    throw new RecipeError("Invalid repository ref", 2);
  const publicOnly = env.SDLC_PUBLIC_CLONE === "1";
  // Public proof is deliberately limited, never an alternate private-repo auth path.
  if (publicOnly && repo !== "JamesMillerBlog/blog")
    throw new RecipeError(
      "Public proof mode is limited to JamesMillerBlog/blog",
      2,
    );
  const execute = dependencies.processRunner || runProcess;
  const image = await imageReference(env);
  await execute("docker", ["info", "--format", "{{.ServerVersion}}"]);
  let imageConfig;
  try {
    imageConfig = await execute("docker", [
      "image",
      "inspect",
      image,
      "--format",
      "{{json .Config.Entrypoint}}",
    ]);
  } catch (error) {
    if (env.SDLC_IMAGE) throw error;
    await execute("docker", ["pull", image]);
    imageConfig = await execute("docker", [
      "image",
      "inspect",
      image,
      "--format",
      "{{json .Config.Entrypoint}}",
    ]);
  }
  const entrypoint = parseDockerJson(imageConfig);
  if (JSON.stringify(entrypoint) !== '["/usr/local/bin/sdlc-entrypoint"]')
    throw new RecipeError("Image must use sdlc-entrypoint");
  let token;
  let opencode;
  let privateTerms;
  const plan = credentialPlan(config.instance);
  const noProviderKey = !plan.providerKey;
  if (!publicOnly) {
    // Validate permissions/content before minting credentials. Never log contents.
    await loadDenylist(env);
    privateTerms = await readFile(denylistPath(env), "utf8");
    token = await (dependencies.mint || mintInstallationToken)(repo, { env });
    // keith-computer is never given the OpenCode/GLM key: its only credential is the app token.
    if (!noProviderKey) {
      opencode = (
        await execute("/usr/bin/security", [
          "find-generic-password",
          "-s",
          "sdlc-opencode-api-key",
          "-w",
        ])
      ).trim();
      if (!opencode) throw new RecipeError("OpenCode key missing from Keychain");
    }
  }
  await mkdir(config.sshDir, { recursive: true, mode: 0o700 });
  try {
    await readFile(config.identity);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    await execute("ssh-keygen", [
      "-q",
      "-t",
      "ed25519",
      "-N",
      "",
      "-f",
      config.identity,
    ]);
  }
  await chmod(config.identity, 0o600);
  const publicKey = (await execute("ssh-keygen", ["-y", "-f", config.identity]))
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .join(" ");
  if (!/^ssh-ed25519 [A-Za-z0-9+/=]+$/.test(publicKey))
    throw new RecipeError("Invalid machine SSH public key");
  const projectRoot = `/work/${repo.split("/")[1]}`;
  const mounts = keithMounts(env);
  let id;
  let state;
  try {
    stderr("Starting isolated Mac Docker container\n");
    id = (
      await execute(
        "docker",
        dockerRunArgs({ ...config, repo, image, publicKey, mounts }),
      )
    ).trim();
    if (!/^[a-f0-9]{64}$/.test(id))
      throw new RecipeError("Docker did not return a container ID");
    const info = await inspectOwned(id, config, execute);
    if (
      info.Mounts.filter((mount) => mount.Type === "bind").length !== mounts.length ||
      info.Mounts.some(
        (mount) =>
          mount.Type === "bind" &&
          !mounts.some(
            (m) =>
              m.source === mount.Source &&
              m.target === mount.Destination &&
              m.readonly === (mount.RW === false),
          ),
      ) ||
      !(
        info.HostConfig?.Tmpfs?.["/run/sdlc"] ||
        info.Mounts.some(
          (mount) =>
            mount.Type === "tmpfs" && mount.Destination === "/run/sdlc",
        )
      )
    )
      throw new RecipeError("Expected tmpfs and zero host bind mounts");
    const host = info.HostConfig || {};
    if (
      host.Privileged ||
      !host.CapDrop?.includes("ALL") ||
      !host.SecurityOpt?.includes("no-new-privileges") ||
      host.SecurityOpt.some((opt) => /^seccomp[=:]unconfined$/.test(opt)) ||
      !host.PidsLimit ||
      !host.Memory
    )
      throw new RecipeError("Container is not least-privilege hardened");
    const ports = info.NetworkSettings.Ports["22/tcp"];
    if (ports?.length !== 1 || ports[0].HostIp !== "127.0.0.1")
      throw new RecipeError("SSH must be published on IPv4 localhost only");
    const port = Number(ports[0].HostPort);
    let hostKey;
    for (let attempt = 0; attempt < 60; attempt++) {
      try {
        hostKey = (
          await execute("docker", [
            "exec",
            id,
            "cat",
            "/etc/ssh/ssh_host_ed25519_key.pub",
          ])
        )
          .trim()
          .split(/\s+/)
          .slice(0, 2)
          .join(" ");
        if (/^ssh-ed25519 [A-Za-z0-9+/=]+$/.test(hostKey)) break;
      } catch {}
      await (
        dependencies.delay ||
        ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
      )(500);
    }
    if (!hostKey || !/^ssh-ed25519 [A-Za-z0-9+/=]+$/.test(hostKey))
      throw new RecipeError("Container SSH host key unavailable");
    state = { id, repo, port, hostKey, endpoint: `[127.0.0.1]:${port}` };
    // Fail closed: image must have applied the egress policy (needs image
    // built from this repo; an older image.lock digest lacks it).
    await execute("docker", [
      "exec",
      id,
      "test",
      "-f",
      "/run/sdlc-egress-enforced",
    ]).catch(() => {
      throw new RecipeError("Egress policy not enforced; image too old");
    });
    await atomicJson(config.statePath, state);
    await updateKnownHosts(config.knownHosts, state.endpoint, hostKey);
    await execute("docker", [
      "exec",
      id,
      "sh",
      "-c",
      'set -eu; test "$(stat -f -c %T /run/sdlc)" = tmpfs; chown agent:agent /run/sdlc; chmod 700 /run/sdlc',
    ]);
    if (token) {
      await execute(
        "docker",
        [
          "exec",
          "-i",
          id,
          "sh",
          "-c",
          SECRET_WRITE,
          "write-secret",
          "private-terms",
        ],
        privateTerms,
      );
      await execute(
        "docker",
        ["exec", "-i", id, "sh", "-c", SECRET_WRITE, "write-secret", "token"],
        token.token,
      );
      if (!noProviderKey)
        await execute(
          "docker",
          [
            "exec",
            "-i",
            id,
            "sh",
            "-c",
            SECRET_WRITE,
            "write-secret",
            "opencode-api-key",
          ],
          opencode,
        );
      await execute(
        "docker",
        [
          "exec",
          "-i",
          "--user",
          "agent",
          id,
          "sh",
          "-c",
          "umask 077; cat > /run/sdlc/repo",
        ],
        repo,
      );
      await execute(
        "docker",
        [
          "exec",
          "-i",
          "--user",
          "agent",
          id,
          "sh",
          "-c",
          "umask 077; cat > /run/sdlc/askpass; chmod 700 /run/sdlc/askpass",
        ],
        ASKPASS,
      );
      // tmpfs is noexec, so invoke helper explicitly with sh.
      if (plan.gitHelper) {
        await execute(
          "docker",
          [
            "exec",
            "-i",
            "--user",
            "agent",
            id,
            "sh",
            "-c",
            "umask 077; cat > /run/sdlc/git-credential",
          ],
          HELPER,
        );
        await execute("docker", [
          "exec",
          "--user",
          "agent",
          id,
          "git",
          "config",
          "--global",
          "credential.useHttpPath",
          "true",
        ]);
        await execute("docker", [
          "exec",
          "--user",
          "agent",
          id,
          "git",
          "config",
          "--global",
          "credential.helper",
          "!sh /run/sdlc/git-credential",
        ]);
      }
      // Container-made PRs carry an attestation: ephemeral key made in the container, certified by
      // the host-held CA. No CA key: warn and continue; the gate fails this container's PRs.
      const attestation = await provisionAttestation({ execute, id, repo, secretWrite: SECRET_WRITE });
      if (!attestation.issued) stderr(`attestation: ${attestation.reason}\n`);
    }
    const clone = ["exec", "--user", "agent", "-e", "GIT_TERMINAL_PROMPT=0"];
    // A temporary executable wrapper outside noexec tmpfs contains no secrets.
    if (token) {
      await execute("docker", [
        "exec",
        "--user",
        "agent",
        id,
        "sh",
        "-c",
        "umask 077; printf '#!/bin/sh\nexec sh /run/sdlc/askpass \"$@\"\n' > /home/agent/.sdlc-askpass; chmod 700 /home/agent/.sdlc-askpass",
      ]);
      clone.push("-e", "GIT_ASKPASS=/home/agent/.sdlc-askpass");
    }
    clone.push(
      id,
      "git",
      "clone",
      ...(ref ? ["--branch", ref] : []),
      "--",
      `https://github.com/${repo}.git`,
      projectRoot,
    );
    await execute("docker", clone);
    await execute("docker", [
      "exec",
      "--user",
      "agent",
      id,
      "sh",
      "-c",
      "rm -f /run/sdlc/askpass /home/agent/.sdlc-askpass",
    ]);
    if (env.SDLC_TICKET !== undefined) {
      if (!TICKET.test(env.SDLC_TICKET))
        throw new RecipeError("Invalid SDLC_TICKET", 2);
      const refTicket = /(?:^|\/)(JAM-\d+)(?:\/|$)/i.exec(ref)?.[1]?.toUpperCase();
      if (refTicket && refTicket !== env.SDLC_TICKET)
        throw new RecipeError(
          `SDLC_TICKET (${env.SDLC_TICKET}) does not match ref branch ticket (${refTicket})`,
          2,
        );
      if (publicOnly || !token)
        throw new RecipeError(
          "Contract proof provisioning requires authenticated app token",
          2,
        );
      let digest = /@(sha256:[a-f0-9]{64})$/.exec(image)?.[1] ?? "";
      if (!digest) {
        const repoDigests = parseDockerJson(
          await execute("docker", [
            "image",
            "inspect",
            image,
            "--format",
            "{{json .RepoDigests}}",
          ]),
        );
        const match = Array.isArray(repoDigests)
          ? repoDigests
              .map((entry) => /@(sha256:[a-f0-9]{64})$/.exec(String(entry))?.[1])
              .find(Boolean)
          : undefined;
        if (!match)
          throw new RecipeError(
            "Contract proof provisioning requires an image with a sha256 digest",
          );
        digest = match;
      }
      const provisionEnv = { ...env };
      delete provisionEnv.ORCA_CLI_COMMAND;
      await (
        dependencies.provisionContractProofContext ||
        provisionContractProofContext
      )({
        id,
        repo,
        ticket: env.SDLC_TICKET,
        image: digest,
        githubToken: token.token,
        env: provisionEnv,
        execute: (/** @type {string[]} */ args, /** @type {string} */ bytes) =>
          execute("docker", args, bytes),
      });
    }
    if (token && !noProviderKey) await configureAgentProvider(id, execute);
    await execute("ssh", [
      "-o",
      "BatchMode=yes",
      "-o",
      "StrictHostKeyChecking=yes",
      "-o",
      "IdentitiesOnly=yes",
      "-o",
      "ConnectTimeout=10",
      "-i",
      config.identity,
      "-p",
      String(port),
      "agent@127.0.0.1",
      `test -d '${projectRoot}/.git' && command -v pi >/dev/null`,
    ]);
    if (token) startWatcher(config.name, env, dependencies);
    return {
      schemaVersion: 1,
      connection: {
        type: "ssh",
        projectRoot,
        target: {
          label: `mac-docker-${config.instance}`,
          host: "127.0.0.1",
          port,
          username: "agent",
          identityFile: config.identity,
          identitiesOnly: true,
        },
      },
      userData: {
        containerId: id,
        instanceId: config.instance,
        repo,
        publicClone: publicOnly,
      },
    };
  } catch (error) {
    if (id && /^[a-f0-9]{64}$/.test(id)) {
      try {
        await inspectOwned(id, config, execute);
        await execute("docker", ["rm", "-f", id]);
        if (state)
          await updateKnownHosts(
            config.knownHosts,
            state.endpoint,
            state.hostKey,
            true,
          );
        await rm(config.statePath, { force: true });
      } catch {
        throw new RecipeError(
          "Recipe failed and cleanup failed; inspect this instance container before retrying",
        );
      }
    }
    throw error;
  }
}

async function destroy(env, dependencies) {
  const config = settings(env);
  const execute = dependencies.processRunner || runProcess;
  let state;
  try {
    state = JSON.parse(await readFile(config.statePath, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  // A killed create may not have saved state. Label-filtered lookup handles that.
  const ids = (
    await execute("docker", [
      "ps",
      "-aq",
      "--no-trunc",
      "--filter",
      `label=${LABEL}=mac-docker`,
      "--filter",
      `label=dev.sdlc.instance=${config.instance}`,
    ])
  )
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  for (const id of ids) {
    if (state && id !== state.id)
      throw new RecipeError(
        "Container ID changed; refusing stale instance cleanup",
      );
    await inspectOwned(id, config, execute);
    await execute("docker", ["rm", "-f", id]);
  }
  if (state)
    await updateKnownHosts(
      config.knownHosts,
      state.endpoint,
      state.hostKey,
      true,
    );
  await rm(config.statePath, { force: true });
  return { destroyed: config.name, removed: ids.length };
}

async function refresh(container, env, dependencies, { force = false } = {}) {
  if (
    !/^orca-mac-docker-[A-Za-z0-9][A-Za-z0-9_.-]{0,100}$/.test(container || "")
  )
    throw new RecipeError("refresh-token requires a recipe container name", 2);
  const config = settings({
    ...env,
    ORCA_VM_INSTANCE_ID: container.slice("orca-mac-docker-".length),
  });
  const execute = dependencies.processRunner || runProcess;
  const state = parseDockerJson(await readFile(config.statePath, "utf8"));
  const info = await inspectOwned(state.id, config, execute);
  const repo = repository(info.Config.Labels["dev.sdlc.repo"]);
  if (repo !== state.repo)
    throw new RecipeError("Repository label does not match instance state");
  const result = await (dependencies.mint || mintInstallationToken)(repo, {
    env,
  });
  await execute(
    "docker",
    ["exec", "-i", state.id, "sh", "-c", SECRET_WRITE, "write-secret", "token"],
    result.token,
  );
  // Token is already replaced. Attestation renewal never undoes or blocks it; a failure is reported.
  const attestation = await renewAttestation({ execute, id: state.id, repo, secretWrite: SECRET_WRITE, force, now: (dependencies.certNow || Date.now)() });
  return { container, repo, token_expires_at: result.token_expires_at, attestation };
}

/** Restore volatile non-token recipe inputs after a computer restart.
 * Token minting remains exclusively in recipe refresh-token. Never print inputs.
 */
export async function restoreRuntimeSecrets(
  container,
  repo,
  env = process.env,
  dependencies = {},
) {
  const execute = dependencies.processRunner || runProcess;
  const config = settings({
    ...env,
    ORCA_VM_INSTANCE_ID: container.replace(/^orca-mac-docker-/, ""),
  });
  const state = parseDockerJson(await readFile(config.statePath, "utf8"));
  const info = await inspectOwned(state.id, config, execute);
  if (
    repository(repo) !== state.repo ||
    info.Config.Labels["dev.sdlc.repo"] !== repo
  )
    throw new RecipeError("Repository does not match computer recipe state");
  await (dependencies.loadDenylist || loadDenylist)(env);
  const terms = await (dependencies.readTerms || readFile)(
    denylistPath(env),
    "utf8",
  );
  const restorePlan = credentialPlan(config.instance);
  const noProviderKey = !restorePlan.providerKey;
  const key = noProviderKey
    ? undefined
    : (
        await execute("/usr/bin/security", [
          "find-generic-password",
          "-s",
          "sdlc-opencode-api-key",
          "-w",
        ])
      ).trim();
  if (!noProviderKey && !key) throw new RecipeError("OpenCode key missing from Keychain");
  for (const [name, value] of [
    ["private-terms", terms],
    ...(noProviderKey ? [] : [["opencode-api-key", key]]),
    ["repo", repo],
    ...(restorePlan.gitHelper ? [["git-credential", HELPER]] : []),
  ]) {
    await execute(
      "docker",
      ["exec", "-i", state.id, "sh", "-c", SECRET_WRITE, "write-secret", name],
      value,
    );
  }
}

const WATCH_LOG_LIMIT = 64 * 1024;

/** Long-running keep-alive: re-mint on the host and replace the tmpfs token until the container is gone. */
async function watch(container, env, dependencies) {
  if (!/^orca-mac-docker-[A-Za-z0-9][A-Za-z0-9_.-]{0,100}$/.test(container || ""))
    throw new RecipeError("refresh-token requires a recipe container name", 2);
  const config = settings({ ...env, ORCA_VM_INSTANCE_ID: container.slice("orca-mac-docker-".length) });
  const logPath = `${config.statePath}.refresh.log`;
  const log = async (message) => {
    // Timestamps and outcomes only. Never a token, never subprocess output.
    try {
      await mkdir(dirname(logPath), { recursive: true, mode: 0o700 });
      let previous = "";
      try { previous = await readFile(logPath, "utf8"); } catch {}
      await writeFile(logPath, `${previous.slice(-WATCH_LOG_LIMIT)}${new Date().toISOString()} ${message}\n`, { mode: 0o600 });
    } catch {}
  };
  const result = await watchToken({
    refreshOnce: () => refresh(container, env, dependencies, { force: false }),
    alive: async () => {
      try { await readFile(config.statePath, "utf8"); return true; } catch { return false; }
    },
    sleep: dependencies.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
    now: dependencies.now || Date.now,
    log: (message) => { void log(message); },
    ...(dependencies.watchTiming || {}),
  });
  return { container, ...result };
}

/** Detached watcher so long worker runs outlive the 1 hour App token. Tests inject spawnWatcher. */
function startWatcher(name, env, dependencies) {
  const start = dependencies.spawnWatcher || ((container, childEnv) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL("bin/sdlc", ROOT)), "recipe", "refresh-token", container, "--watch"], { detached: true, stdio: "ignore", env: childEnv });
    child.on("error", () => {});
    child.unref();
  });
  const childEnv = { ...env };
  delete childEnv.GH_TOKEN;
  delete childEnv.GITHUB_TOKEN;
  try { start(name, childEnv); } catch { /* surfaced by absence of refreshes; token still valid for its first hour */ }
}

/** Router already registers recipe and dynamically loads this run export. */
export async function run(args, context = {}, dependencies = {}) {
  try {
    const [operation, target, ...extra] = args;
    const watching = operation === "refresh-token" && extra.length === 1 && extra[0] === "--watch";
    if (
      (extra.length && !watching) ||
      !["create", "destroy", "refresh-token"].includes(operation) ||
      (operation !== "refresh-token" && target !== "mac-docker")
    ) {
      throw new RecipeError(
        "Usage: sdlc recipe create|destroy mac-docker | refresh-token <container> [--watch]",
        2,
      );
    }
    const env = context.env || process.env;
    if ((dependencies.platform || process.platform) !== "darwin")
      throw new RecipeError("mac-docker recipe requires macOS");
    const data =
      operation === "create"
        ? await create(env, dependencies, context.stderr || (() => {}))
        : operation === "destroy"
          ? await destroy(env, dependencies)
          : watching
            ? await watch(target, env, dependencies)
            : await refresh(target, env, dependencies, { force: true });
    // Orca expects the raw SSH result, not the CLI envelope, in human mode.
    if (operation === "create" && !context.json)
      context.stdout?.(`${JSON.stringify(data)}\n`);
    // Explicit refresh: the token is already replaced, but a failed attestation renewal is a failure.
    if (operation === "refresh-token" && !watching && data.attestation?.error)
      return { data, errors: [`Token refreshed; attestation not renewed: ${data.attestation.error}`], exitCode: 1 };
    return { data, errors: [], exitCode: 0 };
  } catch (error) {
    return {
      data: null,
      errors: [
        error instanceof RecipeError
          ? error.message
          : "Recipe operation failed; check Docker, SSH and Keychain setup",
      ],
      exitCode: error instanceof RecipeError ? error.exitCode : 1,
    };
  }
}
