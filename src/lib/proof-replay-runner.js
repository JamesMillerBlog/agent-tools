// @ts-check
// JAM-359: trusted CI proof replay runner.
// Verifies signed machine records, re-executes recorded commands in a clean environment
// (no secrets, fixed working dir, bounded timeout/output), optionally performs an explicit
// second pass on the base checkout for main-comparison (EXCUSED only when the same check
// fails on main too), and writes a per-requirement replay.json — never printing env.
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { recordId, verifyRecord } from "./proof-record.js";
import { runCommand as defaultRunCommand } from "./proof-runtime.js";

const DEFAULT_TIMEOUT_MS = 120000;
const MAX_OUTPUT_BYTES = 65536;
const SAFE_PATH = "/opt/agent-tools/node_modules/.bin:/usr/local/bin:/usr/bin:/bin";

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
    timestamp: new Date(at).toISOString(),
  };
}

/** Replay a single signed proof record.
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
 *   runCommand?: typeof defaultRunCommand,
 *   now?: () => number,
 * }} [deps] */
export async function replayRecord(record, options, deps = {}) {
  const now = deps.now ?? Date.now;
  const runCmd = deps.runCommand ?? defaultRunCommand;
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
    runner: runnerInfo(options, startedAt),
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

  // 3. Re-execute the recorded command on the PR head checkout with a clean environment.
  const cleanEnv = buildCleanEnv(options.env);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let actual;
  try {
    actual = await runCmd(record.command.argv, {
      cwd: options.headDir,
      env: cleanEnv,
      maxOutputBytes: MAX_OUTPUT_BYTES,
      timeoutMs,
    });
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
      baseActual = await runCmd(record.command.argv, {
        cwd: options.baseDir,
        env: cleanEnv,
        maxOutputBytes: MAX_OUTPUT_BYTES,
        timeoutMs,
      });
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
