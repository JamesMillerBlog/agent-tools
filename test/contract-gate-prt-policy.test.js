import { describe, expect, it } from "vitest";
import {
  EXPECTED_EVENT,
  WORKFLOW_PATH,
  evaluateContractGatePolicy,
} from "../patches/contract-gate-prt-policy/check-contract-gate-policy.mjs";

describe("check-contract-gate-policy", () => {
  it("reports failure when latest pull_request_target run is startup_failure with 0 jobs on public repo", () => {
    const result = evaluateContractGatePolicy({
      repo: { private: false },
      runs: [
        {
          id: 51069955695,
          path: WORKFLOW_PATH,
          event: EXPECTED_EVENT,
          conclusion: "startup_failure",
        },
      ],
      latestJobsCount: 0,
    });
    expect(result.ok).toBe(false);
    expect(result.isPublic).toBe(true);
    expect(result.jobsCount).toBe(0);
    expect(result.reason).toContain("blocks pull_request_target by default");
  });

  it("reports failure when no pull_request_target runs exist", () => {
    const result = evaluateContractGatePolicy({
      repo: { private: false },
      runs: [
        {
          id: 123,
          path: ".github/workflows/other.yml",
          event: "workflow_run",
          conclusion: "success",
        },
      ],
      latestJobsCount: 1,
    });
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("no pull_request_target runs found");
  });

  it("reports success when latest pull_request_target run creates jobs without startup_failure", () => {
    const result = evaluateContractGatePolicy({
      repo: { private: false },
      runs: [
        {
          id: 999999,
          path: WORKFLOW_PATH,
          event: EXPECTED_EVENT,
          conclusion: "success",
        },
      ],
      latestJobsCount: 2,
    });
    expect(result.ok).toBe(true);
    expect(result.runId).toBe(999999);
    expect(result.jobsCount).toBe(2);
  });

  it("reports failure when latest pull_request_target run creates 0 jobs even without startup_failure", () => {
    const result = evaluateContractGatePolicy({
      repo: { private: true },
      runs: [
        {
          id: 1000,
          path: WORKFLOW_PATH,
          event: EXPECTED_EVENT,
          conclusion: null,
        },
      ],
      latestJobsCount: 0,
    });
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("created 0 jobs");
  });
});
