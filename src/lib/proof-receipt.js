// @ts-check
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { recordId } from "./proof-record.js";

const execFileAsync = promisify(execFile);

export const PROOF_RECEIPT_ARTIFACT_PREFIX = "sdlc-proof-receipt-";
export const PROOF_RECEIPT_WORKFLOW_PATH = ".github/workflows/pr-artifacts.yml";
export const PROOF_RECEIPT_FILENAME = "proof-receipt.json";

const SHA40 = /^[a-f0-9]{40}$/;
const SHA64 = /^[a-f0-9]{64}$/;
const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_.-]+$/;
const MAX_RECEIPT_BYTES = 1024 * 1024;
const MAX_RECORDS = 128;
const FETCH_TIMEOUT_MS = 15000;
const RECEIPT_KEYS = "head,pr,proofsCommit,records,v";

/** Return the Actions artifact name for a 40-hex head commit SHA.
 * @param {string} headSha */
export function proofReceiptArtifactName(headSha) {
  if (typeof headSha !== "string" || !SHA40.test(headSha)) {
    throw new Error("proof receipt head SHA invalid");
  }
  return `${PROOF_RECEIPT_ARTIFACT_PREFIX}${headSha}`;
}

/** Build a canonical proof receipt manifest for a head SHA.
 * Accepts canonical machine proof record objects (filtered to `r?.head === head`)
 * or 64-hex `recordId` strings. Returns `null` when no records remain.
 * @param {{head:string, pr:number, proofsCommit:string, records:any[]}} input */
export function buildProofReceipt({ head, pr, proofsCommit, records }) {
  if (typeof head !== "string" || !SHA40.test(head)) {
    throw new Error("proof receipt head SHA invalid");
  }
  if (typeof proofsCommit !== "string" || !SHA40.test(proofsCommit)) {
    throw new Error("proof receipt proofsCommit invalid");
  }
  if (!Number.isSafeInteger(pr) || pr <= 0) {
    throw new Error("proof receipt pr number invalid");
  }
  if (!Array.isArray(records)) {
    throw new Error("proof receipt records must be an array");
  }
  /** @type {Set<string>} */
  const ids = new Set();
  for (const item of records) {
    if (typeof item === "string") {
      if (!SHA64.test(item)) throw new Error("proof receipt recordId invalid");
      ids.add(item);
    } else if (item && typeof item === "object") {
      if (item.head !== head) continue;
      ids.add(recordId(item));
    }
  }
  if (ids.size === 0) return null;
  if (ids.size > MAX_RECORDS) {
    throw new Error("proof receipt exceeds maximum record count");
  }
  return {
    v: 1,
    head,
    pr,
    proofsCommit,
    records: [...ids].sort(),
  };
}

/** Strictly parse and validate a `proof-receipt.json` payload against `expectedHead`.
 * @param {string | Buffer | Uint8Array | any} bytes @param {string} expectedHead */
export function parseProofReceipt(bytes, expectedHead) {
  if (typeof expectedHead !== "string" || !SHA40.test(expectedHead)) {
    throw new Error("expected head SHA invalid");
  }
  let value;
  if (typeof bytes === "string" || Buffer.isBuffer(bytes) || bytes instanceof Uint8Array) {
    const buf = Buffer.from(bytes);
    if (buf.byteLength === 0 || buf.byteLength > MAX_RECEIPT_BYTES) {
      throw new Error("proof receipt size invalid");
    }
    value = JSON.parse(buf.toString("utf8"));
  } else {
    throw new Error("proof receipt input must be string or buffer");
  }
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).sort().join(",") !== RECEIPT_KEYS
  ) {
    throw new Error("proof receipt schema invalid");
  }
  if (value.v !== 1) throw new Error("proof receipt version invalid");
  if (value.head !== expectedHead) throw new Error("proof receipt head mismatch");
  if (!Number.isSafeInteger(value.pr) || value.pr <= 0) {
    throw new Error("proof receipt pr number invalid");
  }
  if (typeof value.proofsCommit !== "string" || !SHA40.test(value.proofsCommit)) {
    throw new Error("proof receipt proofsCommit invalid");
  }
  if (
    !Array.isArray(value.records) ||
    value.records.length === 0 ||
    value.records.length > MAX_RECORDS
  ) {
    throw new Error("proof receipt records invalid");
  }
  const seen = new Set();
  for (const id of value.records) {
    if (typeof id !== "string" || !SHA64.test(id) || seen.has(id)) {
      throw new Error("proof receipt recordId invalid or duplicate");
    }
    seen.add(id);
  }
  return value;
}

