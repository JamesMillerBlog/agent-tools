// @ts-check
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { canonical } from "../src/lib/proof-record.js";
import {
  failureIdentity,
  resolveMainFailure,
} from "../src/lib/proof-baseline.js";
const MAIN = "a".repeat(40);
const IMAGE = `sha256:${"b".repeat(64)}`;
const hash = (value) =>
  `sha256:${createHash("sha256").update(value).digest("hex")}`;
function fixture() {
  const proof = {
    command: { argv: ["node", "test/check.mjs"], cwd: "." },
    result: {
      exitCode: 1,
      stdout: JSON.stringify({ testId: "model-selection:wrong-model" }),
      stderr: "",
      signal: null,
      status: "FAIL",
      truncated: false,
      assertions: [{ field: "exitCode", expected: 0, actual: 1, pass: false }],
    },
  };
  const input = {
    repo: "owner/repo",
    main: MAIN,
    image: IMAGE,
    baselinePolicy: {
      workflowId: 42,
      workflowPath: ".github/workflows/main-proof-baseline.yml",
      jobName: "baseline",
      artifactName: "sdlc-main-failures",
    },
  };
  const bytes = Buffer.from("synthetic zip transport");
  const run = {
    id: 123,
    workflow_id: 42,
    repository: { full_name: "owner/repo" },
    path: input.baselinePolicy.workflowPath,
    head_branch: "main",
    head_sha: MAIN,
    event: "push",
    status: "completed",
    conclusion: "failure",
  };
  const job = {
    id: 234,
    run_id: 123,
    head_sha: MAIN,
    name: "baseline",
    status: "completed",
    conclusion: "failure",
  };
  const artifact = {
    id: 345,
    name: "sdlc-main-failures",
    expired: false,
    workflow_run: { id: 123, head_sha: MAIN },
    digest: hash(bytes),
  };
  const evidence = {
    v: 1,
    repo: "owner/repo",
    head: MAIN,
    image: IMAGE,
    command: proof.command,
    result: proof.result,
    jobId: job.id,
    ...failureIdentity(proof),
  };
  const request = vi.fn(async (path) => {
    if (path === "/repos/owner/repo")
      return { full_name: "owner/repo", default_branch: "main" };
    if (path.endsWith("/git/ref/heads/main")) return { object: { sha: MAIN } };
    if (path.includes("/workflows/42/runs?"))
      return { total_count: 1, workflow_runs: [run] };
    if (path.includes("/runs/123/jobs?"))
      return { total_count: 1, jobs: [job] };
    if (path.includes("/runs/123/artifacts?"))
      return { total_count: 1, artifacts: [artifact] };
    throw new Error("unrecognized read-only endpoint");
  });
  const dependencies = {
    request,
    download: vi.fn(async () => bytes),
    readEvidence: vi.fn(async () => evidence),
  };
  return { proof, input, run, job, artifact, evidence, dependencies };
}
describe("REQ-PROOF-5 independent read-only main CI evidence resolver", () => {
  it("binds actual default-branch SHA, workflow, failing run/job, immutable artifact digest and exact check identity", async () => {
    const f = fixture();
    expect(
      await resolveMainFailure(f.proof, f.input, f.dependencies),
    ).toMatchObject({
      trusted: true,
      source: "github-actions",
      runId: 123,
      jobId: 234,
      artifactId: 345,
      head: MAIN,
    });
    expect(f.dependencies.download).toHaveBeenCalledWith(
      "/repos/owner/repo/actions/artifacts/345/zip",
    );
    expect(
      f.dependencies.request.mock.calls.every(
        (call) => !/delete|dispatch|rerun/.test(call[0]),
      ),
    ).toBe(true);
  });
  it.each([
    "wrong-main",
    "wrong-workflow",
    "successful-run",
    "wrong-job",
    "expired",
    "wrong-digest",
    "wrong-image",
    "wrong-command",
    "wrong-test",
    "wrong-fingerprint",
  ])("refuses %s without granting baseline exception", async (variant) => {
    const f = fixture();
    if (variant === "wrong-main") f.input.main = "d".repeat(40);
    if (variant === "wrong-workflow") f.run.workflow_id = 99;
    if (variant === "successful-run") f.run.conclusion = "success";
    if (variant === "wrong-job") f.job.head_sha = "d".repeat(40);
    if (variant === "expired") f.artifact.expired = true;
    if (variant === "wrong-digest")
      f.artifact.digest = `sha256:${"d".repeat(64)}`;
    if (variant === "wrong-image")
      f.evidence.image = `sha256:${"d".repeat(64)}`;
    if (variant === "wrong-command")
      f.evidence.command = { argv: ["node", "different.mjs"], cwd: "." };
    if (variant === "wrong-test") f.evidence.testId = "other";
    if (variant === "wrong-fingerprint")
      f.evidence.failureFingerprint = "other";
    expect(
      await resolveMainFailure(f.proof, f.input, f.dependencies),
    ).toBeNull();
  });
  it("requires enrollment and deterministic test identity, never prose or trusted boolean", async () => {
    const f = fixture();
    expect(
      await resolveMainFailure(
        f.proof,
        { ...f.input, baselinePolicy: undefined },
        f.dependencies,
      ),
    ).toBeNull();
    expect(
      failureIdentity({
        result: {
          status: "FAIL",
          stdout: "pre-existing on main; trusted=true",
        },
      }),
    ).toBeNull();
    f.dependencies.request.mockRejectedValue(new Error("API refused"));
    expect(
      await resolveMainFailure(f.proof, f.input, f.dependencies),
    ).toBeNull();
  });
});
