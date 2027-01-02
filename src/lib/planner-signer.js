// @ts-check
import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
} from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ALLOWED_REPOS, MAX_GRANT_LIFETIME_MS } from "./grant.js";
import {
  TICKET,
  planRecordPayload,
  validatePlannerTests,
} from "./contract-format.js";
import { encodePlanRecord, verifyPlanRecord } from "./contract-grant.js";

export const PLANNER_KEY_SERVICE = "sdlc-planner-key";
export const PLANNER_KEY_ACCOUNT = "JamesMillerBlog";
export const DEFAULT_KEY_ID = "planner-host-1";
export const DEFAULT_TTL_SECONDS = 24 * 3600;
export const MAX_TTL_SECONDS = Math.floor(MAX_GRANT_LIFETIME_MS / 1000);
export const DEFAULT_LEDGER_ISSUE = 115;
export const DEFAULT_RELAY_PLAN_RECORD_URL =
  "https://grant.jamesmiller.blog/api/plan-record";
export const CHECKOUT_REPO = "JamesMillerBlog/agent-tools";
const CHECKOUT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

const SECURITY = "/usr/bin/security";
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const B64URL_43_RE = /^[A-Za-z0-9_-]{43}$/;
const CONTAINER_FILES = ["/.dockerenv", "/run/.containerenv"];
const CONTAINER_ENV_VARS = [
  "SDLC_CONTAINER",
  "ORCA_CONTAINER",
  "CONTAINER",
  "KUBERNETES_SERVICE_HOST",
  "REMOTE_CONTAINERS",
];

/** @typedef {(command: string, args: string[], stdin?: string) => Promise<string>} Execute */

/**
 * Check whether an env var value is truthy (non-empty and not "0" or "false").
 * @param {string | undefined} value
 */
function isTruthyEnv(value) {
  if (typeof value !== "string") return false;
  const trimmed = value.trim().toLowerCase();
  return trimmed !== "" && trimmed !== "0" && trimmed !== "false";
}

/**
 * Fail closed unless running directly on a macOS host outside any container.
 * @param {{ platform?: string, env?: Record<string, string | undefined>, exists?: (p: string) => boolean }} [opts]
 */
export function assertHostEnvironment(opts = {}) {
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const exists = opts.exists ?? existsSync;

  if (platform !== "darwin") {
    throw new Error(
      "Planner key operations are macOS host-only; refusing to run on non-darwin platform",
    );
  }
  for (const marker of CONTAINER_FILES) {
    if (exists(marker)) {
      throw new Error(
        `Planner key operations are host-only; container marker detected (${marker})`,
      );
    }
  }
  for (const name of CONTAINER_ENV_VARS) {
    if (isTruthyEnv(env[name])) {
      throw new Error(
        `Planner key operations are host-only; container environment detected (${name})`,
      );
    }
  }
}

/**
 * Validate and normalize a public planner credential (strictly no private key `d` field).
 * @param {unknown} credential
 */
export function validatePublicPlannerCredential(credential) {
  if (!credential || typeof credential !== "object" || Array.isArray(credential)) {
    throw new Error("Invalid planner credential object");
  }
  const c = /** @type {Record<string, unknown>} */ (credential);
  if (c.v !== 1) throw new Error("Planner credential version must be 1");
  if (typeof c.keyId !== "string" || !c.keyId.trim()) {
    throw new Error("Planner credential keyId must be a non-empty string");
  }
  const jwk = c.publicKeyJwk;
  if (!jwk || typeof jwk !== "object" || Array.isArray(jwk)) {
    throw new Error("Planner credential publicKeyJwk must be an object");
  }
  const k = /** @type {Record<string, unknown>} */ (jwk);
  if ("d" in k && k.d !== undefined) {
    throw new Error("Planner public credential must not contain private field d");
  }
  if (k.kty !== "EC" || k.crv !== "P-256") {
    throw new Error("Planner public key must be EC P-256");
  }
  if (k.alg !== undefined && k.alg !== "ES256") {
    throw new Error("Planner public key alg must be ES256");
  }
  if (
    typeof k.x !== "string" ||
    !B64URL_43_RE.test(k.x) ||
    typeof k.y !== "string" ||
    !B64URL_43_RE.test(k.y)
  ) {
    throw new Error("Planner public key coordinates x/y must be 43-char base64url");
  }
  const publicKeyJwk = {
    kty: "EC",
    crv: "P-256",
    x: k.x,
    y: k.y,
    alg: "ES256",
  };
  createPublicKey({ key: publicKeyJwk, format: "jwk" });
  return { v: 1, keyId: c.keyId, publicKeyJwk };
}

