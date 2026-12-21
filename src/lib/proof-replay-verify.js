// @ts-check
// JAM-359: base-side verification of trusted CI proof replay runs and gate evaluation.
// Accepts ONLY workflow_run runs from trustedRef matching workflowPath and jobNamePrefix.
// Binds the PR head SHA via the verified target/manifest (never run.head_sha, which is main
// on a genuine workflow_run). Fails closed on non-ENOENT config errors and empty reqs.

const ALLOWED_CONFIG_KEYS = new Set([
  "v",
  "enabled",
  "workflowPath",
  "trustedRef",
  "allowedEvents",
  "jobNamePrefix",
  "pinnedImage",
]);

const WORKFLOW_PATH_RE = /^\.github\/workflows\/[A-Za-z0-9._-]+\.ya?ml$/;
const TRUSTED_REF_RE = /^refs\/heads\/[A-Za-z0-9._/-]+$/;
const JOB_PREFIX_RE = /^[A-Za-z0-9._-]+$/;
const IMAGE_DIGEST_RE = /^sha256:[a-f0-9]{64}$/;

export const DEFAULT_REPLAY_CONFIG = Object.freeze({
  v: 1,
  enabled: false,
  workflowPath: ".github/workflows/proof-replay.yml",
  trustedRef: "refs/heads/main",
  allowedEvents: ["workflow_run"],
  jobNamePrefix: "replay",
});

/** Load and strictly validate rules/proof-replay.json from the base branch.
 * Falls back to default-off ONLY on a clean ENOENT when the file has never existed.
 * Fails closed on any other read, parse, or validation error.
 * @param {(path:string)=>Promise<string|null>} readBase */
export async function loadReplayConfig(readBase) {
  let raw;
  try {
    raw = await readBase("rules/proof-replay.json");
  } catch (err) {
    if (err && typeof err === "object" && /** @type {any} */ (err).code === "ENOENT") {
      return { ...DEFAULT_REPLAY_CONFIG };
    }
    throw new Error("rules/proof-replay.json could not be read");
  }
  if (raw === null) return { ...DEFAULT_REPLAY_CONFIG };
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("rules/proof-replay.json must be a JSON object");
  }
  for (const key of Object.keys(parsed)) {
    if (!ALLOWED_CONFIG_KEYS.has(key)) {
      throw new Error(`rules/proof-replay.json unknown key: ${key}`);
    }
  }
  if (parsed.v !== 1 || typeof parsed.enabled !== "boolean") {
    throw new Error("rules/proof-replay.json requires v: 1 and boolean enabled");
  }
  const workflowPath = parsed.workflowPath ?? DEFAULT_REPLAY_CONFIG.workflowPath;
  if (typeof workflowPath !== "string" || !WORKFLOW_PATH_RE.test(workflowPath)) {
    throw new Error("rules/proof-replay.json invalid workflowPath");
  }
  const trustedRef = parsed.trustedRef ?? DEFAULT_REPLAY_CONFIG.trustedRef;
  if (typeof trustedRef !== "string" || !TRUSTED_REF_RE.test(trustedRef)) {
    throw new Error("rules/proof-replay.json invalid trustedRef");
  }
  const allowedEvents = parsed.allowedEvents ?? DEFAULT_REPLAY_CONFIG.allowedEvents;
  if (
    !Array.isArray(allowedEvents) ||
    allowedEvents.length !== 1 ||
    allowedEvents[0] !== "workflow_run"
  ) {
    throw new Error("rules/proof-replay.json allowedEvents must be ['workflow_run']");
  }
  const jobNamePrefix = parsed.jobNamePrefix ?? DEFAULT_REPLAY_CONFIG.jobNamePrefix;
  if (typeof jobNamePrefix !== "string" || !JOB_PREFIX_RE.test(jobNamePrefix)) {
    throw new Error("rules/proof-replay.json invalid jobNamePrefix");
  }
  const config = {
    v: 1,
    enabled: parsed.enabled,
    workflowPath,
    trustedRef,
    allowedEvents: ["workflow_run"],
    jobNamePrefix,
  };
  if (parsed.pinnedImage !== undefined) {
    if (typeof parsed.pinnedImage !== "string" || !IMAGE_DIGEST_RE.test(parsed.pinnedImage)) {
      throw new Error("rules/proof-replay.json invalid pinnedImage");
    }
    return { ...config, pinnedImage: parsed.pinnedImage };
  }
  return config;
}

