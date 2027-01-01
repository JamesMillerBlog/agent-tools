// @ts-check
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CONTAINED_WORKER_TARGET,
  commandFor,
  judge,
  profileFor,
} from "../bin/lib/keith-computer.mjs";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const ROW = ["REQ-KEITH-04", "contained-worker", "container"];
const CTX = {
  container: "orca-mac-docker-keith-computer",
  correlationId: "corr-438",
  cli: "bin/container-computer.mjs",
};

describe("REQ-KCW-1: commandFor uses per-workspace target", () => {
  it("REQ-KCW-1 exports CONTAINED_WORKER_TARGET='workspace' and passes --on workspace", () => {
    expect(CONTAINED_WORKER_TARGET).toBe("workspace");
    const cmd = commandFor(ROW, CTX);
    const onIdx = cmd.argv.indexOf("--on");
    expect(onIdx).toBeGreaterThan(-1);
    expect(cmd.argv[onIdx + 1]).toBe("workspace");
    expect(cmd.argv).not.toContain("sdlc-computer");

    const customCmd = commandFor(ROW, { ...CTX, workerTarget: "ws-jam-438-1234" });
    expect(customCmd.argv[customCmd.argv.indexOf("--on") + 1]).toBe("ws-jam-438-1234");
  });
});

describe("REQ-KCW-2: judge stays aligned with commandFor", () => {
  it("REQ-KCW-2 accepts workspace target, rejects sdlc-computer, and honors ctx.workerTarget", () => {
    const pass = judge(
      ROW,
      { exitCode: 0, assertions: { verified: true }, evidence: { target: "workspace" } },
      { ...CTX, argv: [] },
    );
    expect(pass.status).toBe("PASS");

    const failRetired = judge(
      ROW,
      { exitCode: 0, assertions: { verified: true }, evidence: { target: "sdlc-computer" } },
      { ...CTX, argv: [] },
    );
    expect(failRetired.status).toBe("FAIL");
    expect(failRetired.evidence.failedBecause.join(" ")).toMatch(/workspace/i);

    const customCtx = { ...CTX, workerTarget: "ws-jam-438-1234", argv: [] };
    expect(
      judge(
        ROW,
        { exitCode: 0, assertions: { verified: true }, evidence: { target: "ws-jam-438-1234" } },
        customCtx,
      ).status,
    ).toBe("PASS");
    expect(
      judge(
        ROW,
        { exitCode: 0, assertions: { verified: true }, evidence: { target: "workspace" } },
        customCtx,
      ).status,
    ).toBe("FAIL");
  });
});

describe("REQ-KCW-3: profileFor preserves keith-computer and authtest-computer", () => {
  it("REQ-KCW-3 keeps keith-computer and authtest-computer intact", () => {
    expect(profileFor("keith-computer", "/cfg").kind).toBe("keith");
    expect(profileFor("authtest-computer", "/cfg").kind).toBe("authtest");
  });
});

describe("REQ-KCW-4: docs/keith-computer-runbook.md updated to workspace target", () => {
  it("REQ-KCW-4 updates contained-worker expectStdout to workspace instead of sdlc-computer", () => {
    const doc = readFileSync(join(REPO_ROOT, "docs/keith-computer-runbook.md"), "utf8");
    const line = doc.split("\n").find((l) => l.includes('"contained-worker"'));
    expect(line).toBeDefined();
    expect(line).not.toContain("sdlc-computer");
    expect(line).toContain("workspace");
  });
});
