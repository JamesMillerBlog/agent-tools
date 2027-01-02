#!/usr/bin/env node
// @ts-check
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  EXPORT_OUT_NODE_SCRIPT,
  extractOutEntries,
  launchWorkspaceAgent,
  parseWorkspaceAgentArgs,
  readTaskSpec,
  WorkspaceAgentError,
} from "../src/lib/workspace-agent.js";

const DEFAULT_SDLC_PATH = fileURLToPath(new URL("../bin/sdlc", import.meta.url));
const WRITE_SPEC_CMD =
  'set -eu; test "$(stat -f -c %T /run/sdlc)" = tmpfs; umask 077; cat > /run/sdlc/.task-spec.new; chmod 400 /run/sdlc/.task-spec.new; mv /run/sdlc/.task-spec.new /run/sdlc/task-spec.md';

/**
 * @param {string} command
 * @param {string[]} args
 * @param {{
 *   env: Record<string, string>,
 *   stdio: import("node:child_process").StdioOptions,
 *   input?: Buffer,
 *   onChild?: (child: import("node:child_process").ChildProcess) => void,
 * }} options
 * @returns {Promise<{ exitCode: number, signal: NodeJS.Signals | null, stdout: string }>}
 */
function runAsync(command, args, { env, stdio, input, onChild }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, stdio });
    onChild?.(child);
    if (input !== undefined && child.stdin) {
      child.stdin.on("error", () => {
        // Ignore EPIPE if child exits before consuming all input.
      });
      child.stdin.end(input);
    }
    /** @type {Buffer[]} */
    const chunks = [];
    if (child.stdout) {
      child.stdout.on("data", (chunk) => chunks.push(chunk));
    }
    if (child.stderr) {
      child.stderr.resume();
    }
    child.on("error", reject);
    child.on("close", (code, signal) => {
      resolve({
        exitCode: code ?? (signal ? 128 : 1),
        signal,
        stdout: Buffer.concat(chunks).toString("utf8"),
      });
    });
  });
}

/**
 * @param {string[]} argv
 * @param {{
 *   sdlcPath?: string,
 *   dockerBin?: string,
 *   env?: Record<string, string | undefined>,
 *   stdin?: AsyncIterable<Buffer | Uint8Array | string>,
 *   stdout?: { write: (msg: string) => unknown },
 *   stderr?: { write: (msg: string) => unknown },
 *   onContainerCreated?: () => void,
 * }} [deps={}]
 * @returns {Promise<number>}
 */