/** Strictly parse a GitHub Actions job URL (optional `#step:<n>:<m>` fragment).
 * Rejects non-HTTPS, non-github.com, userinfo, queries, CR/LF, or missing job ID.
 * @param {any} rawUrl */
export function parseReplayUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl || /[\r\n]/.test(rawUrl)) return null;
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.hostname !== "github.com" ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.port
  ) {
    return null;
  }
  const match =
    /^\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/actions\/runs\/(\d+)\/job\/(\d+)$/.exec(
      parsed.pathname,
    );
  if (!match) return null;
  let step = null;
  if (parsed.hash) {
    const stepMatch = /^#step:(\d+):(\d+)$/.exec(parsed.hash);
    if (!stepMatch) return null;
    step = stepMatch[1];
  }
  const [, repo, runId, jobId] = match;
  return {
    repo,
    runId,
    jobId,
    step,
    canonicalUrl: `https://github.com/${repo}/actions/runs/${runId}/job/${jobId}`,
  };
}

/** Verify via the GitHub API that a replay URL belongs to this repo, trusted workflow_run
 * on trustedRef, matching workflowPath and jobNamePrefix, and job conclusion === "success".
 * PR head binding comes from options.manifestHeadSha (verified target), NOT run.head_sha.
 * @param {string} replayUrl
 * @param {{
 *   repo: string,
 *   headSha: string,
 *   manifestHeadSha?: string,
 *   trustedRef?: string,
 *   workflowPath?: string,
 *   jobNamePrefix?: string,
 *   allowedEvents?: string[],
 *   token?: string,
 *   apiUrl?: string,
 * }} options
 * @param {{ fetch?: typeof globalThis.fetch }} [deps] */
