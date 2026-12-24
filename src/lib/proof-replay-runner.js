// @ts-check
// JAM-359: trusted CI proof replay runner.
// Verifies signed machine records, re-executes recorded commands INSIDE the pinned sdlc image
// container via `docker run --rm --pull never` with strict isolation flags (no network,
// read-only root, --cap-drop ALL, no-new-privileges, pids/memory limits, non-root numeric user,
// single read-only bind mount of head checkout, tmpfs scratch, allowlisted env only, SAFE_PATH),
// always awaits `docker rm -f <name>` on timeout/overflow/error, optionally performs an explicit
// second pass on the base checkout for main-comparison (EXCUSED ONLY when base completed cleanly
// and failed with the exact same exit code, signal, and stdout digest), and writes replay.json.
import { createHash, randomUUID } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { recordId, validArgv, verifyRecord } from "./proof-record.js";
import { runCommand as defaultRunCommand } from "./proof-runtime.js";

const exec = promisify(execFile);
const DEFAULT_TIMEOUT_MS = 120000;
const MAX_OUTPUT_BYTES = 65536;
const MAX_SCAN_BYTES = 1024 * 1024;
const MAX_ERROR_REASON_LEN = 160;
const IMAGE_REPO = "ghcr.io/jamesmillerblog/agent-tools/sdlc";
export const SAFE_PATH = "/opt/agent-tools/node_modules/.bin:/usr/local/bin:/usr/bin:/bin";
const IMAGE_DIGEST = /^sha256:[a-f0-9]{64}$/;
const NON_ROOT_NUMERIC_USER = /^[1-9][0-9]*:[1-9][0-9]*$/;
const SAFE_CONTAINER_NAME = /^sdlc-replay-[a-zA-Z0-9-]+$/;
export const EXACT_TMPFS = "/tmp:rw,nosuid,nodev,size=128m,mode=1777";
const EXACT_MOUNT_RE = /^type=bind,src=\/[^,:\0\r\n]+,dst=\/work\/repo,readonly$/;

export const ALLOWED_REPLAY_ENV_KEYS = Object.freeze([
  "HOME",
  "CI",
  "NO_COLOR",
  "npm_config_offline",
  "npm_config_cache",
  "PATH",
]);

const SINGLE_VALUE_FLAGS = new Set([
  "--pull",
  "--network",
  "--cap-drop",
  "--security-opt",
  "--pids-limit",
  "--memory",
  "--user",
  "--mount",
  "--tmpfs",
  "--workdir",
  "--name",
]);

const BOOL_FLAGS = new Set(["--rm", "--read-only"]);

/** Build a minimal clean environment for replay execution. Always uses SAFE_PATH (never host PATH).
 * @param {NodeJS.ProcessEnv} [_baseEnv]
 * @returns {NodeJS.ProcessEnv} */
