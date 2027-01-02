#!/usr/bin/env node
// @ts-check
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import {
  MAX_CONCURRENT_SLOTS,
  RoleLaunchError,
  buildRoleLaunchArgv,
  parseRoleLaunchArgs,
  sanitizeLauncherEnv,
  slotAdmissionLockPath,
  withSlotAdmissionLock,
} from "../src/lib/role-launcher.js";
import { SdlcConfigError, loadSdlcConfig } from "../src/lib/sdlc-config.js";
import { runCli as runWorkspaceAgentCli } from "./workspace-agent.mjs";

/**
 * Count active ephemeral SDLC containers using docker ps.
 * @param {string} dockerBin
 * @param {Record<string, string | undefined>} env
 * @returns {Promise<number>}
 */
function defaultCountActiveSlots(dockerBin, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      dockerBin,
      [
        "ps",
        "-q",
        "--filter",
        "label=dev.sdlc.recipe=mac-docker",
        "--filter",
        "label=dev.sdlc.kind=workspace",
      ],
      { env: /** @type {NodeJS.ProcessEnv} */ (env), stdio: ["ignore", "pipe", "pipe"] },
    );
    /** @type {Buffer[]} */
    const chunks = [];
    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.stderr.resume();
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new RoleLaunchError(`Failed to count active container slots (exit ${code ?? 1})`, 1));
        return;
      }
      const lines = Buffer.concat(chunks)
        .toString("utf8")
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
      resolve(lines.length);
    });
  });
}

/**
 * @param {((msg: string) => unknown) | { write: (msg: string) => unknown }} sink
 * @param {string} msg
 */
function writeOut(sink, msg) {
  if (typeof sink === "function") {
    sink(msg);
  } else {
    sink.write(msg);
  }
}

/**
 * @param {string[]} argv
 * @param {{
 *   env?: Record<string, string | undefined>,
 *   dockerBin?: string,
 *   countActiveSlots?: () => Promise<number>,
 *   runWorkspaceCli?: (wsArgs: string[], env: Record<string, string | undefined>) => Promise<number>,
 *   stdout?: ((msg: string) => unknown) | { write: (msg: string) => unknown },
 *   stderr?: ((msg: string) => unknown) | { write: (msg: string) => unknown },
 * }} [deps={}]
 * @returns {Promise<number>}
 */
export async function runCli(
  argv,
  {
    env = process.env,
    dockerBin = "docker",
    countActiveSlots,
    runWorkspaceCli,
    stdout = (msg) => process.stdout.write(msg),
    stderr = (msg) => process.stderr.write(msg),
  } = {},
) {
  /** @type {ReturnType<typeof parseRoleLaunchArgs>} */
  let opts;
  try {
    opts = parseRoleLaunchArgs(argv);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    writeOut(stderr, `${message}\n`);
    return err instanceof RoleLaunchError ? err.exitCode : 2;
  }

  let built;
  try {
    const loaded = await loadSdlcConfig({ env });
    for (const warning of loaded.warnings) {
      writeOut(stderr, `Warning: ${warning}\n`);
    }
    built = buildRoleLaunchArgv({
      role: opts.role,
      ticket: opts.ticket,
      repo: opts.repo,
      specFile: opts.specFile,
      specStdin: opts.specStdin,
      outDir: opts.outDir,
      config: loaded.config,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    writeOut(stderr, `${message}\n`);
    return err instanceof SdlcConfigError ? 2 : 1;
  }

  if (opts.printArgv) {
    writeOut(stdout, `${JSON.stringify(built.argv)}\n`);
    return 0;
  }

  const sanitizedEnv = sanitizeLauncherEnv(env);
  // Match buildWorkspaceEnv's Docker connection config (no DOCKER_HOST/DOCKER_CONTEXT)
  // so slot counting always targets the same daemon used for create/exec.
  /** @type {Record<string, string | undefined>} */
  const dockerEnv = { PATH: sanitizedEnv.PATH || "/usr/bin" };
  if (sanitizedEnv.HOME) dockerEnv.HOME = sanitizedEnv.HOME;

  return await withSlotAdmissionLock(
    async (releaseLock) => {
      let activeSlots;
      try {
        activeSlots = countActiveSlots
          ? await countActiveSlots()
          : await defaultCountActiveSlots(dockerBin, dockerEnv);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        writeOut(stderr, `${message}\n`);
        return err instanceof RoleLaunchError ? err.exitCode : 1;
      }

      const limit = Math.min(opts.maxSlots, MAX_CONCURRENT_SLOTS);
      if (activeSlots >= limit) {
        writeOut(
          stderr,
          `Refusing launch: ${activeSlots} active ephemeral slots reached limit of ${limit}\n`,
        );
        return 75;
      }

      if (runWorkspaceCli) {
        return await runWorkspaceCli(built.wsArgs, sanitizedEnv);
      }

      return await runWorkspaceAgentCli(built.wsArgs, {
        env: sanitizedEnv,
        dockerBin,
        onContainerCreated: releaseLock,
        stdout: { write: (msg) => writeOut(stdout, msg) },
        stderr: { write: (msg) => writeOut(stderr, msg) },
      });
    },
    { lockPath: slotAdmissionLockPath(sanitizedEnv) },
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const code = await runCli(process.argv.slice(2));
  process.exit(code);
}
