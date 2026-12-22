// @ts-check
// REQ-PROOF-8: proof layout is generated and enforced by tools. Synthetic fixture records only.
import { describe, expect, it } from "vitest";
import {
  artifactName,
  checkLink,
  checkProofLayout,
  presentationProblems,
  renderIndex,
  renderProofArtifact,
  sourceLink,
  verdictOf,
} from "../src/lib/proof-layout.js";
import { recordId } from "../src/lib/proof-record.js";

const REPO = "owner/repo";
const HEAD = "a".repeat(40);
const PROOFS_COMMIT = "c".repeat(40);
const RECORD_URL = `https://github.com/${REPO}/blob/${PROOFS_COMMIT}/7/record-1.json`;
const REPLAY = `https://github.com/${REPO}/actions/runs/555/job/777#step:6:1`;

/** @param {any} [over] */
function presentation(over = {}) {
  return {
    evidence: ["Ran the check; it exited 0.", "stdout was `claude-sonnet-5-5 medium`."],
    whyItProves: "The picker output names the model. It does not cover other states.",
    notCovered: "Other host states and the production enrollment.",
    sources: [{ path: "src/lib/model.js", start: 10, end: 20 }],
    media: [],
    visual: false,
    expectedFail: false,
    ...over,
  };
}
/** @param {any} [over] @param {any} [pres] */
function record(over = {}, pres = {}) {
  return {
    v: 1,
    requirement: { id: "REQ-PROOF-8", text: "The layout is enforced by tools, never by convention." },
    claim: "Host sonnet state picks claude-sonnet-5-5 medium",
    repo: REPO,
    head: HEAD,
    image: `sha256:${"b".repeat(64)}`,
    createdAt: 1800000000000,
    command: { argv: ["node", "check-model.mjs", "--state", "sonnet"], cwd: "." },
    result: {
      exitCode: 0,
      signal: null,
      stdout: "claude-sonnet-5-5 medium\n",
      stderr: "",
      truncated: false,
      status: "PASS",
      assertions: [
        { field: "exitCode", expected: 0, actual: 0, pass: true },
        { field: "stdout", expected: "claude-sonnet-5-5 medium\n", actual: "claude-sonnet-5-5 medium\n", pass: true },
      ],
    },
    presentation: presentation(pres),
    cert: {},
    sig: "s",
    ...over,
  };
}
const ctx = { repo: REPO, head: HEAD, recordUrl: RECORD_URL, replayUrl: REPLAY, replayRunId: "555" };

describe("presentation schema (all fields required)", () => {
  it("accepts a complete presentation", () => {
    expect(presentationProblems(presentation())).toEqual([]);
  });
  it.each(["evidence", "whyItProves", "notCovered", "sources", "visual", "expectedFail", "media"])(
    "reports missing %s",
    (field) => {
      const p = /** @type {any} */ (presentation());
      delete p[field];
      expect(presentationProblems(p).join(";")).toContain(field);
    },
  );
  it("rejects absent block, empty evidence, blank text, unknown keys", () => {
    expect(presentationProblems(undefined).length).toBeGreaterThan(0);
    expect(presentationProblems(presentation({ evidence: [] })).join()).toContain("evidence");
    expect(presentationProblems(presentation({ whyItProves: "  " })).join()).toContain("whyItProves");
    expect(presentationProblems(presentation({ extra: 1 })).join()).toContain("extra");
  });
  it("rejects unsafe or traversing source paths and inverted ranges", () => {
    for (const path of ["/etc/passwd", "../x.js", "a\\b.js", "a/../b.js", ".git/config"])
      expect(presentationProblems(presentation({ sources: [{ path, start: 1, end: 2 }] })).length).toBeGreaterThan(0);
    expect(presentationProblems(presentation({ sources: [{ path: "a.js", start: 5, end: 2 }] })).length).toBeGreaterThan(0);
    expect(presentationProblems(presentation({ sources: [{ path: "a.js", start: 0, end: 2 }] })).length).toBeGreaterThan(0);
  });
  it("visual proofs need allowed media; other proofs have none; html never", () => {
    expect(presentationProblems(presentation({ visual: true, media: [] })).join()).toContain("media");
    expect(presentationProblems(presentation({ visual: true, media: ["shot.png"] }))).toEqual([]);
    expect(presentationProblems(presentation({ visual: false, media: ["shot.png"] })).join()).toContain("media");
    expect(presentationProblems(presentation({ visual: true, media: ["x.html"] })).join()).toContain("media");
    expect(presentationProblems(presentation({ visual: true, media: ["../x.png"] })).join()).toContain("media");
  });
});

