#!/usr/bin/env node
// Read-only check verifying that `.github/workflows/contract-gate.yml`
// (`pull_request_target`) is no longer blocked by GitHub's public-repo
// default Actions policy (`startup_failure` with 0 jobs created).
//
// Usage:
//   node patches/contract-gate-prt-policy/check-contract-gate-policy.mjs [owner/repo]
//
// Exit codes:
//   0 - Latest contract-gate pull_request_target run created jobs and did not end in startup_failure.
//   1 - Policy still blocks pull_request_target (startup_failure / 0 jobs) or no runs found.
//   2 - Usage or API error.

import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export const WORKFLOW_PATH = ".github/workflows/contract-gate.yml";
export const EXPECTED_EVENT = "pull_request_target";

export function evaluateContractGatePolicy({ repo, runs, latestJobsCount }) {
  const isPublic = repo?.private === false;
  const prtRuns = (runs ?? []).filter(
    (run) => run?.path === WORKFLOW_PATH && run?.event === EXPECTED_EVENT,
  );
  if (prtRuns.length === 0) {
    return {
      ok: false,
      reason: `no ${EXPECTED_EVENT} runs found for ${WORKFLOW_PATH}`,
      isPublic,
    };
  }
  const latest = prtRuns[0];
  if (latest.conclusion === "startup_failure") {
    return {
      ok: false,
      isPublic,
      runId: latest.id,
      conclusion: latest.conclusion,
      jobsCount: latestJobsCount ?? 0,
      reason: isPublic
        ? `latest ${EXPECTED_EVENT} run ${latest.id} ended in startup_failure with ${latestJobsCount ?? 0} jobs on a public repository — GitHub blocks pull_request_target by default unless an Actions event policy allows it for ${WORKFLOW_PATH}`
        : `latest ${EXPECTED_EVENT} run ${latest.id} ended in startup_failure with ${latestJobsCount ?? 0} jobs`,
    };
  }
  if ((latestJobsCount ?? 0) === 0) {
    return {
      ok: false,
      isPublic,
      runId: latest.id,
      conclusion: latest.conclusion ?? null,
      jobsCount: 0,
      reason: `latest ${EXPECTED_EVENT} run ${latest.id} created 0 jobs (conclusion=${latest.conclusion ?? "pending"})`,
    };
  }
  return {
    ok: true,
    isPublic,
    runId: latest.id,
    conclusion: latest.conclusion ?? null,
    jobsCount: latestJobsCount,
    reason: `latest ${EXPECTED_EVENT} run ${latest.id} started with ${latestJobsCount} job(s) (conclusion=${latest.conclusion ?? "pending"})`,
  };
}

function ghJson(endpoint) {
  const raw = execFileSync("gh", ["api", endpoint], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  return JSON.parse(raw);
}

function main() {
  const repoSlug = process.argv[2] ?? "JamesMillerBlog/agent-tools";
  if (!/^[^/\s]+\/[^/\s]+$/.test(repoSlug)) {
    console.error(`Invalid repo slug: ${repoSlug}`);
    process.exit(2);
  }
  try {
    const repo = ghJson(`repos/${repoSlug}`);
    const runsRes = ghJson(
      `repos/${repoSlug}/actions/workflows/contract-gate.yml/runs?per_page=10`,
    );
    const runs = runsRes.workflow_runs ?? [];
    const latest = runs.find(
      (r) => r.path === WORKFLOW_PATH && r.event === EXPECTED_EVENT,
    );
    let latestJobsCount = 0;
    if (latest) {
      const jobsRes = ghJson(
        `repos/${repoSlug}/actions/runs/${latest.id}/jobs`,
      );
      latestJobsCount = (jobsRes.jobs ?? []).length;
    }
    const result = evaluateContractGatePolicy({ repo, runs, latestJobsCount });
    console.log(JSON.stringify(result, null, 2));
    process.exit(result.ok ? 0 : 1);
  } catch (error) {
    console.error(error?.stderr?.toString?.() || error.message);
    process.exit(2);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main();
}
