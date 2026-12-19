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
import { randomBytes } from "node:crypto";
import type { CommandResult } from "../lib/json.ts";
import { asArray, dig } from "../lib/json.ts";
import { mintInstallationToken } from "./token.ts";

const LABEL = "dev.sdlc.recipe";
const ROOT = new URL("../../", import.meta.url);

type Env = Record<string, string | undefined>;
type Runner = (command: string, args: string[], input?: string) => Promise<string>;
type Dependencies = {
  processRunner?: Runner;
  mint?: (repo: string, options: { env: Env }) => Promise<{ token: string; token_expires_at: string }>;
  delay?: (ms: number) => Promise<void>;
  platform?: string;
};

class RecipeError extends Error {
  readonly exitCode: 1 | 2;
  constructor(message: string, exitCode: 1 | 2 = 1) {
    super(message);
    this.exitCode = exitCode;
  }
}

function errorCode(error: unknown): unknown {
  return dig(error, "code");
}

/** A string field of recorded instance state; anything else fails closed. */
function stateField(state: unknown, key: string): string {
  const value = dig(state, key);
  if (typeof value !== "string") throw new RecipeError("Invalid recipe state");
  return value;
}

/** Run without a shell; child errors/output may contain secrets, so never echo them. */
export function runProcess(command: string, args: string[], input = ""): Promise<string> {
  return new Promise<string>((resolve, reject) => {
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

export function containerName(instance: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,100}$/.test(instance || "")) {
    throw new RecipeError(
      "ORCA_VM_INSTANCE_ID must be a safe nonempty instance identifier",
      2,
    );
  }
  return `orca-mac-docker-${instance}`;
}

export function repository(value: unknown): string {
  const match =
    /^(?:https:\/\/github\.com\/)?([A-Za-z0-9][A-Za-z0-9-]*)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/.exec(
      typeof value === "string" ? value : "",
    );
  const [, owner, name] = match ?? [];
  if (!owner || !name || [".", ".."].includes(name))
    throw new RecipeError(
      "Repository must be owner/repo or credential-free GitHub HTTPS URL",
      2,
    );
  return `${owner}/${name}`;
}

/** Only public SSH key is in container env; credentials never enter docker argv. */
export function dockerRunArgs({ name, instance, repo, image, publicKey }: {
  name: string;
  instance: string;
  repo: string;
  image: string;
  publicKey: string;
}): string[] {
  return [
    "run",
    "-d",
    "--name",
    name,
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
    "-e",
    `ORCA_SSH_PUBLIC_KEY=${publicKey}`,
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

async function atomicJson(path: string, value: unknown): Promise<void> {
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
export async function updateKnownHosts(path: string, endpoint: string, key: string, remove = false): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const lock = `${path}.sdlc-lock`;
  let acquired = false;
  for (let attempt = 0; attempt < 200; attempt++) {
    try {
      await mkdir(lock, { mode: 0o700 });
      acquired = true;
      break;
    } catch (error) {
      if (errorCode(error) !== "EEXIST") throw error;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
  if (!acquired) throw new RecipeError("known_hosts recipe lock busy; verify no recipe runs before removing stale lock");
  try {
    await rewriteKnownHosts(path, endpoint, key, remove);
  } finally {
    await rmdir(lock);
  }
}

/** Preserve all unrelated host entries. Only trust keys obtained through Docker. */
async function rewriteKnownHosts(path: string, endpoint: string, key: string, remove: boolean): Promise<void> {
  let text = "";
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
  }
  const lines = text.split("\n").filter(Boolean);
  const result: string[] = [];
  for (const line of lines) {
    const fields = line.split(/\s+/);
    const hosts = (fields[0] ?? "").split(",");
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
    await writeFile(temporary, `${result.join("\n")}\n`, { mode: 0o600, flag: "wx" });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function imageReference(env: Env): Promise<string> {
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

function settings(env: Env) {
  const instance = env.ORCA_VM_INSTANCE_ID ?? "";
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

function parseDockerJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new RecipeError("Docker returned invalid JSON");
  }
}

async function inspectOwned(id: string, config: { instance: string; name: string }, execute: Runner): Promise<unknown> {
  const parsed = parseDockerJson(await execute("docker", ["inspect", id]));
  const info: unknown = Array.isArray(parsed) ? parsed[0] : undefined;
  if (
    dig(info, "Config", "Labels", LABEL) !== "mac-docker" ||
    dig(info, "Config", "Labels", "dev.sdlc.instance") !== config.instance ||
    dig(info, "Name") !== `/${config.name}`
  )
    throw new RecipeError("Refusing container outside this recipe instance");
  return info;
}

async function create(env: Env, dependencies: Dependencies, stderr: (text: string) => void) {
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
  let imageConfig: string;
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
  let token: { token: string; token_expires_at: string } | undefined;
  let opencode: string | undefined;
  if (!publicOnly) {
    token = await (dependencies.mint || mintInstallationToken)(repo, { env });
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
  await mkdir(config.sshDir, { recursive: true, mode: 0o700 });
  try {
    await readFile(config.identity);
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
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
  const [, repoName = ""] = repo.split("/");
  const projectRoot = `/work/${repoName}`;
  let id: string | undefined;
  let state: { id: string; repo: string; port: number; hostKey: string; endpoint: string } | undefined;
  try {
    stderr("Starting isolated Mac Docker container\n");
    id = (
      await execute(
        "docker",
        dockerRunArgs({ ...config, repo, image, publicKey }),
      )
    ).trim();
    if (!/^[a-f0-9]{64}$/.test(id))
      throw new RecipeError("Docker did not return a container ID");
    const info = await inspectOwned(id, config, execute);
    const mounts = asArray(dig(info, "Mounts"));
    if (
      mounts.some((mount) => dig(mount, "Type") === "bind") ||
      !(dig(info, "HostConfig", "Tmpfs", "/run/sdlc") || mounts.some(
        (mount) => dig(mount, "Type") === "tmpfs" && dig(mount, "Destination") === "/run/sdlc",
      ))
    )
      throw new RecipeError("Expected tmpfs and zero host bind mounts");
    const ports = dig(info, "NetworkSettings", "Ports", "22/tcp");
    if (!Array.isArray(ports) || ports.length !== 1 || dig(ports[0], "HostIp") !== "127.0.0.1")
      throw new RecipeError("SSH must be published on IPv4 localhost only");
    const port = Number(dig(ports[0], "HostPort"));
    let hostKey: string | undefined;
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
        ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
      )(500);
    }
    if (!hostKey || !/^ssh-ed25519 [A-Za-z0-9+/=]+$/.test(hostKey))
      throw new RecipeError("Container SSH host key unavailable");
    state = { id, repo, port, hostKey, endpoint: `[127.0.0.1]:${port}` };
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
        ["exec", "-i", id, "sh", "-c", SECRET_WRITE, "write-secret", "token"],
        token.token,
      );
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
    const clone: string[] = ["exec", "--user", "agent", "-e", "GIT_TERMINAL_PROMPT=0"];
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
    if (token) {
      // Only the path is persistent; the key stays in tmpfs and shell memory.
      await execute("docker", ["exec", "-i", "--user", "agent", id, "sh", "-c",
        'set -eu; t=$(mktemp /home/agent/.bashrc.XXXXXX); cat > "$t"; cat /home/agent/.bashrc >> "$t"; chmod 600 "$t"; mv "$t" /home/agent/.bashrc',
      ], 'if [ -r /run/sdlc/opencode-api-key ]; then\n  export OPENCODE_API_KEY="$(cat /run/sdlc/opencode-api-key)"\nfi\n');
    }
    await execute("ssh", [
      "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
      "-o", "IdentitiesOnly=yes", "-o", "ConnectTimeout=10",
      "-i", config.identity, "-p", String(port), "agent@127.0.0.1",
      `test -d '${projectRoot}/.git' && command -v pi >/dev/null`,
    ]);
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

async function destroy(env: Env, dependencies: Dependencies) {
  const config = settings(env);
  const execute = dependencies.processRunner || runProcess;
  let state: unknown;
  try {
    state = JSON.parse(await readFile(config.statePath, "utf8"));
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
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
    if (state && id !== stateField(state, "id"))
      throw new RecipeError(
        "Container ID changed; refusing stale instance cleanup",
      );
    await inspectOwned(id, config, execute);
    await execute("docker", ["rm", "-f", id]);
  }
  if (state)
    await updateKnownHosts(
      config.knownHosts,
      stateField(state, "endpoint"),
      stateField(state, "hostKey"),
      true,
    );
  await rm(config.statePath, { force: true });
  return { destroyed: config.name, removed: ids.length };
}

async function refresh(container: string | undefined, env: Env, dependencies: Dependencies) {
  if (
    !container ||
    !/^orca-mac-docker-[A-Za-z0-9][A-Za-z0-9_.-]{0,100}$/.test(container)
  )
    throw new RecipeError("refresh-token requires a recipe container name", 2);
  const config = settings({
    ...env,
    ORCA_VM_INSTANCE_ID: container.slice("orca-mac-docker-".length),
  });
  const execute = dependencies.processRunner || runProcess;
  const state = parseDockerJson(await readFile(config.statePath, "utf8"));
  const stateId = stateField(state, "id");
  const info = await inspectOwned(stateId, config, execute);
  const repo = repository(dig(info, "Config", "Labels", "dev.sdlc.repo"));
  if (repo !== stateField(state, "repo"))
    throw new RecipeError("Repository label does not match instance state");
  const result = await (dependencies.mint || mintInstallationToken)(repo, {
    env,
  });
  await execute(
    "docker",
    ["exec", "-i", stateId, "sh", "-c", SECRET_WRITE, "write-secret", "token"],
    result.token,
  );
  return { container, repo, token_expires_at: result.token_expires_at };
}

/** Router already registers recipe and dynamically loads this run export. */
export async function run(
  args: string[],
  context: { json?: boolean; env?: Env; stdout?: (text: string) => void; stderr?: (text: string) => void } = {},
  dependencies: Dependencies = {},
): Promise<CommandResult> {
  try {
    const [operation, target, ...extra] = args;
    if (
      extra.length ||
      (operation !== "create" && operation !== "destroy" && operation !== "refresh-token") ||
      (operation !== "refresh-token" && target !== "mac-docker")
    ) {
      throw new RecipeError(
        "Usage: sdlc recipe create|destroy mac-docker | refresh-token <container>",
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
          : await refresh(target, env, dependencies);
    // Orca expects the raw SSH result, not the CLI envelope, in human mode.
    if (operation === "create" && !context.json)
      context.stdout?.(`${JSON.stringify(data)}\n`);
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
