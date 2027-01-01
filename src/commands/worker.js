// @ts-check
import { spawn } from "node:child_process";
import { requireApprovedContract } from "../lib/contract-authority.js";
import { TICKET, preworkMessage } from "../lib/proof-contract.js";
import { createHash, randomBytes } from "node:crypto";
import {
  mkdir,
  open,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  ALLOWED_EFFORTS,
  SdlcConfigError,
  assertAllowedEffort,
  assertNoHighEffortModelVariant,
} from "../lib/sdlc-config.js";
import {
  repository,
  run as recipe,
  runProcess,
  SECRET_WRITE,
  configureAgentProvider,
} from "./recipe.js";

/**
 * @typedef {{operation:'start', repo:string, ticket:string, 'task-file':string, model:string,
 *   effort?:string, 'container-image-override'?:string, 'output-dir'?:string,
 *   notify?:string, 'test-agent-cmd'?:string}} StartOptions
 * @typedef {{id:string, instanceId:string, repo:string, taskFile:string,
 *   taskHash:string, model:string|null, executionMode:string, effort:string|null, containerId:string|null,
 *   startTime:string, endTime:string|null, exitCode:number|null, logPath:string,
 *   resultFile:string, status:string, notification:string, notificationExitCode:number|null,
 *   notificationTarget:string|null, notificationMessageId:string|null, cleanup?:string}} WorkerRecord
 * @typedef {Partial<import('../cli.js').CommandContext>} WorkerContext
 * @typedef {{approveContract?:typeof requireApprovedContract, recipe?:typeof recipe, processRunner?:typeof runProcess,
 *   streamRunner?:typeof streamDocker,
 *   recipeDependencies?:Parameters<typeof recipe>[2]}} WorkerDependencies
 */

const USAGE =
  "Usage: sdlc worker start --repo <owner/repo> --ticket JAM-xxx --task-file <path> [--model opencode/id] [--effort level] [--container-image-override ref] [--output-dir path] [--notify bot] | stop <worker-id>";
const ID = /^worker-[a-f0-9]{32}$/;
class WorkerError extends Error {
  /** @param {string} message @param {number} [exitCode] */
  constructor(message, exitCode = 1) {
    super(message);
    this.exitCode = exitCode;
  }
}

/** @param {string[]} args @returns {StartOptions | {operation:'stop', id:string}} */
function parse(args) {
  if (args[0] === "stop" && args.length === 2 && ID.test(args[1]))
    return { operation: "stop", id: args[1] };
  if (args[0] !== "start") throw new WorkerError(USAGE, 2);
  /** @type {Record<string,string>} */
  const values = {};
  const flags = [
    "repo",
    "ticket",
    "task-file",
    "model",
    "effort",
    "container-image-override",
    "output-dir",
    "notify",
    "test-agent-cmd",
  ];
  for (let i = 1; i < args.length; i += 2) {
    const flag = args[i].slice(2),
      value = args[i + 1];
    if (
      !args[i].startsWith("--") ||
      !flags.includes(flag) ||
      flag in values ||
      !value ||
      value.startsWith("--") ||
      /[\x00-\x1f]/.test(value)
    )
      throw new WorkerError(USAGE, 2);
    values[flag] = value;
  }
  let repo;
  try {
    repo = repository(values.repo);
  } catch {
    throw new WorkerError(
      "Repository must be owner/repo or credential-free GitHub HTTPS URL",
      2,
    );
  }
  if (!values["task-file"] || !TICKET.test(values.ticket ?? ""))
    throw new WorkerError(USAGE, 2);
  if (values["test-agent-cmd"] && (values.model || values.effort))
    throw new WorkerError("Test command cannot select a model or effort", 2);
  const model = values.model || "opencode/big-pickle";
  if (!/^opencode\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(model))
    throw new WorkerError("Model must be opencode/<id>", 2);
  try {
    assertNoHighEffortModelVariant(model, "model");
  } catch (err) {
    throw new WorkerError(
      err instanceof SdlcConfigError ? err.message : "Invalid Pi model",
      2,
    );
  }
  if (values.effort !== undefined) {
    if (!ALLOWED_EFFORTS.includes(values.effort)) {
      throw new WorkerError(
        `Invalid Pi effort "${values.effort}" (allowed: ${ALLOWED_EFFORTS.join(", ")}; hard cap is medium)`,
        2,
      );
    }
    try {
      assertAllowedEffort(values.effort, "effort");
    } catch (err) {
      throw new WorkerError(
        err instanceof SdlcConfigError ? err.message : "Invalid Pi effort",
        2,
      );
    }
  }
  if (values.notify && !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(values.notify))
    throw new WorkerError("Invalid notification bot", 2);
  if (
    values["container-image-override"] &&
    !/^[A-Za-z0-9][A-Za-z0-9_./:@-]*$/.test(values["container-image-override"])
  )
    throw new WorkerError("Invalid container image override", 2);
  return {
    operation: "start",
    ...values,
    repo,
    model,
    ticket: values.ticket,
    "task-file": values["task-file"],
  };
}

