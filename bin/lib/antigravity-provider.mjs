// @ts-check
import { spawn } from "node:child_process";
import { renderAntigravityWrapper } from "../../src/lib/antigravity-provider.js";

export const ANTIGRAVITY_KEYCHAIN_SERVICE = "sdlc-antigravity-credential";
export const ANTIGRAVITY_CREDENTIAL_PATH = "/run/sdlc/antigravity/credential";
export const ANTIGRAVITY_TOKEN_PATH =
  "/run/sdlc/antigravity/antigravity-cli/antigravity-oauth-token";
export const MIN_ANTIGRAVITY_CREDENTIAL_BYTES = 16;

/**
 * Validate and normalize an Antigravity CLI StoredToken JSON credential read from Keychain.
 * Supports single-line JSON, pretty-printed multi-line JSON, and macOS Keychain hex-encoded JSON.
 * Requires token.refresh_token (non-empty string) and auth_method ("consumer" or "business").
 * Returns compact single-line JSON. Never echoes the credential value.
 * @param {unknown} raw
 * @returns {string}
 */
export function parseAntigravityCredential(raw) {
  if (typeof raw !== "string") {
    throw new Error("Antigravity credential missing from Keychain");
  }
  let text = raw.trim();
  if (!text) {
    throw new Error("Antigravity credential missing from Keychain");
  }
  if (/^[0-9a-fA-F]+$/.test(text) && text.length % 2 === 0 && text.length >= 32) {
    const decoded = Buffer.from(text, "hex").toString("utf8").trim();
    if (decoded.startsWith("{")) {
      text = decoded;
    }
  }
  let record;
  try {
    record = JSON.parse(text);
  } catch {
    throw new Error("Antigravity credential must be valid StoredToken JSON");
  }
  if (!record || typeof record !== "object" || Array.isArray(record)) {
    throw new Error("Antigravity credential must be a StoredToken JSON object");
  }
  const token = record.token;
  if (!token || typeof token !== "object" || Array.isArray(token)) {
    throw new Error("Antigravity StoredToken JSON must contain a token object");
  }
  if (typeof token.refresh_token !== "string" || token.refresh_token.trim().length === 0) {
    throw new Error("Antigravity StoredToken JSON must contain a non-empty token.refresh_token");
  }
  if (record.auth_method !== "consumer" && record.auth_method !== "business") {
    throw new Error(
      'Antigravity StoredToken JSON must specify auth_method "consumer" or "business"',
    );
  }
  const compact = JSON.stringify(record);
  if (Buffer.byteLength(compact, "utf8") < MIN_ANTIGRAVITY_CREDENTIAL_BYTES) {
    throw new Error(
      `Antigravity credential is empty or too short (minimum ${MIN_ANTIGRAVITY_CREDENTIAL_BYTES} bytes)`,
    );
  }
  return compact;
}

/**
 * Default silent subprocess runner for /usr/bin/security.
 * @param {string} command
 * @param {string[]} args
 * @returns {Promise<string>}
 */
function runSecurity(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "ignore"] });
    let output = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      output += chunk;
    });
    child.on("error", () => {
      reject(new Error(`${command} could not start`));
    });
    child.on("close", (code) => {
      if (code === 0) resolve(output);
      else reject(new Error("Antigravity credential missing from Keychain"));
    });
  });
}

/**
 * Read and validate the Antigravity credential from macOS Keychain.
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{ processRunner?: (cmd: string, args: string[]) => Promise<string> }} [options]
 * @returns {Promise<string>}
 */
export async function readAntigravityCredential(
  env = process.env,
  { processRunner = runSecurity } = {},
) {
  void env;
  const raw = await processRunner("/usr/bin/security", [
    "find-generic-password",
    "-s",
    ANTIGRAVITY_KEYCHAIN_SERVICE,
    "-w",
  ]);
  return parseAntigravityCredential(raw);
}

export { renderAntigravityWrapper };
