// @ts-check
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonical } from "./proof-record.js";

const exec = promisify(execFile);
const digest = (bytes) =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
/** Exact deterministic failure identity; full output fingerprint, never whitespace/time scrubbing.
 * Stable test ID comes from machine check's explicit JSON output; arbitrary prose isn't evidence.
 * @param {any} record */
export function failureIdentity(record) {
  try {
    const output = JSON.parse(record.result.stdout);
    if (
      typeof output.testId !== "string" ||
      !output.testId ||
      output.testId.length > 512 ||
      record.result.status !== "FAIL"
    )
      return null;
    return {
      testId: output.testId,
      failureFingerprint: digest(canonical(record.result)),
    };
  } catch {
    return null;
  }
}
/** Read-only CI API. No GitHub mutation method exists in this adapter.
 * @param {string} path @param {string} [token] */
async function api(path, token = "") {
  const response = await fetch(`https://api.github.com${path}`, {
    redirect: "error",
    signal: AbortSignal.timeout(15000),
    headers: {
      accept: "application/vnd.github+json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
  });
  if (!response.ok) throw new Error("main CI evidence unavailable");
  return response.json();
}
/** Bounded archive transport. Token only sent to fixed API origin; fetch strips authorization on
 * cross-origin storage redirects. Never print upstream URLs, response bodies or credentials.
 * @param {string} path @param {string} [token] */
async function archive(path, token = "") {
  const response = await fetch(`https://api.github.com${path}`, {
    redirect: "follow",
    signal: AbortSignal.timeout(15000),
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
  if (!response.ok || !response.body)
    throw new Error("main CI artifact unavailable");
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 2 * 1024 * 1024) throw new Error("main CI artifact too large");
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}
/** Read one fixed member to bounded memory, never extract paths onto disk.
 * @param {Buffer} bytes */
async function readEvidence(bytes) {
  const dir = await mkdtemp(join(tmpdir(), "sdlc-main-evidence-"));
  try {
    const path = join(dir, "artifact.zip");
    await writeFile(path, bytes, { mode: 0o600 });
    const { stdout } = await exec("unzip", ["-p", path, "main-failure.json"], {
      encoding: "utf8",
      maxBuffer: 128 * 1024,
      timeout: 10000,
    });
    return JSON.parse(stdout);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
/** Resolve only independently obtained immutable CI run/job/artifact metadata on actual main.
 * Trusted base enrollment selects workflow ID/path/job/artifact name; PR cannot select run URL.
 * A matching baseline ONLY classifies regression; gate keeps requirement proof FAIL.
 * @param {any} proof @param {any} input @param {any} [dependencies] */
export async function resolveMainFailure(proof, input, dependencies = {}) {
  const policy = input.baselinePolicy;
  if (
    !policy ||
    !Number.isSafeInteger(policy.workflowId) ||
    policy.workflowId <= 0 ||
    !/^\.github\/workflows\/[A-Za-z0-9_.-]+\.ya?ml$/.test(
      policy.workflowPath,
    ) ||
    typeof policy.jobName !== "string" ||
    !policy.jobName ||
    !/^[A-Za-z0-9_.-]+$/.test(policy.artifactName)
  )
    return null;
  const request =
    dependencies.request ?? ((path) => api(path, dependencies.token));
  const download =
    dependencies.download ?? ((path) => archive(path, dependencies.token));
  const read = dependencies.readEvidence ?? readEvidence;
  try {
    const root = `/repos/${input.repo}`;
    const repository = await request(root);
    const main = await request(`${root}/git/ref/heads/main`);
    if (
      repository.full_name !== input.repo ||
      repository.default_branch !== "main" ||
      main.object?.sha !== input.main
    )
      return null;
    const list = await request(
      `${root}/actions/workflows/${policy.workflowId}/runs?branch=main&head_sha=${input.main}&event=push&status=failure&per_page=100`,
    );
    if (!Array.isArray(list.workflow_runs) || list.total_count > 100)
      return null;
    const identity = failureIdentity(proof);
    if (!identity) return null;
    for (const run of list.workflow_runs) {
      if (
        !Number.isSafeInteger(run.id) ||
        run.repository?.full_name !== input.repo ||
        run.workflow_id !== policy.workflowId ||
        run.path !== policy.workflowPath ||
        run.head_branch !== "main" ||
        run.head_sha !== input.main ||
        run.event !== "push" ||
        run.status !== "completed" ||
        run.conclusion !== "failure"
      )
        continue;
      const jobs = await request(
        `${root}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`,
      );
      const job = jobs.jobs?.find(
        (item) =>
          item.name === policy.jobName &&
          item.status === "completed" &&
          item.conclusion === "failure" &&
          Number.isSafeInteger(item.id) &&
          item.run_id === run.id &&
          item.head_sha === input.main,
      );
      if (!job || jobs.total_count > 100) continue;
      const artifacts = await request(
        `${root}/actions/runs/${run.id}/artifacts?per_page=100`,
      );
      if (artifacts.total_count > 100) continue;
      const matches =
        artifacts.artifacts?.filter(
          (item) =>
            item.name === policy.artifactName &&
            item.expired === false &&
            Number.isSafeInteger(item.id) &&
            item.workflow_run?.id === run.id &&
            item.workflow_run?.head_sha === input.main &&
            /^sha256:[a-f0-9]{64}$/.test(item.digest),
        ) ?? [];
      if (matches.length !== 1) continue;
      const artifact = matches[0];
      const bytes = await download(
        `${root}/actions/artifacts/${artifact.id}/zip`,
      );
      if (
        !Buffer.isBuffer(bytes) ||
        bytes.length > 2 * 1024 * 1024 ||
        digest(bytes) !== artifact.digest
      )
        continue;
      const evidence = await read(bytes);
      if (
        evidence.v !== 1 ||
        evidence.repo !== input.repo ||
        evidence.head !== input.main ||
        evidence.image !== input.image ||
        canonical(evidence.command) !== canonical(proof.command) ||
        evidence.jobId !== job.id ||
        evidence.testId !== identity.testId ||
        evidence.failureFingerprint !== identity.failureFingerprint ||
        evidence.result?.status !== "FAIL" ||
        digest(canonical(evidence.result)) !== identity.failureFingerprint
      )
        continue;
      return {
        trusted: true,
        source: "github-actions",
        repo: input.repo,
        ref: "refs/heads/main",
        head: input.main,
        runId: run.id,
        jobId: job.id,
        artifactId: artifact.id,
        artifactDigest: artifact.digest,
        workflowId: policy.workflowId,
        conclusion: "failure",
        image: input.image,
        command: proof.command,
        testId: evidence.testId,
        failureFingerprint: evidence.failureFingerprint,
        prTestId: identity.testId,
        prFailureFingerprint: identity.failureFingerprint,
      };
    }
  } catch {
    /* Any missing API permission, stale run, artifact or parse error is no exception. */
  }
  return null;
}
