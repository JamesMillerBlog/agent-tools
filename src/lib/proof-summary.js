// @ts-check
import { REQ_ID } from "./proof-record.js";

/** Prevent HTML, tables, links, code-span escape and heading injection. @param {any} value */
export function escapeProof(value) {
  /** @type {Record<string,string>} */
  const entities = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "|": "&#124;",
    "`": "&#96;",
    "[": "&#91;",
    "]": "&#93;",
    "\\": "&#92;",
    "\r": "&#13;",
    "\n": "&#10;",
    "*": "&#42;",
    _: "&#95;",
    "#": "&#35;",
  };
  return String(value).replace(
    /[&<>|`\[\]\\\r\n*_#]/g,
    (char) => entities[char],
  );
}
/** Only immutable artifact URLs. example.test is reserved for synthetic unit fixtures.
 * @param {any} value */
export function safeProofUrl(value) {
  if (typeof value !== "string" || value.length > 2048) return "";
  if (
    /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/blob\/[a-f0-9]{40,64}\/[A-Za-z0-9_./%~-]+$/.test(
      value,
    ) &&
    !value.includes("/../")
  )
    return value;
  if (/^https:\/\/example\.test\/proofs\/[A-Za-z0-9_.-]+\.json$/.test(value))
    return value;
  return "";
}
/** One row and one entry for every requirement, including missing/failed proof.
 * Recording PASS is explicitly distinct from successful trusted CI replay.
 * @param {string[]} reqs @param {any[]} records @param {{demoOnly?:boolean}} [options] */
export function renderArtifacts(reqs, records, options = {}) {
  const rows = [];
  const details = [];
  for (const id of [...new Set(reqs)].sort()) {
    if (!REQ_ID.test(id)) throw new Error("artifact requirement invalid");
    const matches = records.filter((record) => record?.requirement?.id === id);
    const record = matches.length === 1 ? matches[0] : null;
    const pass = record?.result?.status === "PASS";
    const status = pass ? "PASS" : "FAIL";
    const url = safeProofUrl(record?.url);
    const proof = url ? `[record](${url})` : "missing immutable record URL";
    const how = record
      ? escapeProof(record.command.argv.join(" "))
      : "missing proof or duplicate records";
    const replay =
      record?.replayVerified === true && record?.signatureVerified === true
        ? "signature verified; matching CI replay"
        : "CI replay PENDING; recording status only, not gate PASS";
    rows.push(`| ${id} | ${proof} | ${status} | ${how}; ${replay} |`);
    details.push(
      `#### ${id}\n${contractLabel(record) ? `${escapeProof(contractLabel(record))}\n` : ""}${record ? escapeProof(record.requirement.text) : "Missing requirement proof."}\n${status}: ${record ? escapeProof(record.claim) : "missing proof or duplicate records"}\nHow: ${how}\n${record ? record.result.assertions.map((/** @type {any} */ assertion) => `${escapeProof(assertion.field)} expected: ${escapeProof(assertion.expected)}; actual: ${escapeProof(assertion.actual)}`).join("\n") : ""}\nRecord: ${proof}; ${replay}.`,
    );
  }
  const demo =
    options.demoOnly ||
    records.some((record) => record?.enrollment?.demoOnly === true)
      ? "\nDEMO-ONLY: trusted context provisioned by the coordinator-approved demo step; production enrollment activates only via the admin patch.\n"
      : "";
  return `### PR Artifacts\n${demo}\n${contractIndex(records)}| Requirement | Proof | PASS/FAIL | How verified |\n| --- | --- | --- | --- |\n${rows.join("\n")}\n\n${details.join("\n\n")}\n`;
}

/** Signed display metadata; the gate independently verifies the passkey ledger.
 * @param {any} record */
function contractLabel(record) {
  const value = record?.contract ?? record?.record?.contract;
  if (
    !value ||
    !/^[a-f0-9]{64}$/.test(value.hash ?? "") ||
    !/^\d{4}-\d\d-\d\dT[0-9:.]+Z$/.test(value.approvedAt ?? "")
  )
    return "";
  return `contract ${value.hash.slice(0, 8)}, approved by James at ${value.approvedAt}`;
}
/** @param {any[]} records */
function contractIndex(records) {
  const labels = [...new Set(records.map(contractLabel).filter(Boolean))];
  return labels.length ? `${labels.map(escapeProof).join("\n")}\n\n` : "";
}
const WIDTH = 90;
/** Hard-wrap display text so nothing is cut off in the artifact viewer.
 * @param {string} text @param {number} [width] */