export async function verifyReplayRun(replayUrl, options, deps = {}) {
  const ref = parseReplayUrl(replayUrl);
  if (!ref) {
    return { ok: false, message: "SDLC_REPLAY_URL is missing or not a valid GitHub Actions job URL" };
  }
  if (ref.repo !== options.repo) {
    return {
      ok: false,
      message: `replay URL repo ${ref.repo} does not match expected repo ${options.repo}`,
    };
  }
  const fetchFn = deps.fetch ?? globalThis.fetch;
  const apiUrl = options.apiUrl ?? "https://api.github.com";
  const headers = {
    accept: "application/vnd.github+json",
    "user-agent": "sdlc-proof-replay-verify",
    ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
  };

  let run;
  let job;
  try {
    const runRes = await fetchFn(
      `${apiUrl}/repos/${ref.repo}/actions/runs/${ref.runId}`,
      { headers },
    );
    if (!runRes.ok) {
      return { ok: false, message: `replay run lookup failed (HTTP ${runRes.status})` };
    }
    run = await runRes.json();

    const jobRes = await fetchFn(
      `${apiUrl}/repos/${ref.repo}/actions/jobs/${ref.jobId}`,
      { headers },
    );
    if (!jobRes.ok) {
      return { ok: false, message: `replay job lookup failed (HTTP ${jobRes.status})` };
    }
    job = await jobRes.json();
  } catch {
    return { ok: false, message: "replay GitHub API verification unavailable" };
  }

  if (run?.repository?.full_name !== options.repo) {
    return { ok: false, message: "replay run repository does not match expected repo" };
  }
  const allowedEvents = options.allowedEvents ?? DEFAULT_REPLAY_CONFIG.allowedEvents;
  if (!allowedEvents.includes(run?.event) || run?.event !== "workflow_run") {
    return {
      ok: false,
      message: `replay run event ${run?.event ?? "missing"} is not an allowed trusted event`,
    };
  }
  const trustedRef = options.trustedRef ?? DEFAULT_REPLAY_CONFIG.trustedRef;
  const expectedBranch = trustedRef.replace(/^refs\/heads\//, "");
  if (run?.head_branch !== expectedBranch) {
    return {
      ok: false,
      message: `replay run branch ${run?.head_branch ?? "missing"} does not match trustedRef ${trustedRef}`,
    };
  }
  const workflowPath = options.workflowPath ?? DEFAULT_REPLAY_CONFIG.workflowPath;
  if (run?.path !== workflowPath) {
    return {
      ok: false,
      message: `replay run workflow path ${run?.path ?? "missing"} does not match trusted ${workflowPath}`,
    };
  }
  if (options.manifestHeadSha !== undefined && options.manifestHeadSha !== options.headSha) {
    return {
      ok: false,
      message: `replay manifest head SHA ${options.manifestHeadSha} does not match PR head ${options.headSha}`,
    };
  }
  if (String(job?.run_id) !== ref.runId) {
    return { ok: false, message: "replay job does not belong to the referenced run" };
  }
  const jobPrefix = options.jobNamePrefix ?? DEFAULT_REPLAY_CONFIG.jobNamePrefix;
  const jobName = String(job?.name ?? "");
  if (jobName !== jobPrefix && !jobName.startsWith(`${jobPrefix} `)) {
    return {
      ok: false,
      message: `replay job name "${jobName}" does not match trusted prefix "${jobPrefix}"`,
    };
  }
  if (job?.status !== "completed" || job?.conclusion !== "success") {
    return {
      ok: false,
      message: `replay job conclusion is ${job?.conclusion ?? "incomplete"}, expected success`,
    };
  }
  return {
    ok: true,
    message: `replay run ${ref.runId} job ${ref.jobId} verified`,
    runId: ref.runId,
    jobId: ref.jobId,
    step: ref.step,
    canonicalUrl: ref.canonicalUrl,
  };
}

/** Evaluate the proofs-required replay gate check.
 * Fails closed on empty requirements (MUST-2), PENDING records when enabled, or unverified run.
 * @param {{
 *   repo: string,
 *   headSha: string,
 *   manifestHeadSha?: string,
 *   requirements: string[],
 *   replayUrl?: string,
 *   replayResults?: any[],
 *   records?: any[],
 *   config?: any,
 *   token?: string,
 *   apiUrl?: string,
 * }} input
 * @param {{ fetch?: typeof globalThis.fetch }} [deps] */
export async function evaluateReplayGate(input, deps = {}) {
  const config = input.config ?? DEFAULT_REPLAY_CONFIG;
  if (!config.enabled) {
    return {
      name: "proof-replay",
      status: "skip",
      message: "proof replay enforcement disabled (rules/proof-replay.json enabled: false)",
    };
  }

  if (!Array.isArray(input.requirements) || input.requirements.length === 0) {
    return {
      name: "proof-replay",
      status: "fail",
      message: "no requirements supplied; empty replay cannot pass",
    };
  }

  // Records still marked replay: "PENDING" fail closed once the replay job is enabled.
  const pending = (input.records ?? [])
    .filter((rec) => rec?.replay === "PENDING")
    .map((rec) => rec?.requirement?.id ?? "unknown");
  if (pending.length) {
    return {
      name: "proof-replay",
      status: "fail",
      message: `proof replay is enabled, but record(s) still show replay PENDING: ${pending.join(", ")}`,
    };
  }

  const runCheck = await verifyReplayRun(
    input.replayUrl ?? "",
    {
      repo: input.repo,
      headSha: input.headSha,
      manifestHeadSha: input.manifestHeadSha ?? input.headSha,
      trustedRef: config.trustedRef,
      workflowPath: config.workflowPath,
      jobNamePrefix: config.jobNamePrefix,
      allowedEvents: config.allowedEvents,
      token: input.token,
      apiUrl: input.apiUrl,
    },
    deps,
  );
  if (!runCheck.ok) {
    return { name: "proof-replay", status: "fail", message: runCheck.message };
  }

  const results = input.replayResults ?? [];
  const problems = [];
  for (const reqId of input.requirements) {
    const matching = results.filter((r) => r?.requirementId === reqId);
    if (matching.length !== 1) {
      problems.push(`${reqId}: missing or duplicate replay result`);
      continue;
    }
    const r = matching[0];
    if (r.verdict === "PASS") continue;
    if (r.verdict === "EXCUSED") {
      if (r.mainComparison?.ran === true && r.mainComparison?.failedOnMain === true) {
        continue;
      }
      problems.push(`${reqId}: EXCUSED without main-comparison failure evidence`);
      continue;
    }
    problems.push(`${reqId}: replay verdict is ${r.verdict ?? "missing"}`);
  }

  if (problems.length) {
    return {
      name: "proof-replay",
      status: "fail",
      message: problems.join("; "),
    };
  }

  return {
    name: "proof-replay",
    status: "pass",
    message: `verified ${input.requirements.length} requirement replay(s) at ${runCheck.canonicalUrl}`,
  };
}
