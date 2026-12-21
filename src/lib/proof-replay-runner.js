// @ts-check
// JAM-359: trusted CI proof replay runner.
// Verifies signed machine records, re-executes recorded commands INSIDE the pinned sdlc image
// container via `docker run --rm --pull never` with strict isolation flags (no network,
// read-only root, --cap-drop ALL, no-new-privileges, pids/memory limits, non-root user,
// read-only bind mount of head checkout, tmpfs scratch, allowlisted env only), optionally
// performs an explicit second pass on the base checkout for main-comparison (EXCUSED only when
// the same check fails on main too), and writes a per-requirement replay.json — never printing env.
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { recordId, verifyRecord } from "./proof-record.js";
import { runCommand as defaultRunCommand } from "./proof-runtime.js";

const exec = promisify(execFile);
const DEFAULT_TIMEOUT_MS = 120000;
const MAX_OUTPUT_BYTES = 65536;
const IMAGE_REPO = "ghcr.io/jamesmillerblog/agent-tools/sdlc";
const SAFE_PATH = "/opt/agent-tools/node_modules/.bin:/usr/local/bin:/usr/bin:/bin";
const IMAGE_DIGEST = /^sha256:[a-f0-9]{64}$/;

export const ALLOWED_REPLAY_ENV_KEYS = Object.freeze([
  "HOME",
  "CI",
  "NO_COLOR",
  "npm_config_offline",
  "npm_config_cache",
  "PATH",
]);

/** Build a minimal clean environment for replay execution. Never copies host secrets or tokens.
 * @param {NodeJS.ProcessEnv} [baseEnv]
 * @returns {NodeJS.ProcessEnv} */
export function buildCleanEnv(baseEnv = {}) {
  return {
    HOME: "/tmp",
    CI: "1",
    NO_COLOR: "1",
    npm_config_offline: "true",
    npm_config_cache: "/tmp/npm",
    PATH: typeof baseEnv.PATH === "string" && baseEnv.PATH ? baseEnv.PATH : SAFE_PATH,
  };
}

/** Build the hardened `docker run` argv for executing one recorded proof command.
 * @param {{
 *   image: string,
 *   sourceDir: string,
 *   argv: string[],
 *   containerName?: string,
 *   env?: NodeJS.ProcessEnv,
 *   pidsLimit?: number,
 *   memory?: string,
 *   user?: string,
 * }} opts
 * @returns {string[]} */
export function buildDockerReplayArgs(opts) {
  if (!IMAGE_DIGEST.test(opts.image ?? "")) {
    throw new Error("replay requires a pinned sha256 image digest");
  }
  if (!opts.sourceDir || /[,:]/.test(opts.sourceDir) || opts.sourceDir.includes("\0")) {
    throw new Error("replay sourceDir invalid");
  }
  if (!Array.isArray(opts.argv) || !opts.argv.length) {
    throw new Error("replay command argv invalid");
  }
  const cleanEnv = buildCleanEnv(opts.env);
  const containerName = opts.containerName ?? `sdlc-replay-${randomUUID()}`;
  const pidsLimit = String(opts.pidsLimit ?? 128);
  const memory = String(opts.memory ?? "1g");
  const user = String(opts.user ?? "1000:1000");

  const args = [
    "run",
    "--rm",
    "--pull",
    "never",
    "--network",
    "none",
    "--read-only",
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges",
    "--pids-limit",
    pidsLimit,
    "--memory",
    memory,
    "--user",
    user,
    "--mount",
    `type=bind,src=${opts.sourceDir},dst=/work/repo,readonly`,
    "--tmpfs",
    "/tmp:rw,nosuid,nodev,size=128m,mode=1777",
    "--workdir",
    "/work/repo",
    "--name",
    containerName,
  ];
  for (const key of ALLOWED_REPLAY_ENV_KEYS) {
    if (cleanEnv[key] !== undefined) {
      args.push("--env", `${key}=${cleanEnv[key]}`);
    }
  }
  args.push("--entrypoint", opts.argv[0], `${IMAGE_REPO}@${opts.image}`, ...opts.argv.slice(1));
  return validateDockerReplayArgs(args);
}

/** Fail closed if ANY required isolation flag is missing, if an extra/writable/docker-socket
 * mount is present, or if any env var outside ALLOWED_REPLAY_ENV_KEYS is passed.
 * @param {string[]} args
 * @returns {string[]} */
