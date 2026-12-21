// @ts-check
// JAM-359: base-side verification of trusted CI proof replay runs and gate evaluation.
// Accepts ONLY workflow_run runs from trustedRef matching workflowPath and jobNamePrefix.
// Binds the run to the live PR head SHA and PR number via the replay manifest artifact
// downloaded from ref.runId through the GitHub Actions Artifacts API (NO local fallbacks).
// Fails closed on non-ENOENT config errors (and on ENOENT once requireConfig is true),
// and fails closed on empty requirements.

export const REPLAY_MANIFEST_ARTIFACT = "sdlc-proof-replay-manifest";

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
const SHA40_RE = /^[a-f0-9]{40}$/;

export const DEFAULT_REPLAY_CONFIG = Object.freeze({
  v: 1,
  enabled: false,
  workflowPath: ".github/workflows/proof-replay.yml",
  trustedRef: "refs/heads/main",
  allowedEvents: ["workflow_run"],
  jobNamePrefix: "replay",
});

/** Load and strictly validate rules/proof-replay.json from the base branch.
 * The "never existed" ENOENT fallback applies ONLY before first enablement (requireConfig: false).
 * Once enabled anywhere or when requireConfig is true, missing config fails closed.
 * @param {(path:string)=>Promise<string|null>} readBase
 * @param {{ requireConfig?: boolean }} [options] */