export function buildCleanEnv(_baseEnv = {}) {
  return {
    HOME: "/tmp",
    CI: "1",
    NO_COLOR: "1",
    npm_config_offline: "true",
    npm_config_cache: "/tmp/npm",
    PATH: SAFE_PATH,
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
  if (!validArgv(opts.argv)) {
    throw new Error("replay command argv invalid");
  }
  const cleanEnv = buildCleanEnv(opts.env);
  const containerName = opts.containerName ?? `sdlc-replay-${randomUUID()}`;
  if (!SAFE_CONTAINER_NAME.test(containerName)) {
    throw new Error("replay containerName invalid");
  }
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
    EXACT_TMPFS,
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
  return validateDockerReplayArgs(args, opts.image);
}

/** Fail closed using exact sequential argv parsing (never indexOf first-match):
 * - Rejects duplicate flags or duplicate --env keys
 * - Rejects any --flag=value form
 * - Rejects every unknown/privilege/namespace flag
 * - Requires non-root numeric uid:gid (--user)
 * - Requires exact single readonly bind mount at /work/repo (never docker.sock)
 * - Requires exact pinned digest image reference (no tags)
 * @param {string[]} args
 * @param {string} [expectedImage]
 * @returns {string[]} */
export function validateDockerReplayArgs(args, expectedImage) {
  if (!Array.isArray(args) || args.length < 20) {
    throw new Error("docker replay isolation args incomplete");
  }
  if (args[0] !== "run") throw new Error("docker replay must invoke run");
  const entryIdx = args.indexOf("--entrypoint");
  if (entryIdx < 0) throw new Error("docker replay missing --entrypoint");
  if (entryIdx + 2 >= args.length) {
    throw new Error("docker replay missing entrypoint command or image");
  }

  /** @type {Set<string>} */
  const seenBool = new Set();
  /** @type {Map<string, string>} */
  const seenSingle = new Map();
  /** @type {Map<string, string>} */
  const seenEnv = new Map();

  for (let i = 1; i < entryIdx; i++) {
    const token = args[i];
    if (typeof token !== "string" || !token.startsWith("-")) {
      throw new Error(`docker replay unexpected token before --entrypoint: ${token}`);
    }
    if (token.includes("=")) {
      throw new Error(`docker replay forbids --flag=value form: ${token}`);
    }
    if (BOOL_FLAGS.has(token)) {
      if (seenBool.has(token)) throw new Error(`docker replay duplicate flag: ${token}`);
      seenBool.add(token);
      continue;
    }
    if (SINGLE_VALUE_FLAGS.has(token)) {
      if (seenSingle.has(token)) throw new Error(`docker replay duplicate flag: ${token}`);
      const val = args[++i];
      if (val === undefined || i >= entryIdx) {
        throw new Error(`docker replay missing value for ${token}`);
      }
      seenSingle.set(token, val);
      continue;
    }
    if (token === "--env") {
      const entry = args[++i];
      if (typeof entry !== "string" || i >= entryIdx || !entry.includes("=")) {
        throw new Error("docker replay invalid --env entry");
      }
      const key = entry.split("=")[0];
      if (!ALLOWED_REPLAY_ENV_KEYS.includes(key)) {
        throw new Error(`docker replay forbids non-allowlisted env var: ${key}`);
      }
      if (seenEnv.has(key)) {
        throw new Error(`docker replay duplicate --env key: ${key}`);
      }
      seenEnv.set(key, entry.slice(key.length + 1));
      continue;
    }
    throw new Error(`docker replay forbids flag: ${token}`);
  }

  for (const flag of BOOL_FLAGS) {
    if (!seenBool.has(flag)) throw new Error(`docker replay missing ${flag}`);
  }
  for (const flag of SINGLE_VALUE_FLAGS) {
    if (!seenSingle.has(flag)) throw new Error(`docker replay missing ${flag}`);
  }

  if (seenSingle.get("--pull") !== "never") throw new Error("docker replay must use --pull never");
  if (seenSingle.get("--network") !== "none") throw new Error("docker replay must use --network none");
  if (seenSingle.get("--cap-drop") !== "ALL") throw new Error("docker replay must use --cap-drop ALL");
  if (seenSingle.get("--security-opt") !== "no-new-privileges") {
    throw new Error("docker replay must use --security-opt no-new-privileges");
  }
  if (!/^[1-9][0-9]*$/.test(seenSingle.get("--pids-limit") ?? "")) {
    throw new Error("docker replay invalid --pids-limit");
  }
  if (!/^[1-9][0-9]*[kmgKMG]?$/.test(seenSingle.get("--memory") ?? "")) {
    throw new Error("docker replay invalid --memory");
  }
  const user = seenSingle.get("--user") ?? "";
  if (!NON_ROOT_NUMERIC_USER.test(user)) {
    throw new Error(`docker replay must run as non-root numeric uid:gid user, got: ${user}`);
  }
  const mount = seenSingle.get("--mount") ?? "";
  if (
    /docker\.sock/i.test(mount) ||
    /^type=bind,src=\/var\/run(\/|[,])/.test(mount) ||
    !EXACT_MOUNT_RE.test(mount)
  ) {
    throw new Error("docker replay --mount must match exact single readonly bind at /work/repo");
  }
  const tmpfs = seenSingle.get("--tmpfs") ?? "";
  if (tmpfs !== EXACT_TMPFS) {
    throw new Error(`docker replay --tmpfs must equal ${EXACT_TMPFS}`);
  }
  if (seenSingle.get("--workdir") !== "/work/repo") {
    throw new Error("docker replay must use fixed --workdir /work/repo");
  }
  if (!SAFE_CONTAINER_NAME.test(seenSingle.get("--name") ?? "")) {
    throw new Error("docker replay invalid --name");
  }

  const imageRef = args[entryIdx + 2];
  const expectedPrefix = `${IMAGE_REPO}@sha256:`;
  if (!imageRef.startsWith(expectedPrefix) || !/^[a-f0-9]{64}$/.test(imageRef.slice(expectedPrefix.length))) {
    throw new Error(`docker replay image must be pinned digest under ${IMAGE_REPO}`);
  }
  if (expectedImage && imageRef !== `${IMAGE_REPO}@${expectedImage}`) {
    throw new Error("docker replay image does not match expected pinned digest");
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

/** Redact obvious token/secret patterns and bound error reasons to one safe line.
 * @param {unknown} raw
 * @returns {string} */
function sanitizeReplayErrorReason(raw) {
  const firstLine = String(raw ?? "").split(/\r?\n/, 1)[0].trim();
  const redacted = firstLine
    .replace(/\b(?:gh[pousr]_|github_pat_|lin_api_|sk-|xox[baprs]-)[A-Za-z0-9_-]+/g, "[redacted]")
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/[\x00-\x1f\x7f]+/g, " ")
    .trim();
  return redacted.slice(0, MAX_ERROR_REASON_LEN);
}

/** Format a thrown replay error without swallowing non-timeout diagnostics.
 * @param {unknown} err
 * @returns {string} */
function formatReplayError(err) {
  const raw = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  const safe = sanitizeReplayErrorReason(raw);
  if (!safe || /\btimeout\b|\btimed out\b/i.test(safe)) {
    return "replay execution error or timeout";
  }
  return `replay execution error: ${safe}`;
}

/** Format a non-clean replay result without leaking output or secrets.
 * @param {any} actual
 * @returns {string} */
function formatReplayFailure(actual) {
  if (actual?.timedOut) return "replay execution error or timeout";
  const safe = sanitizeReplayErrorReason(actual?.errorReason);
  if (safe) return `replay execution error: ${safe}`;
  if (actual?.truncated && !actual?.error) return "replay execution error: output truncated";
  return "replay execution error or timeout";
}

/** Shell-free bounded spawn strictly for the validated `docker run` wrapper argv.
 * Does not call `validArgv` (which forbids absolute paths in recorded commands such as
 * `--workdir /work/repo` and `--tmpfs /tmp:...`); validates docker isolation args instead.
 * @param {string[]} args
 * @param {{cwd:string, env:NodeJS.ProcessEnv, maxOutputBytes:number, timeoutMs:number}} options */
function spawnDocker(args, options) {
  validateDockerReplayArgs(args);
  return new Promise((resolve, reject) => {
    const child = spawn("docker", args, {
      cwd: options.cwd,
      env: options.env,
      shell: false,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });
    /** @type {Buffer[]} */
    const stdout = [];
    /** @type {Buffer[]} */
    const stderr = [];
    let size = 0;
    let overflow = false;
    let timeout = false;
    let spawnError = false;
    let spawnErrorCode = "";
    const kill = () => {
      try {
        if (process.platform !== "win32" && child.pid) {
          process.kill(-child.pid, "SIGKILL");
        } else {
          child.kill("SIGKILL");
        }
      } catch {}
    };
    const timer = setTimeout(() => {
      timeout = true;
      kill();
    }, options.timeoutMs);
    timer.unref();
    const collect =
      (/** @type {Buffer[]} */ target) => (/** @type {Buffer} */ chunk) => {
        size += chunk.length;
        if (size > MAX_SCAN_BYTES) {
          overflow = true;
          kill();
          return;
        }
        if (!overflow) target.push(Buffer.from(chunk));
      };
    child.stdout.on("data", collect(stdout));
    child.stderr.on("data", collect(stderr));
    child.on("error", (err) => {
      spawnError = true;
      const code = /** @type {NodeJS.ErrnoException} */ (err)?.code;
      if (typeof code === "string" && /^[A-Z0-9_]+$/.test(code)) {
        spawnErrorCode = code;
      }
    });
    child.on("close", (exitCode, signal) => {
      clearTimeout(timer);
      if (overflow) {
        reject(new Error("docker replay output exceeded scan budget"));
        return;
      }
      const out = Buffer.concat(stdout);
      const err = Buffer.concat(stderr);
      const utf8Valid = [out, err].every((bytes) =>
        Buffer.from(bytes.toString("utf8")).equals(bytes),
      );
      if (!utf8Valid) {
        reject(new Error("docker replay output encoding invalid"));
        return;
      }
      resolve({
        exitCode,
        signal,
        stdout: out.toString("utf8"),
        stderr: err.toString("utf8"),
        truncated: timeout || spawnError || size > options.maxOutputBytes,
        error: spawnError || timeout,
        timedOut: timeout,
        ...(spawnErrorCode ? { errorReason: `docker spawn failed (${spawnErrorCode})` } : {}),
      });
    });
  });
}

/** Default docker runner using `docker run` with neutral trusted cwd and `docker rm -f` cleanup.
 * @param {string[]} args @param {{cwd:string, timeoutMs:number, dockerRemove?:(name:string)=>Promise<any>, runCmd?:typeof defaultRunCommand}} opts */
export async function defaultDockerRunner(args, opts) {
  const name = args[args.indexOf("--name") + 1];
  const removeFn =
    opts.dockerRemove ??
    (async (/** @type {string} */ cName) => {
      await exec("docker", ["rm", "-f", cName], { timeout: 10000 }).catch(() => {});
    });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    void removeFn(name);
  }, opts.timeoutMs);
  timer.unref();
  try {
    const execOpts = {
      cwd: opts.cwd,
      env: { PATH: process.env.PATH ?? SAFE_PATH },
      maxOutputBytes: MAX_OUTPUT_BYTES,
      timeoutMs: opts.timeoutMs + 5000,
    };
    const res = opts.runCmd
      ? await opts.runCmd(["docker", ...args], execOpts)
      : await spawnDocker(args, execOpts);
    if (timedOut || res.error || res.truncated) {
      await removeFn(name);
    }
    return {
      ...res,
      error: res.error || timedOut,
      ...(timedOut ? { timedOut: true } : {}),
    };
  } catch (err) {
    await removeFn(name);
    throw err;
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
 *   receiptAt?: number,
 *   repo?: string,
 *   head?: string,
 *   base?: string,
 *   image?: string,
 *   contractHash?: string,
 *   recordContractHash?: string,
 *   headDir: string,
 *   baseDir?: string,
 *   trustedCwd?: string,
 *   timeoutMs?: number,
 *   env?: NodeJS.ProcessEnv,
 *   workflowRunId?: string,
 *   workflowJobId?: string,
 *   replayUrl?: string,
 *   compareStdout?: boolean,
 * }} options
 * @param {{
 *   dockerRunner?: (args:string[], opts:any)=>Promise<any>,
 *   dockerRemove?: (name:string)=>Promise<any>,
 *   dockerKill?: (name:string)=>Promise<any>,
 *   runCommand?: typeof defaultRunCommand,
 *   resolveReceiptAt?: (record:any)=>Promise<number|undefined>,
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
  const receiptAt =
    options.receiptAt !== undefined
      ? options.receiptAt
      : deps.resolveReceiptAt
        ? await deps.resolveReceiptAt(record)
        : undefined;
  const verdict = verifyRecord(record, {
    anchor: options.anchor,
    at: startedAt,
    ...(receiptAt !== undefined ? { receiptAt } : {}),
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
  const trustedCwd = options.trustedCwd ?? tmpdir();
  const dockerRemove =
    deps.dockerRemove ??
    deps.dockerKill ??
    (async (/** @type {string} */ cName) => {
      await exec("docker", ["rm", "-f", cName], { timeout: 10000 }).catch(() => {});
    });

  /** Execute argv against a checkout dir either via hardened docker run or injected unit runCommand.
   * Always awaits docker rm -f on timeout, truncation/overflow, or thrown error.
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
    let res;
    let failed = false;
    try {
      res = await runner(args, {
        cwd: trustedCwd,
        timeoutMs,
        dockerRemove,
      });
      if (res?.error || res?.truncated) failed = true;
      return res;
    } catch (err) {
      failed = true;
      throw err;
    } finally {
      if (failed) {
        await dockerRemove(containerName);
      }
    }
  };

  // 3. Re-execute the recorded command on the PR head checkout.
  let actual;
  try {
    actual = await executeInDir(options.headDir);
  } catch (err) {
    return finish("FAIL", formatReplayError(err));
  }

  if (actual.error || actual.truncated) {
    return finish("FAIL", formatReplayFailure(actual), {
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

  // 4. Explicit main-comparison second pass (item 81):
  // EXCUSED ONLY when base completed without truncation/error AND failed with the
  // SAME exit code, signal, and stdout digest (when stdout is checked).
  if (options.baseDir) {
    let baseActual;
    try {
      baseActual = await executeInDir(options.baseDir);
    } catch {
      return finish("FAIL", `${failureReason}; main-comparison pass errored`, {
        observedExit,
        observedStdoutDigest,
        mainComparison: { ran: true, exitCode: null, failedOnMain: false, error: true },
      });
    }
    const baseExit = baseActual.exitCode ?? null;
    const baseStdoutDigest = digestStdout(baseActual.stdout ?? "");
    const baseClean = !baseActual.error && !baseActual.truncated;
    const sameFailure =
      baseClean &&
      baseExit === observedExit &&
      (baseActual.signal ?? null) === (actual.signal ?? null) &&
      (!checkStdout || baseStdoutDigest === observedStdoutDigest);
    const mainComparison = {
      ran: true,
      exitCode: baseExit,
      signal: baseActual.signal ?? null,
      stdoutDigest: baseStdoutDigest,
      truncated: Boolean(baseActual.truncated),
      error: Boolean(baseActual.error),
      failedOnMain: sameFailure,
    };
    if (sameFailure) {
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
 * Fails closed on zero records (MUST-2).
 * @param {any[]} records
 * @param {any} options
 * @param {any} [deps] */
export async function replayRecords(records, options, deps = {}) {
  if (!Array.isArray(records) || records.length === 0) {
    return { ok: false, results: [], reason: "no proof records supplied; empty replay cannot pass" };
  }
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
