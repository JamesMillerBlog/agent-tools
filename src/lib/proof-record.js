// @ts-check
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  randomUUID,
  sign,
  verify,
} from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, lstat, link, unlink } from "node:fs/promises";
import { join } from "node:path";
import { certMessage, publicB64 } from "./attest.js";
import { validatePresentation } from "./proof-layout.js";

export const OUTPUT_LIMIT = 65536;
export const RECORD_LIMIT = 131072;
export const REQ_ID = /^REQ-[A-Z0-9]+-\d+$/;
const SHA = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const IMAGE = /^sha256:[a-f0-9]{64}$/;
const PREFIX = "sdlc-proof-record-v1\n";

/** Recursively sorted JSON. Only the root signature is excluded from signing.
 * @param {any} value @returns {string} */
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(",")}}`;
  return JSON.stringify(value);
}
/** @param {any} record */
export function signingBytes(record) {
  const { sig: _sig, ...payload } = record;
  return Buffer.from(PREFIX + canonical(payload));
}
/** @param {any} record */
export function recordId(record) {
  return createHash("sha256").update(canonical(record)).digest("hex");
}
/** Canonical input also rejects duplicate keys, whitespace ambiguity and malformed UTF-8.
 * @param {string | Buffer} bytes */
export function parseRecord(bytes) {
  if (Buffer.byteLength(bytes) > RECORD_LIMIT)
    throw new Error("record size invalid");
  const text = bytes.toString();
  try {
    const record = JSON.parse(text);
    if (
      canonical(record) !== text ||
      (Buffer.isBuffer(bytes) && !Buffer.from(text).equals(bytes))
    )
      throw new Error("record is not canonical JSON");
    return record;
  } catch {
    throw new Error("record is not canonical JSON");
  }
}
/** Legacy JSON remains supplementary, never a requirement proof. Claimed machine
 * evidence still requires canonical bytes, schema and signature verification by caller.
 * @param {string | Buffer} bytes */
export function machineAttachment(bytes) {
  let value;
  try {
    value = JSON.parse(bytes.toString());
  } catch {
    return null;
  }
  if (
    !value ||
    value.v !== 1 ||
    !(
      Object.hasOwn(value, "requirement") ||
      (Object.hasOwn(value, "cert") && Object.hasOwn(value, "command"))
    )
  )
    return null;
  return parseRecord(bytes);
}
/** @param {any} object @param {string[]} keys */
function exact(object, keys) {
  if (
    !object ||
    typeof object !== "object" ||
    Array.isArray(object) ||
    Object.keys(object).sort().join(",") !== [...keys].sort().join(",")
  )
    throw new Error("record schema invalid");
}
/** @param {any} value @param {number} [max] */
function text(value, max = OUTPUT_LIMIT) {
  return (
    typeof value === "string" &&
    Buffer.byteLength(value) <= max &&
    !value.includes("\0")
  );
}
/** Shell-free argv; absolute paths, traversal and URI-like entry points are forbidden.
 * This is not REQ-PROOF-7 file-scope authorization; that policy remains an extension point.
 * @param {any} argv */
export function validArgv(argv) {
  return (
    Array.isArray(argv) &&
    argv.length > 0 &&
    argv.length <= 128 &&
    argv.every(
      (arg) =>
        text(arg, 4096) &&
        !arg.startsWith("/") &&
        !arg.includes("\\") &&
        !arg.split("/").includes(".."),
    ) &&
    !!argv[0] &&
    !argv[0].startsWith("-")
  );
}
/** @param {any} record */
export function validateRecord(record) {
  exact(record, [
    "v",
    "requirement",
    "claim",
    "repo",
    "head",
    "image",
    "createdAt",
    "command",
    "result",
    "cert",
    "sig",
    ...(record.enrollment ? ["enrollment"] : []),
    ...(record.presentation ? ["presentation"] : []),
    ...(record.contract ? ["contract"] : []),
  ]);
  // REQ-PROOF-8 layout facts are signed with the record. Optional here so pre-layout records still
  // verify; `sdlc proof run` always writes them and the layout gate rejects records without them.
  if (record.presentation) validatePresentation(record.presentation);
  if (record.contract) {
    exact(record.contract, ["ticket", "hash", "approvedAt"]);
    const c = record.contract;
    if (
      !/^[A-Z][A-Z0-9]*-\d+$/.test(c.ticket) ||
      !/^[a-f0-9]{64}$/.test(c.hash) ||
      typeof c.approvedAt !== "string" ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(c.approvedAt) ||
      new Date(c.approvedAt).toISOString() !== c.approvedAt
    )
      throw new Error("record contract invalid");
  }
  if (record.enrollment) {
    exact(record.enrollment, ["base", "ticket", "snapshotDigest", "demoOnly"]);
    const e = record.enrollment;
    if (
      !SHA.test(e.base) ||
      !/^[A-Z][A-Z0-9]*-\d+$/.test(e.ticket) ||
      !IMAGE.test(e.snapshotDigest) ||
      typeof e.demoOnly !== "boolean"
    )
      throw new Error("record enrollment invalid");
  }
  exact(record.requirement, ["id", "text"]);
  exact(record.command, ["argv", "cwd"]);
  const r = record.result;
  exact(r, [
    "exitCode",
    "signal",
    "stdout",
    "stderr",
    "truncated",
    "status",
    "assertions",
  ]);
  if (
    record.v !== 1 ||
    !REQ_ID.test(record.requirement.id) ||
    !text(record.requirement.text, 8192) ||
    !record.requirement.text.trim() ||
    !text(record.claim, 8192) ||
    !record.claim.trim() ||
    !/^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_.-]+$/.test(record.repo) ||
    !SHA.test(record.head) ||
    !IMAGE.test(record.image) ||
    !Number.isSafeInteger(record.createdAt) ||
    record.createdAt < 0 ||
    !validArgv(record.command.argv) ||
    record.command.cwd !== "."
  )
    throw new Error("record schema invalid");
  if (
    !(
      r.exitCode === null ||
      (Number.isSafeInteger(r.exitCode) && r.exitCode >= 0 && r.exitCode <= 255)
    ) ||
    !(
      r.signal === null ||
      (text(r.signal, 32) && /^SIG[A-Z0-9]+$/.test(r.signal))
    ) ||
    !text(r.stdout) ||
    !text(r.stderr) ||
    Buffer.byteLength(r.stdout) + Buffer.byteLength(r.stderr) > OUTPUT_LIMIT ||
    typeof r.truncated !== "boolean" ||
    !["PASS", "FAIL"].includes(r.status) ||
    !Array.isArray(r.assertions) ||
    r.assertions.length < 1 ||
    r.assertions.length > 2
  )
    throw new Error("record result invalid");
  if (
    r.assertions[0].field !== "exitCode" ||
    (r.assertions.length === 2 && r.assertions[1].field !== "stdout")
  )
    throw new Error("record assertions invalid");
  for (const assertion of r.assertions) {
    exact(assertion, ["field", "expected", "actual", "pass"]);
    if (
      assertion.field === "exitCode"
        ? assertion.expected !== 0
        : !text(assertion.expected)
    )
      throw new Error("record expectation invalid");
    if (
      assertion.actual !== r[assertion.field] ||
      assertion.pass !== (assertion.expected === assertion.actual)
    )
      throw new Error("record assertions invalid");
  }
  const pass =
    r.exitCode === 0 &&
    r.signal === null &&
    !r.truncated &&
    r.assertions.every((/** @type {any} */ a) => a.pass);
  if (
    r.status !== (pass ? "PASS" : "FAIL") ||
    Buffer.byteLength(canonical(record)) > RECORD_LIMIT
  )
    throw new Error("record status or size invalid");
  return record;
}
/** @param {any} cert @param {string} repo @param {string} anchor @param {number} at */
export function validateCertificate(cert, repo, anchor, at) {
  exact(cert, ["v", "repo", "cid", "pub", "nbf", "exp", "sig"]);
  if (
    cert.v !== 1 ||
    cert.repo !== repo ||
    !/^[a-f0-9]{64}$/.test(cert.cid) ||
    !Number.isSafeInteger(cert.nbf) ||
    !Number.isSafeInteger(cert.exp) ||
    cert.exp <= cert.nbf ||
    !Number.isSafeInteger(at) ||
    at < cert.nbf * 1000 ||
    at > cert.exp * 1000
  )
    throw new Error("certificate identity or validity invalid");
  const key = createPublicKey({
    key: Buffer.from(anchor, "base64"),
    format: "der",
    type: "spki",
  });
  if (
    key.asymmetricKeyType !== "ed25519" ||
    !verify(
      null,
      certMessage(repo, cert.cid, cert.pub, cert.nbf, cert.exp),
      key,
      Buffer.from(cert.sig, "base64"),
    )
  )
    throw new Error("certificate signature invalid");
}
/** @param {string} keyPem @param {any} cert @param {string} repo @param {string} anchor @param {number} at */
export function recorderKey(keyPem, cert, repo, anchor, at) {
  validateCertificate(cert, repo, anchor, at);
  const key = createPrivateKey(keyPem);
  if (key.asymmetricKeyType !== "ed25519" || publicB64(key) !== cert.pub)
    throw new Error("signing identity invalid");
  return key;
}
/** @param {any} payload @param {import('node:crypto').KeyObject} key */
export function signRecord(payload, key) {
  const record = {
    ...payload,
    sig: sign(null, signingBytes(payload), key).toString("base64"),
  };
  return validateRecord(record);
}
/** receiptAt must come from trusted immutable artifact transport, not record/body/caller flag.
 * Without historical receipt, current trusted clock must still fall within cert interval.
 * @param {any} record @param {{anchor:string, at:number, receiptAt?:number, repo?:string, head?:string, image?:string}} options */
export function verifyRecord(record, options) {
  try {
    validateCertificate(
      record.cert,
      options.repo ?? record.repo,
      options.anchor,
      options.receiptAt ?? options.at,
    );
    if (
      !Number.isSafeInteger(record.createdAt) ||
      record.createdAt < record.cert.nbf * 1000 ||
      record.createdAt > record.cert.exp * 1000 ||
      record.createdAt > (options.receiptAt ?? options.at)
    )
      throw new Error("record time invalid");
    const key = createPublicKey({
      key: Buffer.from(record.cert.pub, "base64"),
      format: "der",
      type: "spki",
    });
    if (
      key.asymmetricKeyType !== "ed25519" ||
      typeof record.sig !== "string" ||
      !verify(
        null,
        signingBytes(record),
        key,
        Buffer.from(record.sig, "base64"),
      )
    )
      return { ok: false, message: "record signature invalid" };
    validateRecord(record);
    for (const field of /** @type {const} */ (["repo", "head", "image"]))
      if (options[field] !== undefined && options[field] !== record[field])
        return { ok: false, message: `record ${field} mismatch` };
    return { ok: true, message: "record signature and schema verified" };
  } catch {
    return {
      ok: false,
      message: "record signature, certificate or schema invalid",
    };
  }
}
/** UTF-8-safe bounded capture. @param {string} value @param {number} size */
export function bounded(value, size) {
  const bytes = Buffer.from(value);
  if (bytes.length <= size) return value;
  let end = size;
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--;
  return bytes.subarray(0, end).toString("utf8");
}
/** @param {any} actual @param {{stdout?:string}} expected */
export function evaluateResult(actual, expected = {}) {
  const stdout = bounded(String(actual.stdout ?? ""), OUTPUT_LIMIT);
  const stderr = bounded(
    String(actual.stderr ?? ""),
    OUTPUT_LIMIT - Buffer.byteLength(stdout),
  );
  const truncated =
    actual.truncated === true ||
    Buffer.byteLength(String(actual.stdout ?? "")) +
      Buffer.byteLength(String(actual.stderr ?? "")) >
      OUTPUT_LIMIT;
  const exitCode = actual.exitCode ?? null;
  const signal = actual.signal ?? null;
  /** @type {{field:string,expected:string|number,actual:any,pass:boolean}[]} */
  const assertions = [
    { field: "exitCode", expected: 0, actual: exitCode, pass: exitCode === 0 },
  ];
  if (expected.stdout !== undefined)
    assertions.push({
      field: "stdout",
      expected: expected.stdout,
      actual: stdout,
      pass: expected.stdout === stdout,
    });
  const status =
    exitCode === 0 &&
    signal === null &&
    !truncated &&
    !actual.error &&
    assertions.every((a) => a.pass)
      ? "PASS"
      : "FAIL";
  return { exitCode, signal, stdout, stderr, truncated, status, assertions };
}
/** Immutable canonical file, O_EXCL/O_NOFOLLOW, no symlink directory components.
 * Path lives outside repository by default; never commit a head-bound record into its own head.
 * @param {string} root @param {any} record */
export async function writeImmutable(root, record) {
  const dir = join(root, record.requirement.id);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  let current = dir;
  while (true) {
    const info = await lstat(current);
    if (!info.isDirectory() || info.isSymbolicLink())
      throw new Error("proof directory unsafe");
    const parent = join(current, "..");
    if (parent === current || current === "/") break;
    current = parent;
  }
  const path = join(dir, `${recordId(record)}.json`);
  const temporary = join(dir, `.record-${randomUUID()}`);
  const file = await open(
    temporary,
    constants.O_WRONLY |
      constants.O_CREAT |
      constants.O_EXCL |
      constants.O_NOFOLLOW,
    0o400,
  );
  try {
    try {
      await file.writeFile(canonical(record));
      await file.sync();
    } finally {
      await file.close();
    }
    // link is atomic AND refuses existing targets; rename would overwrite.
    await link(temporary, path);
    return path;
  } finally {
    await unlink(temporary).catch(() => {});
  }
}