export async function loadReplayConfig(readBase, options = {}) {
  const requireConfig = options.requireConfig === true;
  let raw;
  try {
    raw = await readBase("rules/proof-replay.json");
  } catch (err) {
    if (
      !requireConfig &&
      err &&
      typeof err === "object" &&
      /** @type {any} */ (err).code === "ENOENT"
    ) {
      return { ...DEFAULT_REPLAY_CONFIG };
    }
    throw new Error("rules/proof-replay.json could not be read");
  }
  if (raw === null) {
    if (requireConfig) throw new Error("rules/proof-replay.json missing");
    return { ...DEFAULT_REPLAY_CONFIG };
  }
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

/** Fetch the uploaded replay manifest artifact for a specific runId via the GitHub API.
 * Requires exactly one non-expired artifact named REPLAY_MANIFEST_ARTIFACT.
 * @param {string} repo @param {string} runId
 * @param {{ token?: string, apiUrl?: string }} options
 * @param {{ fetch?: typeof globalThis.fetch, extractZipJson?: (buf:Buffer)=>any }} [deps] */
export async function fetchRunManifest(repo, runId, options, deps = {}) {
  const fetchFn = deps.fetch ?? globalThis.fetch;
  const apiUrl = options.apiUrl ?? "https://api.github.com";
  const headers = {
    accept: "application/vnd.github+json",
    "user-agent": "sdlc-proof-replay-verify",
    ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
  };
  const listRes = await fetchFn(
    `${apiUrl}/repos/${repo}/actions/runs/${runId}/artifacts`,
    { headers },
  );
  if (!listRes.ok) {
    throw new Error(`artifact list failed (HTTP ${listRes.status})`);
  }
  const data = await listRes.json();
  const matches = (data?.artifacts ?? []).filter(
    (/** @type {any} */ a) => a?.name === REPLAY_MANIFEST_ARTIFACT && a?.expired !== true,
  );
  if (matches.length !== 1) {
    throw new Error(`expected exactly 1 ${REPLAY_MANIFEST_ARTIFACT} artifact, found ${matches.length}`);
  }
  const dlRes = await fetchFn(
    `${apiUrl}/repos/${repo}/actions/artifacts/${matches[0].id}/zip`,
    { headers },
  );
  if (!dlRes.ok) {
    throw new Error(`artifact download failed (HTTP ${dlRes.status})`);
  }
  if (deps.extractZipJson) {
    const buf = Buffer.from(await dlRes.arrayBuffer());
    return deps.extractZipJson(buf);
  }
  // Default extraction using Node zlib/unzip for single-file artifact zip.
  const { mkdtemp, readFile, rm, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const exec = promisify(execFile);
  const dir = await mkdtemp(join(tmpdir(), "sdlc-replay-art-"));
  try {
    const zipPath = join(dir, "manifest.zip");
    await writeFile(zipPath, Buffer.from(await dlRes.arrayBuffer()));
    const out = (await exec("unzip", ["-p", zipPath, "replay-manifest.json"], { maxBuffer: 4 * 1024 * 1024 })).stdout;
    return JSON.parse(out);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Verify via the GitHub API that a replay URL belongs to this repo, trusted workflow_run
 * on trustedRef, matching workflowPath and jobNamePrefix, job conclusion === "success", AND
 * download the replay manifest artifact from ref.runId to bind the run to options.headSha
 * and options.prNumber. NO local fallbacks.
 * @param {string} replayUrl
 * @param {{
 *   repo: string,
 *   prNumber?: number,
 *   headSha: string,
 *   trustedRef?: string,
 *   workflowPath?: string,
 *   jobNamePrefix?: string,
 *   allowedEvents?: string[],
 *   token?: string,
 *   apiUrl?: string,
 * }} options
 * @param {{ fetch?: typeof globalThis.fetch, fetchManifest?: (repo:string, runId:string, options:any)=>Promise<any> }} [deps] */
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
  if (!SHA40_RE.test(options.headSha ?? "")) {
    return { ok: false, message: "expected PR head SHA missing or invalid" };
  }
  if (options.prNumber !== undefined && (!Number.isSafeInteger(options.prNumber) || options.prNumber < 1)) {
    return { ok: false, message: "expected PR number invalid" };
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

  // Bind runId to the live PR head SHA and PR number via the run's uploaded artifact manifest.
  const fetchManifest =
    deps.fetchManifest ??
    ((/** @type {string} */ r, /** @type {string} */ id, /** @type {any} */ o) =>
      fetchRunManifest(r, id, o, { fetch: fetchFn }));
  let manifest;
  try {
    manifest = await fetchManifest(ref.repo, ref.runId, { token: options.token, apiUrl });
  } catch {
    return { ok: false, message: "replay manifest artifact missing or unreadable for run" };
  }
  if (
    !manifest ||
    typeof manifest !== "object" ||
    !SHA40_RE.test(manifest.head ?? "") ||
    !Number.isSafeInteger(manifest.pr) ||
    typeof manifest.ok !== "boolean" ||
    typeof manifest.replayUrl !== "string" ||
    !Array.isArray(manifest.results) ||
    manifest.results.length === 0
  ) {
    return { ok: false, message: "replay manifest artifact missing required fields" };
  }
  if (manifest.ok !== true) {
    return { ok: false, message: "replay manifest reports ok !== true" };
  }
  if (manifest.head !== options.headSha) {
    return {
      ok: false,
      message: `replay manifest head SHA ${manifest.head} does not match PR head ${options.headSha}`,
    };
  }
  if (options.prNumber !== undefined && manifest.pr !== options.prNumber) {
    return {
      ok: false,
      message: `replay manifest PR ${manifest.pr} does not match expected PR ${options.prNumber}`,
    };
  }
  if (manifest.replayUrl !== replayUrl) {
    return { ok: false, message: "replay manifest replayUrl does not match SDLC_REPLAY_URL" };
  }
  for (const r of manifest.results) {
    if (r?.runner?.head !== options.headSha || r?.runner?.replayUrl !== replayUrl) {
      return {
        ok: false,
        message: `replay manifest result for ${r?.requirementId ?? "unknown"} has mismatched head or replayUrl`,
      };
    }
  }

  return {
    ok: true,
    message: `replay run ${ref.runId} job ${ref.jobId} verified`,
    runId: ref.runId,
    jobId: ref.jobId,
    step: ref.step,
    canonicalUrl: ref.canonicalUrl,
    manifest,
  };
}

/** Evaluate the proofs-required replay gate check.
 * Fails closed on empty requirements, PENDING records when enabled, unverified run/manifest,
 * or EXCUSED lacking clean matching mainComparison evidence.
 * @param {{
 *   repo: string,
 *   prNumber?: number,
 *   headSha: string,
 *   requirements: string[],
 *   replayUrl?: string,
 *   replayResults?: any[],
 *   records?: any[],
 *   config?: any,
 *   token?: string,
 *   apiUrl?: string,
 * }} input
 * @param {{ fetch?: typeof globalThis.fetch, fetchManifest?: (repo:string, runId:string, options:any)=>Promise<any> }} [deps] */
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
      prNumber: input.prNumber,
      headSha: input.headSha,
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
      const mc = r.mainComparison;
      if (
        mc?.ran === true &&
        mc?.failedOnMain === true &&
        mc?.truncated === false &&
        mc?.error === false &&
        mc?.exitCode === r.observedExit
      ) {
        continue;
      }
      problems.push(`${reqId}: EXCUSED without clean matching main-comparison failure evidence`);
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
