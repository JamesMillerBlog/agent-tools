// @ts-check
// JAM-359: base-side verification of trusted CI proof replay runs and gate evaluation.
// Verifies SDLC_REPLAY_URL belongs to this repo, this head SHA, a run created by the trusted
// workflow file path and event, and that the job conclusion is success.
// Also enforces the default-off config switch in rules/proof-replay.json.

export const DEFAULT_REPLAY_CONFIG = Object.freeze({
  v: 1,
  enabled: false,
  workflowPath: ".github/workflows/proof-replay.yml",
  trustedRef: "refs/heads/main",
  allowedEvents: ["workflow_run", "workflow_dispatch"],
  jobNamePrefix: "replay",
});

/** Load rules/proof-replay.json from the base branch. Falls back to default-off only if absent.
 * @param {(path:string)=>Promise<string|null>} readBase */
export async function loadReplayConfig(readBase) {
  let raw;
  try {
    raw = await readBase("rules/proof-replay.json");
  } catch {
    return { ...DEFAULT_REPLAY_CONFIG };
  }
  if (!raw) return { ...DEFAULT_REPLAY_CONFIG };
  const parsed = JSON.parse(raw);
  if (parsed?.v !== 1 || typeof parsed.enabled !== "boolean") {
    throw new Error("rules/proof-replay.json invalid");
  }
  return {
    ...DEFAULT_REPLAY_CONFIG,
    ...parsed,
    allowedEvents: Array.isArray(parsed.allowedEvents)
      ? parsed.allowedEvents
      : DEFAULT_REPLAY_CONFIG.allowedEvents,
  };
}

/** Strictly parse a GitHub Actions job URL (optional `#step:<n>:<m>` fragment).
 * Rejects non-HTTPS, non-github.com, userinfo, queries, or missing job ID.
 * @param {any} rawUrl */
export function parseReplayUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl) return null;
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

/** Verify via the GitHub API that a replay URL belongs to this repo, head SHA, trusted workflow
 * file path, allowed event, and a completed job with conclusion === "success".
 * @param {string} replayUrl
 * @param {{
 *   repo: string,
 *   headSha: string,
 *   workflowPath?: string,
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
  if (run?.head_sha !== options.headSha) {
    return {
      ok: false,
      message: `replay run head SHA ${run?.head_sha ?? "missing"} does not match PR head ${options.headSha}`,
    };
  }
  const workflowPath = options.workflowPath ?? DEFAULT_REPLAY_CONFIG.workflowPath;
  if (run?.path !== workflowPath) {
    return {
      ok: false,
      message: `replay run workflow path ${run?.path ?? "missing"} does not match trusted ${workflowPath}`,
    };
  }
  const allowedEvents = options.allowedEvents ?? DEFAULT_REPLAY_CONFIG.allowedEvents;
  if (!allowedEvents.includes(run?.event)) {
    return {
      ok: false,
      message: `replay run event ${run?.event ?? "missing"} is not an allowed trusted event`,
    };
  }
  if (String(job?.run_id) !== ref.runId) {
    return { ok: false, message: "replay job does not belong to the referenced run" };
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
 * When config.enabled is false (default), returns skip so open PRs do not break on landing.
 * When config.enabled is true, fails closed on PENDING, missing, failed, or unverified replay.
 * @param {{
 *   repo: string,
 *   headSha: string,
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
      workflowPath: config.workflowPath,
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