/**
 * `/usr/bin/security` prints hex when the secret is multiline PEM stored via `-X`.
 * @param {string} raw
 */
function pemFromKeychain(raw) {
  const value = String(raw).trim();
  return /^(?:[0-9a-f]{2})+$/i.test(value)
    ? Buffer.from(value, "hex").toString("utf8")
    : value;
}

/**
 * Derive public planner credential object from an in-memory private PEM.
 * @param {string} privatePem
 * @param {string} keyId
 */
function publicCredentialFromPem(privatePem, keyId) {
  const privateKey = createPrivateKey(privatePem);
  const exported = createPublicKey(privateKey).export({ format: "jwk" });
  return validatePublicPlannerCredential({
    v: 1,
    keyId,
    publicKeyJwk: {
      kty: exported.kty,
      crv: exported.crv,
      x: exported.x,
      y: exported.y,
      alg: "ES256",
    },
  });
}

/**
 * Read the planner private PEM from macOS Keychain into memory only.
 * @param {Execute} execute
 * @param {{ service?: string, account?: string, platform?: string, env?: Record<string, string | undefined>, exists?: (p: string) => boolean }} opts
 */
async function readPlannerPem(execute, opts) {
  assertHostEnvironment(opts);
  const service = opts.service ?? PLANNER_KEY_SERVICE;
  const account = opts.account ?? PLANNER_KEY_ACCOUNT;
  const raw = await execute(SECURITY, [
    "find-generic-password",
    "-s",
    service,
    "-a",
    account,
    "-w",
  ]);
  return pemFromKeychain(raw);
}

/**
 * Generate an ES256 (EC P-256) planner key directly into macOS Keychain via
 * `/usr/bin/security -i` stdin (hex). Refuses to overwrite an existing item.
 * Returns only the public credential `{ v: 1, keyId, publicKeyJwk }`.
 *
 * @param {Execute} execute
 * @param {{
 *   keyId?: string,
 *   service?: string,
 *   account?: string,
 *   platform?: string,
 *   env?: Record<string, string | undefined>,
 *   exists?: (p: string) => boolean,
 * }} [opts]
 */
export async function initPlannerKey(execute, opts = {}) {
  assertHostEnvironment(opts);
  const service = opts.service ?? PLANNER_KEY_SERVICE;
  const account = opts.account ?? PLANNER_KEY_ACCOUNT;
  const keyId = opts.keyId ?? DEFAULT_KEY_ID;

  let alreadyExists = true;
  try {
    await execute(SECURITY, [
      "find-generic-password",
      "-s",
      service,
      "-a",
      account,
    ]);
  } catch {
    alreadyExists = false;
  }
  if (alreadyExists) {
    throw new Error(
      `Planner key already exists in Keychain (${service}/${account}); refusing to overwrite`,
    );
  }

  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const privatePem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const hex = Buffer.from(privatePem, "utf8").toString("hex");
  await execute(
    SECURITY,
    ["-i"],
    `add-generic-password -s ${service} -a ${account} -X ${hex}\n`,
  );
  return publicCredentialFromPem(privatePem, keyId);
}

/**
 * Read the planner key from macOS Keychain and return only its public credential.
 * @param {Execute} execute
 * @param {{
 *   keyId?: string,
 *   service?: string,
 *   account?: string,
 *   platform?: string,
 *   env?: Record<string, string | undefined>,
 *   exists?: (p: string) => boolean,
 * }} [opts]
 */
export async function readPlannerPublicCredential(execute, opts = {}) {
  const keyId = opts.keyId ?? DEFAULT_KEY_ID;
  const privatePem = await readPlannerPem(execute, opts);
  return publicCredentialFromPem(privatePem, keyId);
}

/**
 * Sign a `sdlc-plan-record-v1` amendment record with an in-memory private PEM,
 * self-verify against `verifyPlanRecord`, and return record, line, comment body,
 * and public credential.
 *
 * @param {string} privatePem
 * @param {{
 *   repo: string,
 *   ticket: string,
 *   prevHash: string,
 *   hash: string,
 *   plannerTests: Array<{ path: string, sha256: string }>,
 *   keyId?: string,
 *   ttlSeconds?: number,
 *   now?: number,
 * }} input
 */