/** @param {string} token */
function authHeaders(token) {
  /** @type {Record<string, string>} */
  const headers = {
    accept: "application/vnd.github+json",
    "user-agent": "sdlc-proof-receipt",
  };
  if (token) headers.authorization = `Bearer ${token}`;
  return headers;
}

/** Read a response body up to `maxBytes`, aborting if exceeded.
 * @param {Response} response @param {number} maxBytes */
async function readBoundedBytes(response, maxBytes) {
  const contentLength = Number(response.headers.get("content-length") ?? 0);
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new Error("artifact exceeds maximum size");
  }
  if (!response.body) {
    const buf = Buffer.from(await response.arrayBuffer());
    if (buf.byteLength > maxBytes) throw new Error("artifact exceeds maximum size");
    return buf;
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of response.body) {
    total += chunk.length;
    if (total > maxBytes) {
      await response.body.cancel().catch(() => {});
      throw new Error("artifact exceeds maximum size");
    }
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

/** Default zip extractor using `unzip -p`.
 * @param {Buffer} zipBytes @param {number} maxBytes */
async function defaultExtractZipBytes(zipBytes, maxBytes) {
  const dir = await mkdtemp(join(tmpdir(), "sdlc-receipt-zip-"));
  const zipPath = join(dir, "artifact.zip");
  try {
    await writeFile(zipPath, zipBytes, { mode: 0o600 });
    const { stdout } = await execFileAsync(
      "unzip",
      ["-p", zipPath, PROOF_RECEIPT_FILENAME],
      {
        encoding: "buffer",
        maxBuffer: maxBytes + 1024,
        timeout: 10000,
      },
    );
    return stdout;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** Resolve trusted earliest GitHub Actions artifact `created_at` per `recordId` for a head SHA.
 * Fails closed by returning an empty `Map` on invalid inputs or API errors.
 * @param {{
 *   repo: string,
 *   head: string,
 *   token?: string,
 *   apiUrl?: string,
 *   maxPages?: number,
 *   maxArtifactBytes?: number,
 * }} options
 * @param {{
 *   fetch?: typeof fetch,
 *   extractZipJson?: (zipBytes: Buffer) => Promise<any> | any,
 * }} [deps]
 * @returns {Promise<Map<string, number>>} */
export async function resolveProofReceipts(
  {
    repo,
    head,
    token = "",
    apiUrl = "https://api.github.com",
    maxPages = 10,
    maxArtifactBytes = MAX_RECEIPT_BYTES,
  },
  deps = {},
) {
  /** @type {Map<string, number>} */
  const receipts = new Map();
  if (typeof repo !== "string" || !REPO_RE.test(repo)) return receipts;
  if (typeof head !== "string" || !SHA40.test(head)) return receipts;

  const fetcher = deps.fetch ?? globalThis.fetch;
  if (typeof fetcher !== "function") return receipts;

  const baseApi = apiUrl.replace(/\/+$/, "");
  const artName = proofReceiptArtifactName(head);
  const headers = authHeaders(token);

  /** @type {any[]} */
  const candidates = [];
  try {
    for (let page = 1; page <= maxPages; page++) {
      const url = `${baseApi}/repos/${repo}/actions/artifacts?name=${encodeURIComponent(artName)}&per_page=100&page=${page}`;
      const res = await fetcher(url, {
        headers,
        redirect: "error",
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!res.ok) return new Map();
      const data = await res.json();
      const items = Array.isArray(data?.artifacts) ? data.artifacts : [];
      for (const a of items) {
        if (!a || typeof a !== "object") continue;
        if (a.name !== artName) continue;
        if (a.expired === true) continue;
        const wr = a.workflow_run;
        if (!wr || wr.head_sha !== head) continue;
        if (
          wr.repository_id !== undefined &&
          wr.head_repository_id !== undefined &&
          wr.repository_id !== wr.head_repository_id
        ) {
          continue;
        }
        const createdAtMs = Date.parse(a.created_at);
        if (!Number.isSafeInteger(createdAtMs) || createdAtMs <= 0) continue;
        if (
          !Number.isSafeInteger(a.size_in_bytes) ||
          a.size_in_bytes <= 0 ||
          a.size_in_bytes > maxArtifactBytes
        ) {
          continue;
        }
        if (!Number.isSafeInteger(a.id) || a.id <= 0) continue;
        if (!Number.isSafeInteger(wr.id) || wr.id <= 0) continue;
        candidates.push({ artifact: a, createdAtMs });
      }
      if (items.length < 100) break;
    }
  } catch {
    return new Map();
  }

  if (candidates.length === 0) return receipts;

  // Verify workflow provenance per unique workflow_run.id (cached).
  /** @type {Map<number, boolean>} */
  const trustedRuns = new Map();
  /** @type {Array<{artifact: any, createdAtMs: number}>} */
  const verified = [];

  for (const item of candidates) {
    const runId = item.artifact.workflow_run.id;
    let ok = trustedRuns.get(runId);
    if (ok === undefined) {
      ok = false;
      try {
        const res = await fetcher(`${baseApi}/repos/${repo}/actions/runs/${runId}`, {
          headers,
          redirect: "error",
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
        if (res.ok) {
          const run = await res.json();
          ok =
            run?.path === PROOF_RECEIPT_WORKFLOW_PATH &&
            run?.event === "pull_request" &&
            run?.head_sha === head &&
            run?.head_repository?.full_name === repo;
        }
      } catch {
        ok = false;
      }
      trustedRuns.set(runId, ok);
    }
    if (ok) verified.push(item);
  }

  // Earliest receipt wins per recordId.
  verified.sort((a, b) => a.createdAtMs - b.createdAtMs);

  for (const { artifact, createdAtMs } of verified) {
    try {
      const zipUrl = `${baseApi}/repos/${repo}/actions/artifacts/${artifact.id}/zip`;
      let res = await fetcher(zipUrl, {
        headers,
        redirect: "manual",
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get("location") ?? "";
        if (!location.startsWith("https://")) continue;
        // Strip Authorization header on redirect so tokens never leak to blob storage.
        res = await fetcher(location, {
          redirect: "error",
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
      }
      if (!res.ok) continue;
      const zipBytes = await readBoundedBytes(res, maxArtifactBytes);
      let receipt;
      if (deps.extractZipJson) {
        const extracted = await deps.extractZipJson(zipBytes);
        const raw =
          typeof extracted === "string" || Buffer.isBuffer(extracted) || extracted instanceof Uint8Array
            ? extracted
            : JSON.stringify(extracted);
        receipt = parseProofReceipt(raw, head);
      } else {
        const extracted = await defaultExtractZipBytes(zipBytes, maxArtifactBytes);
        receipt = parseProofReceipt(extracted, head);
      }
      for (const recId of receipt.records) {
        if (!receipts.has(recId)) {
          receipts.set(recId, createdAtMs);
        }
      }
    } catch {
      // Skip malformed/unreadable artifacts without aborting other valid artifacts.
    }
  }

  return receipts;
}

/** Create a memoized per-record `receiptAt` resolver for a `(repo, head)` pair.
 * @param {{
 *   repo: string,
 *   head: string,
 *   token?: string,
 *   apiUrl?: string,
 *   maxPages?: number,
 *   maxArtifactBytes?: number,
 * }} options
 * @param {{
 *   fetch?: typeof fetch,
 *   extractZipJson?: (zipBytes: Buffer) => Promise<any> | any,
 * }} [deps] */
export function createReceiptResolver(options, deps = {}) {
  /** @type {Promise<Map<string, number>> | null} */
  let pending = null;
  const load = () => {
    if (!pending) pending = resolveProofReceipts(options, deps);
    return pending;
  };
  return async (/** @type {any} */ record) => {
    try {
      const map = await load();
      return map.get(recordId(record));
    } catch {
      return undefined;
    }
  };
}
