// @ts-check
// patches/proof-layout/gate.patch applied to a scratch copy of src/: the real patched
// `sdlc ci gate` runs the proof-layout check (REQ-PROOF-8). Locked ci.js in this tree is untouched.
// Fixture records only; DEMO-ONLY signing material generated in memory.
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { generateKeyPair, issueCert } from "../src/lib/attest.js";
import { evaluateResult, recorderKey, signRecord } from "../src/lib/proof-record.js";

const repoDir = new URL("..", import.meta.url).pathname;
const NOW = 1800000000000;
const REPO = "owner/repo";
const PROOFS_COMMIT = "c".repeat(40);
const RECORD_URL = `https://github.com/${REPO}/blob/${PROOFS_COMMIT}/7/record.json`;
const ca = generateKeyPair();
const container = generateKeyPair();
const cert = issueCert({ caPem: ca.privatePem, repo: REPO, cid: "d".repeat(64), pub: container.publicB64, now: NOW });
const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...args) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...args], { cwd, encoding: "utf8" }).trim();

/** Scratch tree: real src/ with the admin patch applied unless it already landed. */
async function patched() {
  const dir = mkdtempSync(join(tmpdir(), "layout-patch-"));
  cpSync(join(repoDir, "src"), join(dir, "src"), { recursive: true });
  symlinkSync(join(repoDir, "node_modules"), join(dir, "node_modules"));
  writeFileSync(join(dir, "package.json"), '{"type":"module"}');
  const landed = readFileSync(join(dir, "src/commands/ci.js"), "utf8").includes("proofLayoutCheck");
  if (!landed) execFileSync("git", ["apply", join(repoDir, "patches/proof-layout/gate.patch")], { cwd: dir });
  return import(pathToFileURL(join(dir, "src/commands/ci.js")).href);
}

/** Real git history with a 40-line source file; returns cwd and head. */
function history() {
  const cwd = mkdtempSync(join(tmpdir(), "layout-hist-"));
  git(cwd, "init", "-q");
  mkdirSync(join(cwd, ".sdlc"));
  writeFileSync(join(cwd, ".sdlc/protected-paths"), "web/e2e/**\n");
  mkdirSync(join(cwd, "src/lib"), { recursive: true });
  writeFileSync(join(cwd, "src/lib/model.js"), "x\n".repeat(40));
  git(cwd, "add", "-A");
  git(cwd, "commit", "-qm", "base");
  const base = git(cwd, "rev-parse", "HEAD");
  writeFileSync(join(cwd, "b.txt"), "b\n");
  git(cwd, "add", "-A");
  git(cwd, "commit", "-qm", "head");
  return { cwd, base, head: git(cwd, "rev-parse", "HEAD") };
}
/** @param {string} head @param {any} [presentation] @param {any} [over] */
function signed(head, presentation = {}, over = {}) {
  const key = recorderKey(container.privatePem, cert, REPO, ca.publicB64, NOW);
  return signRecord(
    {
      v: 1,
      requirement: { id: "REQ-PROOF-8", text: "Layout enforced by tools." },
      claim: "Fixture claim (demo-only)",
      repo: REPO,
      head,
      image: `sha256:${"b".repeat(64)}`,
      presentation: {
        evidence: ["It ran."],
        whyItProves: "Because it ran. Not covered: production.",
        notCovered: "production enrollment",
        sources: [{ path: "src/lib/model.js", start: 10, end: 20 }],
        media: [],
        visual: false,
        expectedFail: false,
        ...presentation,
      },
      createdAt: NOW,
      command: { argv: ["node", "check.mjs"], cwd: "." },
      result: evaluateResult({ exitCode: 0, stdout: "", stderr: "" }),
      cert,
      ...over,
    },
    key,
  );
}
/** @param {string} cwd @param {string} base @param {string} head @param {string} extraBody */
function event(cwd, base, head, extraBody = "") {
  const path = join(cwd, "..", `event-${head.slice(0, 8)}-${Math.random()}.json`);
  const body = `<!-- sdlc:pr v1 -->\nTicket: [JAM-359](https://linear.app/issue/JAM-359)\n\nREQs: REQ-PROOF-8\n\nProofs:\n- ${RECORD_URL}\n<!-- /sdlc:pr -->\n${extraBody}`;
  writeFileSync(path, JSON.stringify({ pull_request: { body, base: { sha: base, repo: { full_name: REPO } }, head: { sha: head }, user: { login: "x" }, updated_at: new Date(NOW).toISOString() } }));
  return path;
}
/** @param {any} ci @param {any} fixture @param {any} record @param {string} [extraBody] */
async function gate(ci, fixture, record, extraBody = "") {
  const env = { PATH: process.env.PATH, GITHUB_EVENT_PATH: event(fixture.cwd, fixture.base, fixture.head, extraBody), GITHUB_RUN_ID: "555", GITHUB_REPOSITORY: REPO };
  const result = await ci.run(["gate"], { cwd: fixture.cwd, env, stdout() {}, stderr() {} }, {
    layout: { download: async () => structuredClone(record), anchor: async () => ca.publicB64, now: () => NOW },
  });
  const check = result.data?.checks?.find((/** @type {any} */ c) => c.name === "proof-layout");
  return { result, check };
}

