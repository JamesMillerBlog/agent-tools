#!/usr/bin/env node
// @ts-check
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  launchWorkspaceAgent,
  parseWorkspaceAgentArgs,
  WorkspaceAgentError,
} from "../src/lib/workspace-agent.js";

const DEFAULT_SDLC_PATH = fileURLToPath(new URL("../bin/sdlc", import.meta.url));

/**
 * @param {string} command
 * @param {string[]} args
 * @param {{
 *   env: Record<string, string>,
 *   stdio: import("node:child_process").StdioOptions,
 *   onChild?: (child: import("node:child_process").ChildProcess) => void,
 * }} options
 * @returns {Promise<{ exitCode: number, signal: NodeJS.Signals | null, stdout: string }>}
 */
function runAsync(command, args, { env, stdio, onChild }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, stdio });
    onChild?.(child);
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
 *   stderr?: { write: (msg: string) => unknown },
 * }} [deps={}]
 * @returns {Promise<number>}
 */
export async function runCli(
  argv,
  {
    sdlcPath = DEFAULT_SDLC_PATH,
    dockerBin = "docker",
    env = process.env,
    stderr = process.stderr,
  } = {},
) {
  /** @type {ReturnType<typeof parseWorkspaceAgentArgs>} */
  let opts;
  try {
    opts = parseWorkspaceAgentArgs(argv);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    stderr.write(`${message}\n`);
    return err instanceof WorkspaceAgentError ? err.exitCode : 2;
  }

  /** @type {NodeJS.Signals | null} */
  let interruptedSignal = null;
  /** @type {import("node:child_process").ChildProcess | null} */
  let activeChild = null;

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
    const result = await launchWorkspaceAgent(opts, {
      env,
      runRecipe: (recipeArgs, { env: wsEnv }) =>
        runAsync(process.execPath, [sdlcPath, "recipe", ...recipeArgs], {
          env: wsEnv,
          stdio: ["ignore", "pipe", "pipe"],
        }),
      runHarness: ({ containerId, projectRoot, argv: harnessArgv, env: wsEnv }) =>
        runAsync(
          dockerBin,
          ["exec", "--user", "agent", "--workdir", projectRoot, containerId, ...harnessArgv],
          {
            env: wsEnv,
            stdio: ["ignore", "inherit", "inherit"],
            onChild: (child) => {
              activeChild = child;
              if (interruptedSignal) {
                try {
                  child.kill(interruptedSignal);
                } catch {
                  // Ignore if child already exited.
                }
              }
            },
          },
        ),
    });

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