describe("links", () => {
  it("builds a head-pinned source permalink with a line range", () => {
    expect(sourceLink(REPO, HEAD, { path: "src/lib/model.js", start: 10, end: 20 })).toBe(
      `https://github.com/${REPO}/blob/${HEAD}/src/lib/model.js#L10-L20`,
    );
  });
  it("accepts this repo at the head SHA; rejects foreign repo, other sha, branch name", () => {
    const opts = { repo: REPO, head: HEAD, replayRunId: "555" };
    expect(checkLink(`https://github.com/${REPO}/blob/${HEAD}/a.js#L1-L2`, opts)).toBeNull();
    expect(checkLink(`https://github.com/other/repo/blob/${HEAD}/a.js#L1-L2`, opts)).toMatch(/repo/);
    expect(checkLink(`https://github.com/${REPO}/blob/${"d".repeat(40)}/a.js#L1-L2`, opts)).toMatch(/head/);
    expect(checkLink(`https://github.com/${REPO}/blob/main/a.js#L1-L2`, opts)).toMatch(/head/);
  });
  it("lets the signed record live on the sdlc-proofs commit only as <pr>/<name>.json", () => {
    const opts = { repo: REPO, head: HEAD, replayRunId: "555" };
    expect(checkLink(RECORD_URL, opts)).toBeNull();
    expect(checkLink(`https://github.com/${REPO}/blob/${PROOFS_COMMIT}/src/a.js`, opts)).toMatch(/head/);
  });
  it("accepts only the trusted replay run for CI links", () => {
    const opts = { repo: REPO, head: HEAD, replayRunId: "555" };
    expect(checkLink(REPLAY, opts)).toBeNull();
    expect(checkLink(`https://github.com/${REPO}/actions/runs/556/job/777#step:6:1`, opts)).toMatch(/replay/);
    expect(checkLink(`https://github.com/other/repo/actions/runs/555/job/777#step:6:1`, opts)).toMatch(/repo/);
    expect(checkLink(`https://github.com/${REPO}/actions/runs/555`, opts)).toMatch(/step/);
  });
});

describe("verdicts", () => {
  it("PASS, FAIL and EXPECTED FAIL come from signed fields, never caller text", () => {
    expect(verdictOf(record())).toBe("PASS");
    expect(verdictOf(record({ result: { ...record().result, status: "FAIL" } }))).toBe("FAIL");
    expect(verdictOf(record({}, { expectedFail: true }))).toBe("EXPECTED FAIL");
    expect(verdictOf(record({ result: { ...record().result, status: "FAIL" } }, { expectedFail: true }))).toBe("FAIL");
  });
});

