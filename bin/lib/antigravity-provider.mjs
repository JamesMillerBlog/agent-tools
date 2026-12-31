// @ts-check
import { spawn } from "node:child_process";
import { renderAntigravityWrapper } from "../../src/lib/antigravity-provider.js";

export const ANTIGRAVITY_KEYCHAIN_SERVICE = "sdlc-antigravity-credential";
export const ANTIGRAVITY_CREDENTIAL_PATH = "/run/sdlc/antigravity/credential";
export const MIN_ANTIGRAVITY_CREDENTIAL_BYTES = 16;

/**
 * Validate and normalize an Antigravity CLI credential read from Keychain.
 * Trims surrounding whitespace and rejects non-strings, multi-line values,
 * or values shorter than 16 UTF-8 bytes. Never echoes the credential value.
 * @param {unknown} raw
 * @returns {string}
 */
export function parseAntigravityCredential(raw) {
  if (typeof raw !== "string") {
    throw new Error("Antigravity credential missing from Keychain");
  }
  const value = raw.trim();
  if (value.includes("\r") || value.includes("\n")) {
    throw new Error("Antigravity credential must be a single line");
  }
  if (Buffer.byteLength(value, "utf8") < MIN_ANTIGRAVITY_CREDENTIAL_BYTES) {
    throw new Error(
      `Antigravity credential is empty or too short (minimum ${MIN_ANTIGRAVITY_CREDENTIAL_BYTES} bytes)`,
    );
  }
  return value;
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