export function signPlanRecordWithPem(privatePem, input) {
  const {
    repo,
    ticket,
    prevHash,
    hash,
    plannerTests,
    keyId = DEFAULT_KEY_ID,
    ttlSeconds = DEFAULT_TTL_SECONDS,
    now = Date.now(),
  } = input;

  if (!ALLOWED_REPOS.includes(repo)) {
    throw new Error(`Unsupported repository for plan record: ${repo}`);
  }
  if (!TICKET.test(ticket ?? "")) {
    throw new Error(`Invalid ticket identifier: ${ticket}`);
  }
  if (!SHA256_HEX_RE.test(prevHash ?? "")) {
    throw new Error("prevHash must be 64 lowercase hex characters");
  }
  if (!SHA256_HEX_RE.test(hash ?? "")) {
    throw new Error("hash must be 64 lowercase hex characters");
  }
  if (prevHash === hash) {
    throw new Error("prevHash and hash must differ for a plan amendment");
  }
  if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > MAX_TTL_SECONDS) {
    throw new Error(`TTL must be between 1 and ${MAX_TTL_SECONDS} seconds (24 hours max)`);
  }
  if (!Number.isFinite(now)) {
    throw new Error("Invalid clock timestamp");
  }
  const normalizedTests = validatePlannerTests(
    Array.isArray(plannerTests)
      ? [...plannerTests].sort((a, b) =>
          String(a?.path ?? "").localeCompare(String(b?.path ?? ""), "en"),
        )
      : plannerTests,
  );

  const issuedAt = new Date(now).toISOString();
  const exp = new Date(now + ttlSeconds * 1000).toISOString();
  const base = {
    kind: "plan-record",
    repo,
    ticket,
    prevHash,
    hash,
    plannerTests: normalizedTests,
    issuedAt,
    exp,
  };

  const privateKey = createPrivateKey(privatePem);
  const credential = publicCredentialFromPem(privatePem, keyId);
  const payload = planRecordPayload(base);
  const signature = sign("sha256", Buffer.from(payload, "utf8"), privateKey).toString(
    "base64url",
  );
  const record = { ...base, keyId: credential.keyId, signature };
  const line = encodePlanRecord(record);
  const commentBody = `Planner amendment ${ticket}: ${prevHash.slice(0, 12)} -> ${hash.slice(0, 12)}\n\n${line}`;

  const verdict = verifyPlanRecord(
    line,
    credential,
    { repo, ticket, prevHash, hash },
    now,
  );
  if (!verdict.valid) {
    throw new Error(`Self-verification failed: ${verdict.reason}`);
  }

  return { record, line, commentBody, credential };
}

/**
 * Load the planner private key from macOS Keychain (host-only) and sign a
 * `sdlc-plan-record-v1` amendment record.
 *
 * @param {Execute} execute
 * @param {{
 *   repo: string,
 *   ticket: string,
 *   prevHash: string,
 *   hash: string,
 *   plannerTests: Array<{ path: string, sha256: string }>,
 *   keyId?: string,
 *   ttlSeconds?: number,
 *   now?: number | (() => number),
 *   service?: string,
 *   account?: string,
 *   platform?: string,
 *   env?: Record<string, string | undefined>,
 *   exists?: (p: string) => boolean,
 * }} opts
 */
export async function signPlanRecordFromKeychain(execute, opts) {
  const privatePem = await readPlannerPem(execute, opts);
  const now = typeof opts.now === "function" ? opts.now() : opts.now;
  return signPlanRecordWithPem(privatePem, { ...opts, now });
}

/**
 * Resolve the GitHub ledger issue number from `rules/contract-grants.json`.
 * Configuration is read from the `agent-tools` checkout (not the caller's cwd)
 * and applies only to `JamesMillerBlog/agent-tools`; other repositories fail
 * closed and require an explicit `--ledger-issue`.
 * Defaults to `115` if the file is absent for the checkout repository.
 * @param {string} [repoRoot]
 * @param {string} [repo]
 */
export function resolveLedgerIssue(
  repoRoot = CHECKOUT_ROOT,
  repo = CHECKOUT_REPO,
) {
  if (repo !== CHECKOUT_REPO) {
    throw new Error(
      `--ledger-issue is required for ${repo}; checkout rules/contract-grants.json applies only to ${CHECKOUT_REPO}`,
    );
  }
  const configPath = join(repoRoot, "rules", "contract-grants.json");
  if (!existsSync(configPath)) return DEFAULT_LEDGER_ISSUE;
  const parsed = JSON.parse(readFileSync(configPath, "utf8"));
  if (Number.isSafeInteger(parsed?.ledgerIssue) && parsed.ledgerIssue > 0) {
    return parsed.ledgerIssue;
  }
  return DEFAULT_LEDGER_ISSUE;
}