describe("patches/proof-layout/gate.patch against a patched tree", () => {
  it("applies, and a complete proof passes the proof-layout check", async () => {
    const ci = await patched();
    const f = history();
    const { check } = await gate(ci, f, signed(f.head));
    expect(check).toMatchObject({ status: "pass" });
  });
  it("fails a proof that misses a layout field (exit 1)", async () => {
    const ci = await patched();
    const f = history();
    const record = signed(f.head);
    delete record.presentation.whyItProves;
    const { result, check } = await gate(ci, f, record);
    expect(check.status).toBe("fail");
    expect(check.message).toContain("whyItProves");
    expect(result.exitCode).toBe(1);
  });
  it("fails a record with no presentation block", async () => {
    const ci = await patched();
    const f = history();
    const { presentation: _drop, ...rest } = signed(f.head);
    const { check } = await gate(ci, f, rest);
    expect(check.status).toBe("fail");
  });
  it("fails a permalink whose line range is past the file at head, or file absent", async () => {
    const ci = await patched();
    const f = history();
    expect((await gate(ci, f, signed(f.head, { sources: [{ path: "src/lib/model.js", start: 30, end: 99 }] }))).check.status).toBe("fail");
    expect((await gate(ci, f, signed(f.head, { sources: [{ path: "src/gone.js", start: 1, end: 2 }] }))).check.status).toBe("fail");
  });
  it("fails a record for another head, and a foreign-repo or non-head link in the PR body", async () => {
    const ci = await patched();
    const f = history();
    expect((await gate(ci, f, signed("e".repeat(40)))).check.status).toBe("fail");
    const foreign = `\nsee https://github.com/other/repo/blob/${f.head}/src/lib/model.js#L1-L2`;
    expect((await gate(ci, f, signed(f.head), foreign)).check.status).toBe("fail");
    const branch = `\nsee https://github.com/${REPO}/blob/main/src/lib/model.js#L1-L2`;
    expect((await gate(ci, f, signed(f.head), branch)).check.status).toBe("fail");
  });
  it("fails a CI link that is not the trusted replay run; accepts the trusted one", async () => {
    const ci = await patched();
    const f = history();
    const wrong = `\nreplay https://github.com/${REPO}/actions/runs/999/job/1#step:2:1`;
    const bad = await gate(ci, f, signed(f.head), wrong);
    expect(bad.check.status).toBe("fail");
    expect(bad.check.message).toContain("replay");
    const good = `\nreplay https://github.com/${REPO}/actions/runs/555/job/1#step:2:1`;
    expect((await gate(ci, f, signed(f.head), good)).check.status).toBe("pass");
  });
  it("skips when no proofs are supplied (coverage belongs to proofs-required)", async () => {
    const ci = await patched();
    const f = history();
    const path = join(f.cwd, "..", "none.json");
    writeFileSync(path, JSON.stringify({ pull_request: { body: "<!-- sdlc:pr v1 -->\nProofs:\n- None supplied\n<!-- /sdlc:pr -->", base: { sha: f.base, repo: { full_name: REPO } }, head: { sha: f.head }, user: { login: "x" }, updated_at: new Date(NOW).toISOString() } }));
    const result = await ci.run(["gate"], { cwd: f.cwd, env: { PATH: process.env.PATH, GITHUB_EVENT_PATH: path }, stdout() {}, stderr() {} });
    expect(result.data.checks.find((/** @type {any} */ c) => c.name === "proof-layout").status).toBe("skip");
  });
});