export function validateDockerReplayArgs(args) {
  if (!Array.isArray(args) || args.length < 20) {
    throw new Error("docker replay isolation args incomplete");
  }
  if (args[0] !== "run") throw new Error("docker replay must invoke run");
  const entryIdx = args.indexOf("--entrypoint");
  if (entryIdx < 0) throw new Error("docker replay missing --entrypoint");
  const dockerFlags = args.slice(0, entryIdx);
  if (!dockerFlags.includes("--rm")) throw new Error("docker replay missing --rm");
  if (!dockerFlags.includes("--read-only")) throw new Error("docker replay missing --read-only");

  /** @param {string} flag */
  const valueOf = (flag) => {
    const idx = dockerFlags.indexOf(flag);
    return idx >= 0 ? dockerFlags[idx + 1] : undefined;
  };
  /** @param {string} flag */
  const valuesOf = (flag) => {
    const out = [];
    for (let i = 0; i < dockerFlags.length; i++) {
      if (dockerFlags[i] === flag && dockerFlags[i + 1] !== undefined) out.push(dockerFlags[i + 1]);
    }
    return out;
  };

  if (valueOf("--pull") !== "never") throw new Error("docker replay must use --pull never");
  if (valueOf("--network") !== "none") throw new Error("docker replay must use --network none");
  if (valueOf("--cap-drop") !== "ALL") throw new Error("docker replay must use --cap-drop ALL");
  if (valueOf("--security-opt") !== "no-new-privileges") {
    throw new Error("docker replay must use --security-opt no-new-privileges");
  }
  if (!valueOf("--pids-limit")) throw new Error("docker replay missing --pids-limit");
  if (!valueOf("--memory")) throw new Error("docker replay missing --memory");
  const user = valueOf("--user");
  if (!user || user === "0" || user === "0:0" || user === "root") {
    throw new Error("docker replay must run as a non-root --user");
  }
  if (!valueOf("--tmpfs")) throw new Error("docker replay missing --tmpfs");
  if (valueOf("--workdir") !== "/work/repo") {
    throw new Error("docker replay must use fixed --workdir /work/repo");
  }
  if (!valueOf("--name")) throw new Error("docker replay missing --name");

  // Exactly one bind mount, readonly, never docker.sock.
  if (dockerFlags.includes("-v") || dockerFlags.includes("--volume")) {
    throw new Error("docker replay forbids -v/--volume mounts");
  }
  const mounts = valuesOf("--mount");
  if (mounts.length !== 1) {
    throw new Error("docker replay requires exactly one --mount");
  }
  const mount = mounts[0];
  if (/docker\.sock/i.test(mount)) {
    throw new Error("docker replay forbids docker.sock mount");
  }
  if (!mount.endsWith(",readonly") || !mount.includes("dst=/work/repo,")) {
    throw new Error("docker replay mount must be readonly at /work/repo");
  }

  // Only allowlisted env vars may be passed to the container.
  for (const envEntry of valuesOf("--env")) {
    const key = envEntry.split("=")[0];
    if (!ALLOWED_REPLAY_ENV_KEYS.includes(key)) {
      throw new Error(`docker replay forbids non-allowlisted env var: ${key}`);
    }
  }
  if (dockerFlags.includes("-e") || dockerFlags.includes("--env-file")) {
    throw new Error("docker replay forbids -e/--env-file flags");
  }

  return args;
}

/** Normalize CRLF to LF and return a sha256 digest of stdout.
 * @param {string} stdout
 * @returns {string} */
export function digestStdout(stdout) {
  const normalized = String(stdout ?? "").replace(/\r\n/g, "\n");
  return `sha256:${createHash("sha256").update(normalized, "utf8").digest("hex")}`;
}

/** Safe runner metadata included in replay.json. Never includes env vars or secret values.
 * @param {any} opts @param {number} at */
function runnerInfo(opts, at) {
  return {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    image: opts.image ?? null,
    head: opts.head ?? null,
    base: opts.base ?? null,
    workflowRunId: opts.workflowRunId ?? null,
    workflowJobId: opts.workflowJobId ?? null,
    replayUrl: opts.replayUrl ?? null,
    isolatedDocker: opts.isolatedDocker !== false,
    timestamp: new Date(at).toISOString(),
  };
}

/** Default docker runner using `docker run` and enforcing timeout via `docker kill`.
 * @param {string[]} args @param {{cwd:string, timeoutMs:number, dockerKill?:(name:string)=>Promise<any>}} opts */