export function wrapLines(text, width = WIDTH) {
  return text
    .split("\n")
    .flatMap((line) => {
      if (line.length <= width) return [line];
      const parts = [];
      for (let at = 0; at < line.length; at += width)
        parts.push(line.slice(at, at + width));
      return parts;
    })
    .join("\n");
}
/** @param {string} text */
const plain = (text) =>
  // eslint-disable-next-line no-control-regex
  String(text).replace(/\u001b\[[0-9;]*[A-Za-z]/g, "");
/** Fenced display block: terminal colours removed, fence runs defused, long lines wrapped.
 * @param {string} text @param {string} [lang] */
function fenced(text, lang = "text") {
  const clean = plain(text)
    .replace(/\r/g, "")
    .replace(/`{4,}/g, "'''")
    .trimEnd();
  return `\`\`\`\`${lang}\n${wrapLines(clean)}\n\`\`\`\``;
}
/** One short line (<= 100 chars) saying what was shown. @param {any} record */
function howVerified(record) {
  const tests = /Tests\s+(?:\d+ failed \| )?(\d+) passed[^\n(]*\((\d+)\)/.exec(
    plain(record.result?.stdout ?? ""),
  );
  const file = record.command.argv.find((/** @type {string} */ arg) =>
    /\.test\.[cm]?js$/.test(arg),
  );
  const name = file
    ? file.replace(/^.*\//, "").replace(/\.test\.[cm]?js$/, "")
    : null;
  const line = tests
    ? `${name ? `${name} tests` : "tests"}: ${tests[1]} of ${tests[2]} pass`
    : String(record.claim ?? record.command.argv.join(" "));
  const flat = line.replace(/\s+/g, " ").trim();
  return flat.length > 100 ? `${flat.slice(0, 97)}...` : flat;
}
/** At-a-glance Markdown for the PR Artifacts tab (published unfenced as summary-<pr>.md): a table
 * of one row per requirement first, then collapsed details with commands, output and signed
 * records. Recording PASS is not trusted CI replay. `scopeLine` is the REQ-PROOF-7 line from
 * scopeSummaryLine(); the gate recomputes it from the trusted base diff, this is evidence only.
 * @param {string[]} reqs @param {any[]} records @param {string} [scopeLine] */
export function renderSummaryReport(
  reqs,
  records,
  scopeLine = "files changed: not evaluated at PR open (gate checks scope from trusted base)",
) {
  const rows = [];
  const details = [];
  for (const id of [...new Set(reqs)].sort()) {
    if (!REQ_ID.test(id)) throw new Error("artifact requirement invalid");
    const matches = records.filter((record) => record?.requirement?.id === id);
    const record = matches.length === 1 ? matches[0] : null;
    const pass = record?.result?.status === "PASS";
    const url = safeProofUrl(record?.url);
    const ref = record?.recordId ? String(record.recordId).slice(0, 12) : "";
    const proof = url
      ? `[record ${escapeProof(ref)}](${url})`
      : ref
        ? `record ${escapeProof(ref)} (in details)`
        : "no record";
    const words = record
      ? String(record.requirement.text).replace(/\s+/g, " ").trim()
      : "";
    const requirement = record
      ? escapeProof(words.length > 110 ? `${words.slice(0, 107)}...` : words)
      : `${id}: no proof`;
    rows.push(
      `| ${requirement} | ${pass ? "✅ PASS" : "❌ FAIL"} | ${record ? escapeProof(howVerified(record)) : "missing proof or duplicate records"} | ${proof} |`,
    );
    const raw = record
      ? [
          fenced(
            `$ ${record.command.argv.join(" ")}\nexit code: ${record.result.exitCode}\nstatus: ${record.result.status} (recording only; CI replay PENDING)\n\n--- stdout ---\n${record.result.stdout ?? ""}${record.result.stderr ? `\n--- stderr ---\n${record.result.stderr}` : ""}`,
          ),
          `Signed record (pretty-printed and wrapped for display):\n\n${fenced(JSON.stringify(record.record ?? record, null, 2), "json")}`,
        ].join("\n\n")
      : "No proof recorded for this requirement.";
    details.push(
      `<details>\n<summary>${id}: command and output</summary>\n\n${contractLabel(record) ? `${escapeProof(contractLabel(record))}\n\n` : ""}${record ? `Requirement: ${escapeProof(words)}\n\n` : ""}${raw}\n\n</details>`,
    );
  }
  return `${contractIndex(records)}| Requirement | PASS/FAIL | How verified | Signed record |\n| --- | --- | --- | --- |\n${rows.join("\n")}\n\n${escapeProof(String(scopeLine).replace(/\s+/g, " ").slice(0, 300))}\n\n${details.join("\n\n")}\n`;
}
