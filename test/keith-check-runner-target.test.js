// @ts-check
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { CONTAINED_WORKER_TARGET, judge } from "../bin/lib/keith-computer.mjs";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const RUNNER_PATH = join(REPO_ROOT, "bin/lib/keith-check-runner.mjs");
const cleanups = [];

afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

function runContainedWorkerEndToEnd(workerTarget) {
  const dir = mkdtempSync(join(tmpdir(), "jam438-runner-"));
  cleanups.push(dir);
  const cfgPath = join(dir, "keith-checks.json");
  const runnerCopy = join(dir, "runner.mjs");

  const workerScript =
    workerTarget === null
      ? 'console.log(JSON.stringify({ ok: true }))'
      : `console.log(JSON.stringify({ target: ${JSON.stringify(workerTarget)} }))`;

  writeFileSync(
    cfgPath,
    JSON.stringify({
      "contained-worker": {
        argv: [process.execPath, "-e", workerScript, "{{on}}"],
      },
    }),
  );

  const src = readFileSync(RUNNER_PATH, "utf8");
  const patched = src.replaceAll(
    "/home/agent/bot-home/keith-checks.json",
    cfgPath.replace(/\\/g, "\\\\"),
  );
  expect(patched).not.toBe(src);
  writeFileSync(runnerCopy, patched);

  const proc = spawnSync(
    process.execPath,
    [runnerCopy, "contained-worker", "--on", CONTAINED_WORKER_TARGET],
    { encoding: "utf8" },
  );
  expect(proc.status, proc.stderr).toBe(0);
  const result = JSON.parse(proc.stdout.trim());
  const judged = judge(
    ["REQ-KEITH-04", "contained-worker", "keith-computer"],
    result,
    { correlationId: "cid-438", argv: ["docker", "exec", "contained-worker"] },
  );
  return { result, judged };
}

describe("REQ-KCW-5: keith-check-runner reports actual worker target to judge()", () => {
  it("REQ-KCW-5 passes for target workspace and fails for host, sdlc-computer, or missing target", () => {
    expect(CONTAINED_WORKER_TARGET).toBe("workspace");

    const ws = runContainedWorkerEndToEnd("workspace");
    expect(ws.result.evidence.target).toBe("workspace");
    expect(ws.judged.status).toBe("PASS");

    const host = runContainedWorkerEndToEnd("host");
    expect(host.result.evidence.target).toBe("host");
    expect(host.judged.status).toBe("FAIL");

    const old = runContainedWorkerEndToEnd("sdlc-computer");
    expect(old.result.evidence.target).toBe("sdlc-computer");
    expect(old.judged.status).toBe("FAIL");

    const missing = runContainedWorkerEndToEnd(null);
    expect(missing.result.evidence.target).not.toBe("workspace");
    expect(missing.judged.status).toBe("FAIL");
  });
});