describe("generated artifact: 7 parts, verdict first", () => {
  const md = renderProofArtifact(record(), ctx);
  const at = (/** @type {string} */ text) => md.indexOf(text);
  it("opens with the title and the verdict before any other section", () => {
    const lines = md.split("\n");
    expect(lines[0]).toMatch(/^# REQ-PROOF-8: /);
    expect(lines[2]).toBe("**PASS**");
  });
  it("EXPECTED FAIL says it failed as expected", () => {
    expect(renderProofArtifact(record({}, { expectedFail: true }), ctx)).toContain(
      "**EXPECTED FAIL** (failed as expected)",
    );
  });
  it("has the seven parts in order", () => {
    const order = ["## What this tries to prove", "## Evidence", "## Why this proves it", "## Result", "## Where to check", "## Reproduce"];
    const positions = order.map(at);
    expect(positions.every((p) => p > 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  });
  it("numbers evidence and states what is not covered", () => {
    expect(md).toContain("1. Ran the check; it exited 0.");
    expect(md).toContain("2. stdout was");
    expect(md).toContain("Does NOT cover:");
    expect(md).toContain("Other host states");
  });
  it("shows expected vs actual per assertion", () => {
    expect(md).toMatch(/exitCode[\s\S]*expected[\s\S]*0[\s\S]*actual/i);
  });
  it("Where-to-check has permalink at head SHA, CI replay run+step, signed record, head, time, digest", () => {
    expect(md).toContain(`https://github.com/${REPO}/blob/${HEAD}/src/lib/model.js#L10-L20`);
    expect(md).toContain(REPLAY);
    expect(md).toContain(RECORD_URL);
    expect(md).toContain(HEAD);
    expect(md).toContain(recordId(record()));
    expect(md).toContain("2027-01-15");
  });
  it("reproduce is one command in a fence", () => {
    expect(md).toMatch(/## Reproduce\n\n```\n[^\n`]*node check-model\.mjs --state sonnet\n```/);
  });
  it("without a replay link says PENDING and never shows a bare PASS as proven", () => {
    const pending = renderProofArtifact(record(), { ...ctx, replayUrl: undefined });
    expect(pending).toContain("PENDING");
    expect(pending.split("\n")[2]).toBe("**PASS**");
  });
  it("refuses an untrusted replay link, foreign permalink repo or wrong head", () => {
    expect(() => renderProofArtifact(record(), { ...ctx, replayUrl: `https://github.com/${REPO}/actions/runs/1/job/2#step:1:1` })).toThrow(/replay/);
    expect(() => renderProofArtifact(record({ repo: "other/repo" }), ctx)).toThrow(/repo/);
    expect(() => renderProofArtifact(record({ head: "d".repeat(40) }), ctx)).toThrow(/head/);
  });
  it("refuses a record that misses presentation fields", () => {
    expect(() => renderProofArtifact(record({ presentation: undefined }), ctx)).toThrow(/presentation/);
  });
  it("escapes markup in agent text and inlines media", () => {
    const hostile = renderProofArtifact(
      record({}, { evidence: ["<img src=x onerror=1> | [x](http://evil) `c`"], visual: true, media: ["shot.png", "run.mp4"] }),
      ctx,
    );
    expect(hostile).not.toContain("<img");
    expect(hostile).not.toContain("](http://evil)");
    expect(hostile).toContain("![shot.png](./shot.png)");
    expect(hostile).toContain("[run.mp4](./run.mp4)");
  });
  it("artifact name is the REQ id plus a short plain title accepted by gh pr-artifact", () => {
    const valid = (/** @type {string} */ n) =>
      n.length <= 64 && /^[A-Za-z0-9]([A-Za-z0-9 ._-]*[A-Za-z0-9])?$/.test(n);
    const q = String.fromCharCode(34);
    const name = artifactName(record());
    expect(name).toBe("REQ-PROOF-8 The layout is enforced by tools never by convention");
    expect(valid(name)).toBe(true);
    const texts = [
      "validateContext accepts a well-formed contract block, and rejects extra keys, a ticket mismatch, a bad hash",
      `x < y && ${q}quoted${q} \`tick\` $(cmd) <script>`,
      "a".repeat(300),
      "comma, colon: semi; slash/ back",
      "   ...   ",
      "Fix: end-to-end (recipe create) wiring; done.",
      "---!!!---",
      "word1 word2 word3 word4 word5 word6 word7 word8 word9 word10 word11",
    ];
    for (const text of texts) {
      const n = artifactName(record({ requirement: { id: "REQ-PCC-1", text } }));
      expect(valid(n), JSON.stringify(n)).toBe(true);
      expect(n.startsWith("REQ-PCC-1")).toBe(true);
    }
    const longWords = artifactName(
      record({
        requirement: {
          id: "REQ-PCC-1",
          text: "alpha bravo charlie delta echo foxtrot golf hotel india juliet",
        },
      }),
    );
    expect(valid(longWords)).toBe(true);
    expect(longWords).toBe("REQ-PCC-1 alpha bravo charlie delta echo foxtrot golf hotel");
    const longId1 = `REQ-${"A".repeat(60)}-1`;
    const longId2 = `REQ-${"A".repeat(60)}-2`;
    const name1 = artifactName(record({ requirement: { id: longId1, text: "some text" } }));
    const name2 = artifactName(record({ requirement: { id: longId2, text: "some text" } }));
    expect(valid(name1)).toBe(true);
    expect(valid(name2)).toBe(true);
    expect(name1.startsWith("REQ-")).toBe(true);
    expect(name2.startsWith("REQ-")).toBe(true);
    expect(name1.endsWith("-1")).toBe(true);
    expect(name2.endsWith("-2")).toBe(true);
    expect(name1).not.toBe(name2);
    const noDash1 = `REQ-${"A".repeat(70)}1`;
    const noDash2 = `REQ-${"A".repeat(70)}2`;
    const ndName1 = artifactName(record({ requirement: { id: noDash1, text: "some text" } }));
    const ndName2 = artifactName(record({ requirement: { id: noDash2, text: "some text" } }));
    expect(valid(ndName1)).toBe(true);
    expect(valid(ndName2)).toBe(true);
    expect(ndName1.startsWith("REQ-")).toBe(true);
    expect(ndName2.startsWith("REQ-")).toBe(true);
    expect(ndName1).not.toBe(ndName2);
  });
});

describe("PR body index", () => {
  it("one row per artifact: ID, verdict, link", () => {
    const index = renderIndex([
      { id: "REQ-PROOF-8", verdict: "PASS", url: RECORD_URL },
      { id: "REQ-PROOF-9", verdict: "EXPECTED FAIL", url: RECORD_URL },
    ]);
    expect(index.split("\n")[0]).toBe("### PR Artifacts");
    expect(index).toContain("| ID | Verdict | Link |");
    expect(index).toContain(`| REQ-PROOF-8 | PASS | [signed record](${RECORD_URL}) |`);
    expect(index).toContain("| REQ-PROOF-9 | EXPECTED FAIL |");
    expect(index.match(/^\| REQ-/gm)).toHaveLength(2);
  });
  it("shows MISSING with no link when no record", () => {
    expect(renderIndex([{ id: "REQ-X-1", verdict: "FAIL", url: "" }])).toContain("| REQ-X-1 | FAIL | missing |");
  });
});

describe("gate check", () => {
  const lines = async (/** @type {string} */ path) => (path === "src/lib/model.js" ? 40 : null);
  /** @param {any} [over] */
  const check = (over = {}) =>
    checkProofLayout({
      records: [{ record: record(), url: RECORD_URL }],
      repo: REPO,
      head: HEAD,
      replayRunId: "555",
      body: `PR body\n${RECORD_URL}\n`,
      fileLines: lines,
      ...over,
    });
  it("passes a complete proof", async () => {
    expect(await check()).toEqual({ ok: true, problems: [] });
  });
  it("fails a proof that misses a field", async () => {
    const bad = record({}, {});
    delete (/** @type {any} */ (bad.presentation).whyItProves);
    const result = await check({ records: [{ record: bad, url: RECORD_URL }] });
    expect(result.ok).toBe(false);
    expect(result.problems.join()).toContain("REQ-PROOF-8");
    expect(result.problems.join()).toContain("whyItProves");
  });
  it("fails a record with no presentation at all", async () => {
    const result = await check({ records: [{ record: record({ presentation: undefined }), url: RECORD_URL }] });
    expect(result.ok).toBe(false);
  });
  it("fails a permalink to a file that does not exist at head or lines past its end", async () => {
    const missing = record({}, { sources: [{ path: "src/nope.js", start: 1, end: 2 }] });
    expect((await check({ records: [{ record: missing, url: RECORD_URL }] })).problems.join()).toContain("src/nope.js");
    const past = record({}, { sources: [{ path: "src/lib/model.js", start: 30, end: 41 }] });
    expect((await check({ records: [{ record: past, url: RECORD_URL }] })).ok).toBe(false);
  });
  it("fails a record whose repo or head is not this repo at the head SHA", async () => {
    expect((await check({ records: [{ record: record({ head: "d".repeat(40) }), url: RECORD_URL }] })).ok).toBe(false);
    expect((await check({ records: [{ record: record({ repo: "other/repo" }), url: RECORD_URL }] })).ok).toBe(false);
  });
  it("fails a foreign-repo or non-head link anywhere in the PR body", async () => {
    expect((await check({ body: `see https://github.com/other/repo/blob/${HEAD}/a.js#L1-L2` })).ok).toBe(false);
    expect((await check({ body: `see https://github.com/${REPO}/blob/main/a.js#L1-L2` })).ok).toBe(false);
  });
  it("fails a CI link that is not the trusted replay run", async () => {
    const result = await check({ body: `replay https://github.com/${REPO}/actions/runs/999/job/1#step:2:1` });
    expect(result.ok).toBe(false);
    expect(result.problems.join()).toContain("replay");
  });
  it("fails a missing or foreign signed-record link", async () => {
    expect((await check({ records: [{ record: record(), url: "" }] })).ok).toBe(false);
    expect((await check({ records: [{ record: record(), url: `https://github.com/other/repo/blob/${PROOFS_COMMIT}/7/r.json` }] })).ok).toBe(false);
  });
  it("fails when there are no records", async () => {
    expect((await check({ records: [] })).ok).toBe(false);
  });
});

import { renderBody } from "../src/commands/pr.js";
describe("sdlc pr open puts only the small index in the PR body", () => {
  const rec = { ...record(), url: RECORD_URL, signatureVerified: true };
  const body = renderBody("", "JAM-359", ["REQ-PROOF-8"], [RECORD_URL], "", {}, { records: [rec] });
  it("index row per artifact, no per-requirement layout in the body", () => {
    expect(body).toContain("| ID | Verdict | Link |");
    expect(body).toContain(`| REQ-PROOF-8 | PASS | [signed record](${RECORD_URL}) |`);
    expect(body).not.toContain("#### REQ-PROOF-8");
    expect(body).not.toContain("## Evidence");
  });
  it("a requirement with no record is a FAIL row, never omitted", () => {
    const two = renderBody("", "JAM-359", ["REQ-PROOF-8", "REQ-PROOF-9"], [RECORD_URL], "", {}, { records: [rec] });
    expect(two).toContain("| REQ-PROOF-9 | FAIL | missing |");
  });
  it("index rows are sorted by ID", () => {
    const two = renderBody("", "JAM-359", ["REQ-PROOF-9", "REQ-PROOF-8"], [RECORD_URL], "", {}, { records: [rec] });
    expect(two.indexOf("REQ-PROOF-8 |")).toBeLessThan(two.indexOf("REQ-PROOF-9 |"));
  });
});

describe("replay verdict and job-step link rendering", () => {
  it("renders PASS replay verdict and job-step link instead of PENDING", () => {
    const md = renderProofArtifact(record(), {
      ...ctx,
      replayVerdict: "PASS",
    });
    expect(md).toContain(`| CI replay | **PASS** — [CI replay run, job step](${REPLAY}) |`);
    expect(md).not.toContain("PENDING:");
  });

  it("renders EXCUSED replay verdict with explicit main-comparison evidence", () => {
    const md = renderProofArtifact(record(), {
      ...ctx,
      replayVerdict: "EXCUSED",
      replayResult: {
        verdict: "EXCUSED",
        expectedExit: 0,
        observedExit: 1,
        mainComparison: { ran: true, exitCode: 1, failedOnMain: true },
      },
    });
    expect(md).toContain("**EXCUSED**");
    expect(md).toContain("main also exited 1");
    expect(md).toContain(REPLAY);
    expect(md).not.toContain("PENDING:");
  });

  it("renders FAIL replay verdict with job-step link", () => {
    const md = renderProofArtifact(record(), {
      ...ctx,
      replayVerdict: "FAIL",
    });
    expect(md).toContain(`| CI replay | **FAIL** — [CI replay run, job step](${REPLAY}) |`);
    expect(md).not.toContain("PENDING:");
  });
});