export async function runCli(
  argv,
  {
    sdlcPath = DEFAULT_SDLC_PATH,
    dockerBin = "docker",
    env = process.env,
    stdin = process.stdin,
    stdout = process.stdout,
    stderr = process.stderr,
    onContainerCreated,
  } = {},
) {
  /** @type {ReturnType<typeof parseWorkspaceAgentArgs>} */
  let opts;
  /** @type {Buffer | null} */
  let spec = null;
  try {
    opts = parseWorkspaceAgentArgs(argv);
    spec = await readTaskSpec(opts, { stdin });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    stderr.write(`${message}\n`);
    return err instanceof WorkspaceAgentError ? err.exitCode : 2;
  }

  /** @type {NodeJS.Signals | null} */
  let interruptedSignal = null;
  /** @type {import("node:child_process").ChildProcess | null} */
  let activeChild = null;

  /** @param {import("node:child_process").ChildProcess} child */
  const attachActiveChild = (child) => {
    activeChild = child;
    child.once("close", () => {
      if (activeChild === child) activeChild = null;
    });
    if (interruptedSignal) {
      try {
        child.kill(interruptedSignal);
      } catch {
        // Ignore if child already exited.
      }
    }
  };

  /** @param {NodeJS.Signals} sig */
  const onSignal = (sig) => {
    if (!interruptedSignal) interruptedSignal = sig;
    if (activeChild && activeChild.exitCode === null && activeChild.signalCode === null) {
      try {
        activeChild.kill(sig);
      } catch {
        // Ignore if child already exited.
      }
    }
  };

  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);

  try {
    const result = await launchWorkspaceAgent(
      { ...opts, spec },
      {
        env,
        onContainerCreated,
        runRecipe: (recipeArgs, { env: wsEnv }) =>
          runAsync(process.execPath, [sdlcPath, "recipe", ...recipeArgs], {
            env: wsEnv,
            stdio: ["ignore", "pipe", "pipe"],
          }),
        deliverSpec: async ({ containerId, bytes, env: wsEnv }) => {
          if (interruptedSignal) {
            throw new WorkspaceAgentError(
              `Interrupted before spec delivery (${interruptedSignal})`,
              interruptedSignal === "SIGINT" ? 130 : 143,
            );
          }
          const deliveryRes = await runAsync(
            dockerBin,
            ["exec", "-i", "--user", "agent", containerId, "sh", "-c", WRITE_SPEC_CMD],
            {
              env: wsEnv,
              stdio: ["pipe", "ignore", "pipe"],
              input: bytes,
              onChild: attachActiveChild,
            },
          );
          if (deliveryRes.exitCode !== 0 || deliveryRes.signal) {
            throw new WorkspaceAgentError(
              `Failed to deliver task spec into container (exit ${deliveryRes.exitCode})`,
              1,
            );
          }
        },
        runHarness: ({ containerId, projectRoot, argv: harnessArgv, env: wsEnv, stdinInput }) => {
          const dockerArgs =
            stdinInput !== undefined
              ? ["exec", "-i", "--user", "agent", "--workdir", projectRoot, containerId, ...harnessArgv]
              : ["exec", "--user", "agent", "--workdir", projectRoot, containerId, ...harnessArgv];
          return runAsync(dockerBin, dockerArgs, {
            env: wsEnv,
            stdio:
              stdinInput !== undefined
                ? ["pipe", "inherit", "inherit"]
                : ["ignore", "inherit", "inherit"],
            ...(stdinInput !== undefined ? { input: stdinInput } : {}),
            onChild: attachActiveChild,
          });
        },
        copyOut: async ({ containerId, projectRoot, outDir, env: wsEnv }) => {
          const exportRes = await runAsync(
            dockerBin,
            [
              "exec",
              "--user",
              "agent",
              "--workdir",
              projectRoot,
              containerId,
              "node",
              "-e",
              EXPORT_OUT_NODE_SCRIPT,
              projectRoot,
            ],
            {
              env: wsEnv,
              stdio: ["ignore", "pipe", "pipe"],
              onChild: attachActiveChild,
            },
          );
          if (exportRes.exitCode !== 0 || exportRes.signal) {
            throw new WorkspaceAgentError(
              `Failed to export OUT/ from container (exit ${exportRes.exitCode})`,
              1,
            );
          }
          /** @type {{ entries?: Array<{ path: string, type?: string, contentBase64?: string }> }} */
          let parsed;
          try {
            parsed = JSON.parse(exportRes.stdout);
          } catch {
            throw new WorkspaceAgentError(
              "Failed to parse OUT/ export JSON from container",
              1,
            );
          }
          const manifest = extractOutEntries(parsed?.entries ?? [], outDir);
          for (const { path, sha256 } of manifest.testShas) {
            stdout.write(`${sha256}  ${path}\n`);
          }
          return manifest;
        },
      },
    );

    if (result?.copyOutError) {
      const detail =
        result.copyOutError instanceof Error
          ? result.copyOutError.message
          : String(result.copyOutError);
      stderr.write(`OUT/ copy-back failed after harness exit ${result.exitCode}: ${detail}\n`);
    }
    if (interruptedSignal === "SIGINT") return 130;
    if (interruptedSignal === "SIGTERM") return 143;
    return result?.exitCode ?? 0;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    stderr.write(`${message}\n`);
    if (interruptedSignal === "SIGINT") return 130;
    if (interruptedSignal === "SIGTERM") return 143;
    return err instanceof WorkspaceAgentError ? err.exitCode : 1;
  } finally {
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const code = await runCli(process.argv.slice(2));
  process.exit(code);
}
