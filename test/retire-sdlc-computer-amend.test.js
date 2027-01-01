// @ts-check
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { main, planWorkerStart } from "../bin/lib/start-agent.mjs";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const cleanups = [];

afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

describe("REQ-RET-6: early rejection and JAM-439 replacement guidance in start-agent.mjs", () => {
  it("REQ-RET-6 rejects --target sdlc-computer in main() before readMarker/docker checks and points to node bin/workspace-agent.mjs with JAM-439 flags", async () => {
    const dir = mkdtempSync(join(tmpdir(), "jam433-amend-"));
    cleanups.push(dir);
    const spec = join(dir, "task.md");
    writeFileSync(spec, "Task spec\n");

    // planWorkerStart message points to workspace-agent.mjs with task-delivery flags
    let planErr;
    try {
      planWorkerStart(
        {
          target: "sdlc-computer",
          ticket: "JAM-433",
          repo: "JamesMillerBlog/agent-tools",
          item: "1",
          spec,
        },
        null,
        "abc123",
      );
    } catch (err) {
      planErr = err instanceof Error ? err.message : String(err);
    }
    expect(planErr).toBeDefined();
    expect(planErr).toMatch(/retired/i);
    expect(planErr).toMatch(/node\s+bin\/workspace-agent\.mjs/);
    expect(planErr).toMatch(/--ticket/);
    expect(planErr).toMatch(/--repo/);
    expect(planErr).toMatch(/--harness/);
    expect(planErr).toMatch(/--spec-file|--spec-stdin/);

    // main() rejects BEFORE reading marker or checking container running
    await expect(
      main(
        [
          "--target", "sdlc-computer",
          "--ticket", "JAM-433",
          "--repo", "JamesMillerBlog/agent-tools",
          "--item", "1",
          "--spec-file", spec,
        ],
        {
          approveContract: async () => ({ ok: true }),
        },
      ),
    ).rejects.toThrow(/retired[\s\S]*workspace-agent\.mjs/i);

    const src = readFileSync(join(REPO_ROOT, "bin/lib/start-agent.mjs"), "utf8");
    expect(src).not.toMatch(/deprecated for parallel builders/i);
    const mainIdx = src.indexOf("export async function main(");
    expect(mainIdx).toBeGreaterThan(-1);
    const mainBody = src.slice(mainIdx);
    const retireIdx = mainBody.indexOf("sdlc-computer");
    const readMarkerIdx = mainBody.indexOf("readMarker(");
    expect(retireIdx).toBeGreaterThan(-1);
    expect(readMarkerIdx).toBeGreaterThan(retireIdx);
  });
});

describe("REQ-RET-7: docs/computer.md examples and docs/computer-bridge-supervisor.md", () => {
  it("REQ-RET-7 replaces sdlc-computer command examples in docs/computer.md and narrows supervisor docs to keith-computer only", () => {
    const comp = readFileSync(join(REPO_ROOT, "docs/computer.md"), "utf8");
    expect(comp).not.toMatch(/orca\s+repo\s+list\s+--environment\s+sdlc-computer/);
    expect(comp).not.toMatch(/worker-start\s+--on\s+sdlc-computer/);
    expect(comp).not.toMatch(/bin\/start-agent\s+--target\s+sdlc-computer/);
    expect(comp).toMatch(/node\s+bin\/workspace-agent\.mjs/);
    expect(comp).toMatch(/--spec-file|--spec-stdin/);

    const sup = readFileSync(join(REPO_ROOT, "docs/computer-bridge-supervisor.md"), "utf8");
    expect(sup).not.toMatch(/For each of `sdlc-computer` and `keith-computer`/i);
    expect(sup).toContain("keith-computer");
    expect(sup).toMatch(/does not restart|will not restart|no longer/i);
  });
});