async function defaultDockerRunner(args, opts) {
  const name = args[args.indexOf("--name") + 1];
  const killFn =
    opts.dockerKill ??
    (async (/** @type {string} */ cName) => {
      await exec("docker", ["kill", cName], { timeout: 10000 }).catch(() => {});
    });
  const timer = setTimeout(() => {
    void killFn(name);
  }, opts.timeoutMs);
  timer.unref();
  try {
    return await defaultRunCommand(["docker", ...args], {
      cwd: opts.cwd,
      env: { PATH: process.env.PATH ?? SAFE_PATH },
      maxOutputBytes: MAX_OUTPUT_BYTES,
      timeoutMs: opts.timeoutMs + 5000,
    });
  } finally {
    clearTimeout(timer);
  }
}

/** Replay a single signed proof record.
 * By default executes inside the pinned sdlc image container with validated docker isolation.
 * @param {any} record
 * @param {{
 *   anchor: string,
 *   at?: number,
 *   repo?: string,
 *   head?: string,
 *   base?: string,
 *   image?: string,
 *   contractHash?: string,
 *   recordContractHash?: string,
 *   headDir: string,
 *   baseDir?: string,
 *   timeoutMs?: number,
 *   env?: NodeJS.ProcessEnv,
 *   workflowRunId?: string,
 *   workflowJobId?: string,
 *   replayUrl?: string,
 *   compareStdout?: boolean,
 * }} options
 * @param {{
 *   dockerRunner?: (args:string[], opts:any)=>Promise<any>,
 *   dockerKill?: (name:string)=>Promise<any>,
 *   runCommand?: typeof defaultRunCommand,
 *   now?: () => number,
 * }} [deps] */
