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
      `#### ${id}\n${record ? escapeProof(record.requirement.text) : "Missing requirement proof."}\n${status}: ${record ? escapeProof(record.claim) : "missing proof or duplicate records"}\nHow: ${how}\n${record ? record.result.assertions.map((/** @type {any} */ assertion) => `${escapeProof(assertion.field)} expected: ${escapeProof(assertion.expected)}; actual: ${escapeProof(assertion.actual)}`).join("\n") : ""}\nRecord: ${proof}; ${replay}.`,
    );
  }
  const demo =
    options.demoOnly ||
    records.some((record) => record?.enrollment?.demoOnly === true)
      ? "\nDEMO-ONLY: trusted context provisioned by the coordinator-approved demo step; production enrollment activates only via the admin patch.\n"
      : "";
  return `### PR Artifacts\n${demo}\n| Requirement | Proof | PASS/FAIL | How verified |\n| --- | --- | --- | --- |\n${rows.join("\n")}\n\n${details.join("\n\n")}\n`;
}
