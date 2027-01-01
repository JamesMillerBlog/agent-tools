// @ts-check
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { COMPUTERS } from "../bin/computer-bridge-supervise.mjs";
import { planWorkerStart } from "../bin/lib/start-agent.mjs";
import { profileFor } from "../bin/lib/keith-computer.mjs";

const REPO_ROOT = resolve(import.meta.dirname, "..");

describe("REQ-RET-1: computer-bridge-supervise removes sdlc-computer", () => {
  it("REQ-RET-1 removes sdlc-computer from COMPUTERS while keeping keith-computer", () => {
    expect(COMPUTERS).not.toContain("sdlc-computer");
    expect(COMPUTERS).toContain("keith-computer");
  });
});

describe("REQ-RET-2: start-agent refuses retired --target sdlc-computer", () => {
  it("REQ-RET-2 throws a clear retirement error for --target sdlc-computer pointing to workspace", () => {
    expect(() =>
      planWorkerStart(
        {
          target: "sdlc-computer",
          ticket: "JAM-433",
          repo: "JamesMillerBlog/agent-tools",
          item: "1",
          spec: "spec.md",
        },
        null,
        "abc123",
      ),
    ).toThrow(/retired|workspace/i);
  });
});

describe("REQ-RET-3: contained publish route remains independent of sdlc-computer", () => {
  it("REQ-RET-3 keeps src/commands/push-from-container.js free of orca-mac-docker-computer and sdlc-computer", () => {
    const pub = readFileSync(join(REPO_ROOT, "src/commands/push-from-container.js"), "utf8");
    expect(pub).not.toContain("orca-mac-docker-computer");
    expect(pub).not.toContain("sdlc-computer");
  });
});

describe("REQ-RET-4: keith-computer and authtest-computer profiles stay intact", () => {
  it("REQ-RET-4 preserves keith-computer and authtest-computer in profileFor", () => {
    expect(profileFor("keith-computer", "/cfg").kind).toBe("keith");
    expect(profileFor("authtest-computer", "/cfg").kind).toBe("authtest");
  });
});

describe("REQ-RET-5: docs/computer.md documents sdlc-computer retirement and workspace replacement", () => {
  it("REQ-RET-5 documents sdlc-computer retirement and workspace-agent / --target workspace in docs/computer.md", () => {
    const comp = readFileSync(join(REPO_ROOT, "docs/computer.md"), "utf8");
    expect(comp).toMatch(/retired/i);
    expect(comp).toMatch(/workspace-agent|--target workspace/);
  });
});