export async function replayRecord(record, options, deps = {}) {
  const now = deps.now ?? Date.now;
  const startedAt = options.at ?? now();
  const reqId = record?.requirement?.id ?? "unknown";
  const expectedExit =
    record?.result?.assertions?.find((/** @type {any} */ a) => a.field === "exitCode")?.expected ?? 0;
  const stdoutAssertion = record?.result?.assertions?.find(
    (/** @type {any} */ a) => a.field === "stdout",
  );
  const expectedStdoutDigest = stdoutAssertion
    ? digestStdout(stdoutAssertion.expected)
    : digestStdout(record?.result?.stdout ?? "");
  let id = "";
  try {
    id = recordId(record);
  } catch {
    id = "invalid";
  }

  const useDirectRunner = Boolean(deps.runCommand && !deps.dockerRunner);

  /** @param {"PASS" | "FAIL" | "EXCUSED"} verdict @param {string} reason @param {any} extra */
  const finish = (verdict, reason, extra = {}) => ({
    v: 1,
    recordId: id,
    requirementId: reqId,
    expectedExit,
    observedExit: extra.observedExit ?? null,
    expectedStdoutDigest,
    observedStdoutDigest: extra.observedStdoutDigest ?? null,
    verdict,
    reason,
    durationMs: Math.max(0, now() - startedAt),
    ...(options.contractHash ? { contractHash: options.contractHash } : {}),
    ...(extra.mainComparison ? { mainComparison: extra.mainComparison } : {}),
    runner: runnerInfo({ ...options, isolatedDocker: !useDirectRunner }, startedAt),
  });

  // 1. Verify signed record (signature, certificate, repo, head SHA, image).
  const verdict = verifyRecord(record, {
    anchor: options.anchor,
    at: startedAt,
    repo: options.repo,
    head: options.head,
    image: options.image,
  });
  if (!verdict.ok) {
    return finish("FAIL", verdict.message);
  }

  // 2. Verify contract hash match when present.
  const actualContractHash =
    options.recordContractHash ?? record?.enrollment?.contractHash ?? undefined;
  if (
    options.contractHash &&
    actualContractHash !== undefined &&
    actualContractHash !== options.contractHash
  ) {
    return finish("FAIL", "record contract hash mismatch");
  }

  const cleanEnv = buildCleanEnv(options.env);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const dockerKill =
    deps.dockerKill ??
    (async (/** @type {string} */ cName) => {
      await exec("docker", ["kill", cName], { timeout: 10000 }).catch(() => {});
    });

  /** Execute argv against a checkout dir either via hardened docker run or injected unit runCommand.
   * @param {string} sourceDir */
  const executeInDir = async (sourceDir) => {
    if (useDirectRunner) {
      return deps.runCommand(record.command.argv, {
        cwd: sourceDir,
        env: cleanEnv,
        maxOutputBytes: MAX_OUTPUT_BYTES,
        timeoutMs,
      });
    }
    const containerName = `sdlc-replay-${randomUUID()}`;
    const args = buildDockerReplayArgs({
      image: options.image ?? record.image,
      sourceDir,
      argv: record.command.argv,
      containerName,
      env: options.env,
    });
    const runner = deps.dockerRunner ?? defaultDockerRunner;
    const res = await runner(args, {
      cwd: sourceDir,
      timeoutMs,
      dockerKill,
    });
    if (res?.timedOut) {
      await dockerKill(containerName);
    }
    return res;
  };

  // 3. Re-execute the recorded command on the PR head checkout.
  let actual;
  try {
    actual = await executeInDir(options.headDir);
  } catch {
    return finish("FAIL", "replay execution error or timeout");
  }

  if (actual.error || actual.truncated) {
    return finish("FAIL", "replay execution error or timeout", {
      observedExit: actual.exitCode ?? null,
      observedStdoutDigest: digestStdout(actual.stdout ?? ""),
    });
  }

  const observedExit = actual.exitCode ?? null;
  const observedStdoutDigest = digestStdout(actual.stdout ?? "");
  const exitMatches = observedExit === expectedExit && actual.signal === null;
  const checkStdout = Boolean(stdoutAssertion) || options.compareStdout === true;
  const stdoutMatches = !checkStdout || observedStdoutDigest === expectedStdoutDigest;

  if (exitMatches && stdoutMatches) {
    return finish("PASS", "replayed exit code and output match recorded proof", {
      observedExit,
      observedStdoutDigest,
    });
  }

  const failureReason = !exitMatches
    ? `observed exit ${observedExit ?? "none"} differs from expected ${expectedExit}`
    : "observed normalized stdout digest differs from recorded proof";

  // 4. Explicit main-comparison second pass (item 81): EXCUSED only if the same check fails on main too.
  if (options.baseDir) {
    let baseActual;
    try {
      baseActual = await executeInDir(options.baseDir);
    } catch {
      return finish("FAIL", `${failureReason}; main-comparison pass errored`, {
        observedExit,
        observedStdoutDigest,
        mainComparison: { ran: true, cwd: options.baseDir, exitCode: null, failedOnMain: false, error: true },
      });
    }
    const baseExit = baseActual.exitCode ?? null;
    const baseStdoutDigest = digestStdout(baseActual.stdout ?? "");
    const baseMatchesExpected =
      !baseActual.error &&
      !baseActual.truncated &&
      baseExit === expectedExit &&
      baseActual.signal === null &&
      (!checkStdout || baseStdoutDigest === expectedStdoutDigest);
    const failedOnMain = !baseMatchesExpected && !baseActual.error;
    const mainComparison = {
      ran: true,
      cwd: options.baseDir,
      exitCode: baseExit,
      signal: baseActual.signal ?? null,
      stdoutDigest: baseStdoutDigest,
      failedOnMain,
    };
    if (failedOnMain) {
      return finish(
        "EXCUSED",
        `EXCUSED: ${failureReason}, and same check also failed on main (exit ${baseExit ?? "none"})`,
        { observedExit, observedStdoutDigest, mainComparison },
      );
    }
    return finish("FAIL", failureReason, {
      observedExit,
      observedStdoutDigest,
      mainComparison,
    });
  }

  return finish("FAIL", failureReason, { observedExit, observedStdoutDigest });
}

/** Replay a batch of records and optionally write `<REQ-ID>.replay.json` files to outDir.
 * @param {any[]} records
 * @param {any} options
 * @param {any} [deps] */
export async function replayRecords(records, options, deps = {}) {
  const results = [];
  if (options.outDir) {
    await mkdir(options.outDir, { recursive: true });
  }
  for (const record of records) {
    const result = await replayRecord(record, options, deps);
    results.push(result);
    if (options.outDir) {
      const safeReq = String(result.requirementId).replace(/[^A-Za-z0-9._-]/g, "_");
      const outPath = join(options.outDir, `${safeReq}.replay.json`);
      await writeFile(outPath, `${JSON.stringify(result, null, 2)}\n`, "utf8");
    }
  }
  const ok = results.every((r) => r.verdict === "PASS" || r.verdict === "EXCUSED");
  return { ok, results };
}
