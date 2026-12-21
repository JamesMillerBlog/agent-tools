// @ts-check
// JAM-359: trusted resolution of PR target and replay job-step URL for workflow_run
// and workflow_dispatch replay jobs. Never falls back to main or hardcoded step numbers.

const SHA40 = /^[a-f0-9]{40}$/;

/** Resolve { prNumber, headSha, baseSha, baseRef } from workflow_run or workflow_dispatch.
 * For workflow_run:
 * - upstream event must be pull_request
 * - upstream head_repository must match repo (no fork heads)
 * - upstream workflow path/name must match expected trusted workflow
 * - upstream conclusion is NOT required to be success (proofs replay regardless)
 * - workflow_run.pull_requests must contain exactly one PR
 * - workflow_run.head_sha must equal the live PR head SHA from the GitHub API
 * @param {{
 *   eventName: string,
 *   event: any,
 *   repo: string,
 *   expectedWorkflowPath?: string,
 *   expectedWorkflowName?: string,
 *   token?: string,
 *   apiUrl?: string,
 * }} input
 * @param {{ fetch?: typeof globalThis.fetch }} [deps] */
export async function resolveReplayTarget(input, deps = {}) {
  const fetchFn = deps.fetch ?? globalThis.fetch;
  const apiUrl = input.apiUrl ?? "https://api.github.com";
  const headers = {
    accept: "application/vnd.github+json",
    "user-agent": "sdlc-proof-replay",
    ...(input.token ? { authorization: `Bearer ${input.token}` } : {}),
  };

  let prNumber;
  let expectedHeadSha;

  if (input.eventName === "workflow_run") {
    const wr = input.event?.workflow_run;
    if (!wr) return { ok: false, message: "missing workflow_run payload" };
    if (wr.event !== "pull_request") {
      return { ok: false, message: `workflow_run event ${wr.event ?? "missing"} is not pull_request` };
    }
    if (wr.head_repository?.full_name !== input.repo) {
      return {
        ok: false,
        message: `workflow_run head_repository ${wr.head_repository?.full_name ?? "missing"} does not match ${input.repo} (forks refused)`,
      };
    }
    if (
      (input.expectedWorkflowPath && wr.path !== input.expectedWorkflowPath) ||
      (input.expectedWorkflowName && wr.name !== input.expectedWorkflowName)
    ) {
      return {
        ok: false,
        message: `workflow_run workflow (${wr.path ?? "missing"} / ${wr.name ?? "missing"}) does not match trusted upstream workflow`,
      };
    }
    if (!SHA40.test(wr.head_sha ?? "")) {
      return { ok: false, message: "workflow_run head_sha missing or invalid" };
    }
    const prs = wr.pull_requests;
    if (!Array.isArray(prs) || prs.length !== 1 || !Number.isSafeInteger(prs[0]?.number)) {
      return { ok: false, message: "workflow_run must reference exactly one PR" };
    }
    prNumber = prs[0].number;
    expectedHeadSha = wr.head_sha;
  } else if (input.eventName === "workflow_dispatch") {
    const rawPr = Number(input.event?.inputs?.pr_number);
    const rawHead = input.event?.inputs?.expected_head_sha;
    if (!Number.isSafeInteger(rawPr) || rawPr < 1 || !SHA40.test(rawHead ?? "")) {
      return { ok: false, message: "workflow_dispatch requires pr_number and 40-hex expected_head_sha" };
    }
    prNumber = rawPr;
    expectedHeadSha = rawHead;
  } else {
    return { ok: false, message: `unsupported replay trigger event: ${input.eventName}` };
  }

  let pr;
  try {
    const res = await fetchFn(`${apiUrl}/repos/${input.repo}/pulls/${prNumber}`, { headers });
    if (!res.ok) return { ok: false, message: `PR ${prNumber} lookup failed (HTTP ${res.status})` };
    pr = await res.json();
  } catch {
    return { ok: false, message: `PR ${prNumber} GitHub API lookup unavailable` };
  }

  if (pr?.head?.repo?.full_name !== input.repo) {
    return { ok: false, message: `PR ${prNumber} head repo is not ${input.repo} (forks refused)` };
  }
  if (pr?.head?.sha !== expectedHeadSha) {
    return {
      ok: false,
      message: `head SHA mismatch: run head ${expectedHeadSha} != PR ${prNumber} current head ${pr?.head?.sha ?? "missing"}`,
    };
  }
  if (!SHA40.test(pr?.base?.sha ?? "") || !pr?.base?.ref) {
    return { ok: false, message: `PR ${prNumber} base SHA/ref missing or invalid` };
  }
  return {
    ok: true,
    prNumber,
    headSha: expectedHeadSha,
    baseSha: pr.base.sha,
    baseRef: pr.base.ref,
  };
}

/** Resolve the replay job URL with step number computed dynamically from the job steps API.
 * @param {{
 *   repo: string,
 *   runId: string,
 *   jobName: string,
 *   stepName: string,
 *   token?: string,
 *   apiUrl?: string,
 * }} input
 * @param {{ fetch?: typeof globalThis.fetch }} [deps] */
export async function resolveReplayJobUrl(input, deps = {}) {
  const fetchFn = deps.fetch ?? globalThis.fetch;
  const apiUrl = input.apiUrl ?? "https://api.github.com";
  let data;
  try {
    const res = await fetchFn(`${apiUrl}/repos/${input.repo}/actions/runs/${input.runId}/jobs`, {
      headers: {
        accept: "application/vnd.github+json",
        "user-agent": "sdlc-proof-replay",
        ...(input.token ? { authorization: `Bearer ${input.token}` } : {}),
      },
    });
    if (!res.ok) return { ok: false, message: `jobs lookup failed (HTTP ${res.status})` };
    data = await res.json();
  } catch {
    return { ok: false, message: "jobs API unavailable" };
  }
  const job = (data?.jobs ?? []).find((/** @type {any} */ j) => j?.name === input.jobName);
  if (!job?.html_url) return { ok: false, message: `replay job ${input.jobName} not found` };
  const step = (job.steps ?? []).find((/** @type {any} */ s) => s?.name === input.stepName);
  if (!step || !Number.isSafeInteger(step.number)) {
    return { ok: false, message: `replay step "${input.stepName}" not found in job ${input.jobName}` };
  }
  return {
    ok: true,
    url: `${job.html_url}#step:${step.number}:1`,
    jobId: String(job.id),
    stepNumber: step.number,
  };
}
