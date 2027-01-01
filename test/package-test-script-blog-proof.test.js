// @ts-check
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = resolve(import.meta.dirname, "..");

describe("REQ-PTS-1: package.json test script runs blog-proof node:test files", () => {
  it("REQ-PTS-1 includes relay acceptance, blog-proof-container.test.mjs, blog-proof-vitest-config.test.mjs, and vitest run", () => {
    const pkg = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8"));
    const script = String(pkg?.scripts?.test ?? "");
    expect(script).toContain("node --test");
    expect(script).toContain("relay/private-page.acceptance.mjs");
    expect(script).toContain("test/blog-proof-container.test.mjs");
    expect(script).toContain("test/blog-proof-vitest-config.test.mjs");
    expect(script).toContain("vitest run");
  });
});