/** @param {string} path @param {object} data */
async function atomicJson(path, data) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.${randomBytes(8).toString("hex")}.tmp`;
  try {
    await writeFile(temp, JSON.stringify(data) + "\n", {
      mode: 0o600,
      flag: "wx",
    });
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}

/** One locked O_APPEND write per record; never steal an ambiguous live lock.
 * @param {string} path @param {object} record
 */
export async function appendRun(path, record) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const lock = path + ".lock";
  let locked = false;
  for (let i = 0; i < 200; i++) {
    try {
      await mkdir(lock, { mode: 0o700 });
      locked = true;
      break;
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !("code" in error) ||
        error.code !== "EEXIST"
      )
        throw error;
      await new Promise((r) => setTimeout(r, 25));
    }
  }
  if (!locked)
    throw new WorkerError(
      "Worker journal lock busy; verify no writer remains before removing stale lock",
    );
  let file;
  try {
    file = await open(path, "a", 0o600);
    await file.chmod(0o600);
    const bytes = Buffer.from(JSON.stringify(record) + "\n");
    const { bytesWritten } = await file.write(bytes);
    if (bytesWritten !== bytes.length)
      throw new WorkerError("Worker journal short write");
    await file.sync();
  } finally {
    await file?.close();
    await rm(lock, { recursive: true });
  }
}

/** Only Docker is executable here: no host agent fallback, no shell on host.
 * @param {string[]} args
 * @param {(chunk:string, channel?:string)=>unknown} onOutput
 * @returns {Promise<number>}
 */
export async function streamDocker(args, onOutput) {
  const child = spawn("docker", args, { stdio: ["ignore", "pipe", "pipe"] });
  let outputError;
  let output = Promise.resolve();
  /** @param {import('node:stream').Readable} stream @param {string} channel */
  async function consume(stream, channel) {
    stream.setEncoding("utf8");
    for await (const chunk of stream) {
      output = output
        .then(() => onOutput(chunk, channel))
        .then(() => {})
        .catch(() => {
          outputError = true;
          child.kill("SIGKILL");
        });
      await output;
    }
  }
  /** @type {Promise<number>} */
  const closed = new Promise((res, rej) => {
    child.on("error", () =>
      rej(new WorkerError("Docker worker could not start")),
    );
    child.on("close", (code) => res(code ?? 1));
  });
  const [code] = await Promise.all([
    closed,
    consume(child.stdout, "stdout"),
    consume(child.stderr, "stderr"),
  ]);
  if (outputError) throw new WorkerError("Cannot save worker output");
  return code;
}

// Read key only inside container; task text stays out of host argv and process env.
// Task goes to Pi on stdin (pinned Pi 0.78 rejects the `--` argv separator).
export const PI_WRAPPER =
  'set -eu; test "$(id -u)" = 1001; test -f /.dockerenv; test -f /run/sdlc-egress-enforced; test -s /run/sdlc/opencode-api-key; exec pi --offline --no-extensions --no-skills --no-prompt-templates --no-themes --no-context-files --no-session --print --mode json "$@" < /run/sdlc/worker-task';

// Double opt-in test seam: still Docker-only, same UID/container/egress checks.
const TEST_WRAPPER =
  'set -eu; test "$(id -u)" = 1001; test -f /.dockerenv; test -f /run/sdlc-egress-enforced; exec sh -c "$1"';

/** @param {NodeJS.ProcessEnv} env */
function paths(env) {
  const root = join(env.HOME || homedir(), ".sdlc");
  return {
    root,
    workers: join(root, "workers"),
    journal: join(root, "worker-runs.jsonl"),
  };
}

/** @param {string} id @param {NodeJS.ProcessEnv} env @param {WorkerDependencies} dependencies */
async function stop(id, env, dependencies) {
  const statePath = join(paths(env).workers, id + ".json");
  let state;
  try {
    state = JSON.parse(await readFile(statePath, "utf8"));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      throw new WorkerError("Unknown worker ID", 2);
    throw error;
  }
  if (
    state.id !== id ||
    !/^[a-f0-9]{64}$/.test(state.containerId || "") ||
    state.instanceId !== id
  )
    throw new WorkerError("Invalid worker ownership state");
  // Recipe verifies labels, name and container ID against its own saved state.
  const result = await (dependencies.recipe || recipe)(
    ["destroy", "mac-docker"],
    { env: { ...env, ORCA_VM_INSTANCE_ID: id }, json: true },
    dependencies.recipeDependencies || {},
  );
  if (result.exitCode) throw new WorkerError("Worker container cleanup failed");
  await atomicJson(statePath, {
    ...state,
    stoppedAt: new Date().toISOString(),
  });
  return { id, containerId: state.containerId, ...result.data };
}

/** @param {StartOptions} options @param {WorkerContext} context @param {WorkerDependencies} dependencies */
async function start(options, context, dependencies) {
  const env = context.env || process.env;
  const testCommand = options["test-agent-cmd"];
  if (testCommand && env.SDLC_WORKER_TEST_MODE !== "1")
    throw new WorkerError(
      "--test-agent-cmd requires SDLC_WORKER_TEST_MODE=1; test proof only, not production",
      2,
    );
  try {
    await (dependencies.approveContract || requireApprovedContract)({
      repo: options.repo,
      ticket: options.ticket,
      env,
    });
  } catch {
    throw new WorkerError(preworkMessage(options.ticket));
  }
  const execute = dependencies.processRunner || runProcess;
  const provision = dependencies.recipe || recipe;
  const p = paths(env);
  const taskFile = resolve(context.cwd || process.cwd(), options["task-file"]);
  let task;
  try {
    const info = await stat(taskFile);
    if (!info.isFile() || info.size === 0 || info.size > 512 * 1024)
      throw new Error();
    task = await readFile(taskFile);
    if (!task.length || task.length > 512 * 1024 || task.includes(0))
      throw new Error();
    new TextDecoder("utf-8", { fatal: true }).decode(task);
  } catch {
    throw new WorkerError(
      "Task must be a readable nonempty UTF-8 text file up to 512 KiB without NUL",
      2,
    );
  }
  const id = "worker-" + randomBytes(16).toString("hex");
  const outputRoot = options["output-dir"]
    ? resolve(context.cwd || process.cwd(), options["output-dir"])
    : p.workers;
  const directory = join(outputRoot, id);
  const resultFile = join(directory, "result.json"),
    logPath = join(directory, testCommand ? "agent.log" : "pi.jsonl");
  const statePath = join(p.workers, id + ".json");
  /** @type {NodeJS.ProcessEnv} */
  const runEnv = {
    ...env,
    ORCA_VM_INSTANCE_ID: id,
    SDLC_REPO: options.repo,
    // Standalone workers get the same host-provisioned contract proof context as
    // recipe workspaces: one container per ticket, each with its own /run/sdlc.
    // Public-clone mode has no app token, so proof provisioning stays off there.
    ...(env.SDLC_PUBLIC_CLONE === "1" ? {} : { SDLC_TICKET: options.ticket }),
  };
  if (options["container-image-override"])
    runEnv.SDLC_IMAGE = options["container-image-override"];
  /** @type {WorkerRecord} */
  const data = {
    id,
    instanceId: id,
    repo: options.repo,
    taskFile,
    taskHash: createHash("sha256").update(task).digest("hex"),
    model: testCommand ? null : options.model,
    executionMode: testCommand ? "test-command" : "pi",
    effort: options.effort || null,
    containerId: null,
    startTime: new Date().toISOString(),
    endTime: null,
    exitCode: null,
    logPath,
    resultFile,
    status: "started",
    notification: options.notify ? "pending" : "none",
    notificationExitCode: null,
    notificationTarget: options.notify || null,
    notificationMessageId: null,
  };
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await writeFile(logPath, "", { flag: "wx", mode: 0o600 });
  await atomicJson(resultFile, data);
  await appendRun(p.journal, data);
  context.stderr?.(`Worker ${id}; result ${resultFile}; log ${logPath}\n`);
  let launched = false;
  let errorMessage;
  try {
    const created = await provision(
      ["create", "mac-docker"],
      { env: runEnv, json: true, stderr: context.stderr },
      dependencies.recipeDependencies || {},
    );
    if (created.exitCode)
      throw new WorkerError("Worker recipe provisioning failed");
    const containerData =
      created.data && "userData" in created.data ? created.data.userData : null;
    const containerId = containerData?.containerId;
    if (
      !containerData ||
      typeof containerId !== "string" ||
      !/^[a-f0-9]{64}$/.test(containerId)
    )
      throw new WorkerError("Recipe returned invalid container ID");
    data.containerId = containerId;
    await atomicJson(statePath, data);
    await atomicJson(resultFile, data);
    // Public-clone proof does not mint/read any GitHub App credential.
    if (containerData.publicClone && !testCommand) {
      const key = (
        await execute("/usr/bin/security", [
          "find-generic-password",
          "-s",
          "sdlc-opencode-api-key",
          "-w",
        ])
      ).trim();
      if (!key) throw new WorkerError("OpenCode key missing from Keychain");
      await execute(
        "docker",
        [
          "exec",
          "-i",
          containerId,
          "sh",
          "-c",
          SECRET_WRITE,
          "write-secret",
          "opencode-api-key",
        ],
        key,
      );
    }
    if (!testCommand) await configureAgentProvider(containerId, execute);
    await execute(
      "docker",
      [
        "exec",
        "-i",
        containerId,
        "sh",
        "-c",
        SECRET_WRITE,
        "write-secret",
        "worker-task",
      ],
      task.toString("utf8"),
    );
    const args = [
      "exec",
      "--user",
      "agent",
      "--workdir",
      `/work/${options.repo.split("/")[1]}`,
      containerId,
      "sh",
      "-c",
      testCommand ? TEST_WRAPPER : PI_WRAPPER,
      testCommand ? "sdlc-test-command" : "sdlc-pi",
      ...(testCommand ? [testCommand] : ["--model", options.model]),
    ];
    if (options.effort)
      args.push("--thinking", options.effort === "none" ? "off" : options.effort);
    let pending = "",
      assistant = false,
      providerError = false;
    const log = await open(logPath, "a");
    try {
      launched = true;
      const code = await (dependencies.streamRunner || streamDocker)(
        args,
        async (chunk, channel) => {
          await log.writeFile(chunk);
          context.stderr?.(chunk);
          if (testCommand || channel === "stderr") return;
          pending += chunk;
          let n;
          while ((n = pending.indexOf("\n")) !== -1) {
            const line = pending.slice(0, n);
            pending = pending.slice(n + 1);
            try {
              const event = JSON.parse(line);
              if (
                event.type === "message_end" &&
                event.message?.role === "assistant"
              ) {
                assistant = true;
                if (
                  ["error", "aborted"].includes(event.message.stopReason) ||
                  event.message.errorMessage
                )
                  providerError = true;
              }
            } catch {
              /* Pi diagnostics are retained, never treated as success. */
            }
          }
          if (pending.length > 8 * 1024 * 1024)
            throw new WorkerError("Oversized unterminated Pi event");
        },
      );
      data.exitCode =
        code || (!testCommand && (providerError || !assistant) ? 1 : 0);
    } finally {
      await log.close();
    }
    if (data.exitCode)
      errorMessage = "Container agent failed; inspect private worker log";
  } catch (error) {
    data.exitCode = 1;
    errorMessage =
      error instanceof WorkerError
        ? error.message
        : "Worker launch failed; subprocess details suppressed";
    if (data.containerId && !launched) {
      const cleanup = await provision(
        ["destroy", "mac-docker"],
        { env: runEnv, json: true },
        dependencies.recipeDependencies || {},
      ).catch(() => ({ exitCode: 1 }));
      data.cleanup = cleanup.exitCode ? "failed" : "removed";
      if (cleanup.exitCode) errorMessage += "; container cleanup failed";
    }
  }
  data.endTime = new Date().toISOString();
  data.status = data.exitCode ? "failed" : "finished";
  if (options.notify) {
    // Persist before mail: recipient can read complete result immediately.
    await atomicJson(resultFile, data);
    try {
      const receipt = await execute(env.ORCA_CLI_COMMAND || "orca", [
        "orchestration",
        "send",
        "--to",
        `bot:${options.notify}`,
        "--type",
        "status",
        "--subject",
        `SDLC worker ${id} ${data.status}`,
        "--body",
        `Worker ${id} ${data.status}; mode ${data.executionMode}; repo ${data.repo}; model ${data.model || "none (test only)"}; exit ${data.exitCode}; container ${data.containerId || "none"}; result ${resultFile}`,
      ]);
      data.notification = "sent";
      data.notificationExitCode = 0;
      data.notificationMessageId =
        receipt.match(/messageId=(msg_[A-Za-z0-9_-]+)/)?.[1] || null;
    } catch {
      data.notification = "failed";
    }
  }
  await atomicJson(resultFile, data);
  await appendRun(p.journal, data);
  return {
    data,
    errors: errorMessage ? [errorMessage] : [],
    exitCode: data.exitCode ?? 1,
  };
}

/** @param {string[]} args @param {WorkerContext} [context] @param {WorkerDependencies} [dependencies] */
export async function run(args, context = {}, dependencies = {}) {
  try {
    const options = parse(args);
    if (options.operation === "stop")
      return {
        data: await stop(options.id, context.env || process.env, dependencies),
        errors: [],
        exitCode: 0,
      };
    return await start(options, context, dependencies);
  } catch (error) {
    return {
      data: null,
      errors: [
        error instanceof WorkerError
          ? error.message
          : "Worker operation failed; details suppressed",
      ],
      exitCode: error instanceof WorkerError ? error.exitCode : 1,
    };
  }
}
