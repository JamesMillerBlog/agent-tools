// @ts-check
import { describe, expect, it } from "vitest";
import { renderSummaryReport, wrapLines } from "../src/lib/proof-summary.js";

/** @param {string} id @param {string} stdout */
function rec(id, stdout) {
  return {
    v: 1,
    requirement: { id, text: `Plain words for ${id}` },
    claim: "claim",
    command: { argv: ["npx", "vitest", "run", "test/start-agent.test.js"] },
    result: { status: "PASS", exitCode: 0, stdout, stderr: "", assertions: [] },
    sig: "s".repeat(300),
    recordId: "ab".repeat(32),
    url: "",
  };
}
const vitestOut =
  "\u001b[1m RUN \u001b[22m v5\n\u001b[32m✓\u001b[39m test/x.test.js (27 tests)\n Tests  27 passed (27)\n" +
  "x".repeat(400);

describe("summary report for the Artifacts tab", () => {
  const reqs = ["REQ-CONT-01", "REQ-PROOF-1"];
  const text = renderSummaryReport(reqs, reqs.map((id) => rec(id, vitestOut)));
  it("starts with the table, one row per requirement, plain words first", () => {
    const lines = text.split("\n");
    expect(lines[0]).toBe("| Requirement | PASS/FAIL | How verified | Signed record |");
    const rows = lines.filter((line) => line.startsWith("| Plain words"));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain("✅ PASS");
    expect(rows[0]).toContain("start-agent tests: 27 of 27 pass");
    expect(text.indexOf("<details>")).toBeGreaterThan(text.indexOf("| Plain words"));
  });
  it("caps the how-verified line and strips terminal colours", () => {
    const long = renderSummaryReport(["REQ-A-01"], [{ ...rec("REQ-A-01", ""), claim: "c".repeat(400) }]);
    const row = long.split("\n").find((line) => line.startsWith("| Plain"));
    const how = /^\|[^|]*\|[^|]*\|([^|]*)\|/.exec(row ?? "")?.[1].trim() ?? "";
    expect(how.length).toBeLessThanOrEqual(100);
    expect(text).not.toContain("\u001b");
  });
  it("has a collapsed details block per requirement and the reserved scope line", () => {
    for (const id of reqs) expect(text).toContain(`<details>\n<summary>${id}: command and output</summary>`);
    expect(text.match(/<\/details>/g)).toHaveLength(2);
    expect(text).toContain("files changed: not evaluated at PR open (gate checks scope from trusted base)");
    const line = "files changed: all within allowed scope (2 files, 2 in scope)";
    expect(renderSummaryReport(reqs, reqs.map((id) => rec(id, vitestOut)), line)).toContain(`\n\n${line}\n\n`);
  });
  it("wraps every line inside fences at 90 chars and keeps fences intact", () => {
    let inside = false;
    for (const line of text.split("\n")) {
      if (line.startsWith("````")) { inside = !inside; continue; }
      if (inside) expect(line.length).toBeLessThanOrEqual(90);
    }
    expect(inside).toBe(false);
  });
  it("shows a FAIL row with no record for a missing requirement", () => {
    const missing = renderSummaryReport(["REQ-NONE-01"], []);
    expect(missing).toContain("REQ-NONE-01: no proof | ❌ FAIL");
    expect(missing).toContain("No proof recorded");
  });
  it("wrapLines leaves short lines alone", () => {
    expect(wrapLines("abc\n" + "y".repeat(10), 4)).toBe("abc\nyyyy\nyyyy\nyy");
  });
});

import { withSummaryProof } from "../src/commands/pr.js";
describe("sdlc pr open emits summary-<pr>.md for machine records", () => {
  it("adds one summary file named by PR number and never overrides a supplied one", () => {
    const record = { ...rec("REQ-CONT-01", vitestOut), v: 1 };
    const proofs = withSummaryProof([{ name: "r.json", content: Buffer.from("{}"), record }], ["REQ-CONT-01"], 83);
    expect(proofs.map((proof) => proof.name)).toEqual(["r.json", "summary-83.md"]);
    expect(proofs[1].content.toString()).toMatch(/^\| Requirement \| PASS\/FAIL/);
    const supplied = [{ name: "summary-83.md", content: Buffer.from("mine"), record: undefined }, { name: "r.json", content: Buffer.from("{}"), record }];
    expect(withSummaryProof(supplied, ["REQ-CONT-01"], 83)).toHaveLength(2);
  });
  it("adds nothing without machine records", () => {
    expect(withSummaryProof([{ name: "p.md", content: Buffer.from("x") }], ["REQ-A-01"], 5)).toHaveLength(1);
  });
});

describe("long multi-line requirement text", () => {
  it("is flattened and capped in the table, and shown in full inside the details", () => {
    const long = `${"word ".repeat(60)}\nsecond line`;
    const out = renderSummaryReport(["REQ-A-01"], [{ ...rec("REQ-A-01", ""), requirement: { id: "REQ-A-01", text: long } }]);
    const row = out.split("\n").find((line) => line.startsWith("| word"));
    expect(row).toContain("...");
    expect(row).not.toContain("&#10;");
    expect(out).toContain("Requirement: word word");
    expect(out).toContain("second line");
  });
});
