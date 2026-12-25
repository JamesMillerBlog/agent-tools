// @ts-check
// JAM-359: trusted resolution of PR target and replay job-step URL for workflow_run ONLY.
// workflow_dispatch is disallowed (MUST-1). Validates CR/LF-free outputs (NICE-3) and
// paginates /actions/runs/{run_id}/jobs (NICE-8).
import { parseReplayUrl } from "./proof-replay-verify.js";
import { verifyTrustedBase } from "./contract-binding.js";

const SHA40 = /^[a-f0-9]{40}$/;
const SAFE_REF = /^[A-Za-z0-9._/-]+$/;

/** Resolve { prNumber, headSha, baseSha, baseRef } strictly from workflow_run.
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
 *   defaultBranch?: string,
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

  if (input.eventName !== "workflow_run") {
    return { ok: false, message: `unsupported replay trigger event: ${input.eventName}` };
  }
  const wr = input.event?.workflow_run;
  if (!wr) return { ok: false, message: "missing workflow_run payload" };
  const isDefaultBranchNoPr =
    Array.isArray(wr.pull_requests) &&
    wr.pull_requests.length === 0 &&
    typeof input.defaultBranch === "string" &&
    input.defaultBranch.length > 0 &&
    wr.head_branch === input.defaultBranch;
  if (wr.event !== "pull_request" && !(wr.event === "push" && isDefaultBranchNoPr)) {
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
  if (isDefaultBranchNoPr) {
    return {
      ok: true,
      skip: true,
      reason: `no pull request on default branch (${input.defaultBranch}); skipping proof replay`,
    };
  }
  const prs = wr.pull_requests;
  if (!Array.isArray(prs) || prs.length !== 1 || !Number.isSafeInteger(prs[0]?.number)) {
    return { ok: false, message: "workflow_run must reference exactly one PR" };
  }
  const prNumber = prs[0].number;
  const expectedHeadSha = wr.head_sha;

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
  if (
    !SHA40.test(pr?.base?.sha ?? "") ||
    typeof pr?.base?.ref !== "string" ||
    /[\r\n]/.test(pr.base.ref) ||
    !SAFE_REF.test(pr.base.ref)
  ) {
    return { ok: false, message: `PR ${prNumber} base SHA/ref missing or invalid` };
  }
  if (input.defaultBranch !== undefined) {
    const baseCheck = verifyTrustedBase({
      baseRef: pr.base.ref,
      defaultBranch: input.defaultBranch,
      baseSha: pr.base.sha,
    });
    if (!baseCheck.ok) {
      return { ok: false, message: baseCheck.reason };
    }
  }
  return {
    ok: true,
    prNumber,
    headSha: expectedHeadSha,
    baseSha: pr.base.sha,
    baseRef: pr.base.ref,
  };
}

/** Resolve the replay job URL with step number computed dynamically from paginated jobs API.
 * Validates the resulting URL with parseReplayUrl (rejects CR/LF or malformed URLs).
 * @param {{
 *   repo: string,
 *   runId: string,
 *   jobName: string,
 *   stepName: string,
 *   token?: string,
 *   apiUrl?: string,
 *   maxPages?: number,
 * }} input
 * @param {{ fetch?: typeof globalThis.fetch }} [deps] */
export async function resolveReplayJobUrl(input, deps = {}) {
  const fetchFn = deps.fetch ?? globalThis.fetch;
  const apiUrl = input.apiUrl ?? "https://api.github.com";
  const maxPages = input.maxPages ?? 10;
  const headers = {
    accept: "application/vnd.github+json",
    "user-agent": "sdlc-proof-replay",
    ...(input.token ? { authorization: `Bearer ${input.token}` } : {}),
  };

  let seen = 0;
  for (let page = 1; page <= maxPages; page++) {
    let data;
    try {
      const res = await fetchFn(
        `${apiUrl}/repos/${input.repo}/actions/runs/${input.runId}/jobs?per_page=100&page=${page}`,
        { headers },
      );
      if (!res.ok) return { ok: false, message: `jobs lookup failed (HTTP ${res.status})` };
      data = await res.json();
    } catch {
      return { ok: false, message: "jobs API unavailable" };
    }
    const jobs = Array.isArray(data?.jobs) ? data.jobs : [];
    const job = jobs.find((/** @type {any} */ j) => j?.name === input.jobName);
    if (job?.html_url) {
      const step = (job.steps ?? []).find((/** @type {any} */ s) => s?.name === input.stepName);
      if (!step || !Number.isSafeInteger(step.number)) {
        return { ok: false, message: `replay step "${input.stepName}" not found in job ${input.jobName}` };
      }
      const url = `${job.html_url}#step:${step.number}:1`;
      if (/[\r\n]/.test(url) || !parseReplayUrl(url)) {
        return { ok: false, message: "resolved replay URL is invalid" };
      }
      return {
        ok: true,
        url,
        jobId: String(job.id),
        stepNumber: step.number,
      };
    }
    seen += jobs.length;
    const total = Number(data?.total_count);
    if (jobs.length === 0 || (Number.isFinite(total) && seen >= total)) {
      break;
    }
  }
  return { ok: false, message: `replay job ${input.jobName} not found` };
}