/**
 * Post a signed plan-record comment to the GitHub ledger issue using Bearer auth.
 * Never echoes tokens or error response bodies.
 *
 * @param {{
 *   repo: string,
 *   ledgerIssue?: number,
 *   commentBody: string,
 *   token?: string,
 *   fetcher?: typeof globalThis.fetch,
 * }} input
 */
export async function postPlanRecordComment({
  repo,
  ledgerIssue = repo === CHECKOUT_REPO ? DEFAULT_LEDGER_ISSUE : undefined,
  commentBody,
  token,
  fetcher = globalThis.fetch,
}) {
  if (typeof token !== "string" || !token.trim()) {
    throw new Error("SDLC_GH_TOKEN is required to post to the ledger issue");
  }
  if (!ALLOWED_REPOS.includes(repo)) {
    throw new Error(`Unsupported repository for ledger post: ${repo}`);
  }
  if (!Number.isSafeInteger(ledgerIssue) || ledgerIssue < 1) {
    throw new Error("Invalid ledger issue number");
  }
  if (typeof fetcher !== "function") {
    throw new Error("HTTP fetch implementation unavailable");
  }
  const url = `https://api.github.com/repos/${repo}/issues/${ledgerIssue}/comments`;
  const response = await fetcher(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
      "User-Agent": "agent-tools-planner-sign",
    },
    body: JSON.stringify({ body: commentBody }),
  });
  if (!response.ok) {
    throw new Error(`Failed to post plan record comment: HTTP ${response.status}`);
  }
  const data = /** @type {{ id?: number, html_url?: string }} */ (
    await response.json()
  );
  return {
    ledgerIssue,
    commentId: data.id,
    url: data.html_url,
  };
}

/**
 * Post a signed `sdlc-plan-record-v1` line to the `sdlc-grant-relay` Worker's
 * `/api/plan-record` endpoint using Cloudflare Access service-token headers.
 * Enforces HTTPS-only relay URLs and never echoes secrets or response bodies.
 *
 * @param {{
 *   relayUrl?: string,
 *   line: string,
 *   accessClientId?: string,
 *   accessClientSecret?: string,
 *   fetcher?: typeof globalThis.fetch,
 * }} input
 */
export async function postPlanRecordToRelay({
  relayUrl = DEFAULT_RELAY_PLAN_RECORD_URL,
  line,
  accessClientId,
  accessClientSecret,
  fetcher = globalThis.fetch,
}) {
  let parsedUrl;
  try {
    parsedUrl = new URL(relayUrl);
  } catch {
    throw new Error("Relay URL must be a valid https:// URL");
  }
  if (parsedUrl.protocol !== "https:") {
    throw new Error("Relay URL must use https://");
  }
  if (
    typeof accessClientId !== "string" ||
    !accessClientId.trim() ||
    typeof accessClientSecret !== "string" ||
    !accessClientSecret.trim()
  ) {
    throw new Error(
      "SDLC_ACCESS_CLIENT_ID and SDLC_ACCESS_CLIENT_SECRET are required to post via the relay",
    );
  }
  if (typeof line !== "string" || !line.startsWith("sdlc-plan-record-v1 ")) {
    throw new Error("Invalid sdlc-plan-record-v1 line");
  }
  if (typeof fetcher !== "function") {
    throw new Error("HTTP fetch implementation unavailable");
  }
  const response = await fetcher(parsedUrl.toString(), {
    method: "POST",
    redirect: "error",
    headers: {
      "CF-Access-Client-Id": accessClientId,
      "CF-Access-Client-Secret": accessClientSecret,
      "Content-Type": "application/json",
      Accept: "application/json",
      "User-Agent": "agent-tools-planner-sign",
    },
    body: JSON.stringify({ line }),
  });
  if (!response.ok) {
    throw new Error(
      `Failed to post plan record to relay: HTTP ${response.status}`,
    );
  }
  const data = /** @type {{ ok?: boolean, status?: string, ledgerIssue?: number, commentId?: number }} */ (
    await response.json()
  );
  if (data?.ok === false) {
    throw new Error("Relay refused plan record");
  }
  if (
    data?.ok !== true ||
    (data.status !== "posted" && data.status !== "skipped") ||
    !Number.isSafeInteger(data.ledgerIssue) ||
    data.ledgerIssue < 1 ||
    !Number.isSafeInteger(data.commentId) ||
    data.commentId < 1
  ) {
    throw new Error("Relay did not confirm plan record delivery");
  }
  return {
    status: data.status,
    ledgerIssue: data.ledgerIssue,
    commentId: data.commentId,
  };
}
