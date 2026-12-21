#!/usr/bin/env node
// JAM-349: Scan Orca profile and userData files (raw bytes, including SQLite) for
// token-shaped strings and values read in-process from the credential file itself.
// Prints ONLY file path, match kind and count — never matched text or credential values.
// Exits 1 if any match is found outside /run/sdlc/auth/credential; exits 0 if none.
import * as fsp from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const DEFAULT_CREDENTIAL_PATH = "/run/sdlc/auth/credential";

const CREDENTIAL_KEY_RE = /session.?id|token|secret|access|refresh/i;
const PATTERNS = [
  ["jwt", /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g],
  ["bearer", /Bearer\s+\S+/gi],
  ["json-secret-key", /"[^"]*(?:token|secret)[^"]*"\s*:\s*"[^"]+"/gi],
  ["long-hex", /\b[0-9a-fA-F]{32,}\b/g],
  ["long-base64", /(?<![A-Za-z0-9+/=_-])[A-Za-z0-9+/=_-]{32,}(?![A-Za-z0-9+/=_-])/g],
];

function collectStrings(value, out) {
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out);
    return;
  }
  for (const [k, v] of Object.entries(value)) {
    if (typeof v === "string" && CREDENTIAL_KEY_RE.test(k)) {
      const trimmed = v.trim();
      if (trimmed.length >= 8) out.add(trimmed);
    } else if (v && typeof v === "object") {
      collectStrings(v, out);
    }
  }
}

/**
 * Extract candidate session id / token byte needles from the credential file in-process.
 * Encrypted or non-JSON credential files yield an empty array without error or output.
 */
export function extractNeedlesFromCredential(buf) {
  if (!buf || !buf.length) return [];
  const text = buf.toString("utf8").trim();
  if (!text.startsWith("{") && !text.startsWith("[")) return [];
  try {
    const parsed = JSON.parse(text);
    const strings = new Set();
    collectStrings(parsed, strings);
    return [...strings].map((s) => Buffer.from(s, "utf8"));
  } catch {
    return [];
  }
}

function countOccurrences(haystack, needle) {
  if (!needle.length) return 0;
  let count = 0;
  let offset = 0;
  while (offset <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, offset);
    if (idx === -1) break;
    count++;
    offset = idx + needle.length;
  }
  return count;
}

/**
 * Scan raw bytes for credential needles and token-shaped patterns.
 * Returns only [{ kind, count }] — never matched text.
 */
export function scanBuffer(buf, needles = []) {
  const counts = new Map();
  const add = (kind, n) => {
    if (n > 0) counts.set(kind, (counts.get(kind) || 0) + n);
  };

  for (const needle of needles) {
    add("credential-value", countOccurrences(buf, needle));
  }

  // Decode as latin1 so arbitrary binary bytes (e.g. SQLite pages) map 1:1 with no loss.
  const raw = buf.toString("latin1");
  for (const [kind, regex] of PATTERNS) {
    regex.lastIndex = 0;
    const matches = raw.match(regex);
    if (matches?.length) add(kind, matches.length);
  }

  return [...counts.entries()].map(([kind, count]) => ({ kind, count }));
}

async function resolveSafe(fs, p) {
  const abs = resolve(p);
  try {
    return await fs.realpath(abs);
  } catch {
    return abs;
  }
}

/**
 * Recursively scan files under `roots` for token-shaped strings and credential values.
 * Skips symlinks whose resolved target is an allowed credential path.
 * Never outputs matched text or credential bytes.
 */
export async function scanPaths(
  {
    roots = [],
    credentialPath = DEFAULT_CREDENTIAL_PATH,
    allowedPaths = [DEFAULT_CREDENTIAL_PATH],
  } = {},
  { fs = fsp } = {},
) {
  const allowed = new Set();
  for (const p of [...allowedPaths, credentialPath]) {
    if (!p) continue;
    allowed.add(resolve(p));
    allowed.add(await resolveSafe(fs, p));
  }

  let needles = [];
  if (credentialPath) {
    try {
      const buf = await fs.readFile(credentialPath);
      needles = extractNeedlesFromCredential(buf);
    } catch {
      needles = [];
    }
  }

  const findings = [];
  const walk = async (dir) => {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch (err) {
      if (err?.code === "ENOENT" || err?.code === "ENOTDIR") return;
      throw err;
    }
    for (const entry of entries) {
      const p = join(dir, entry.name);
      const st = await fs.lstat(p);
      if (st.isSymbolicLink()) {
        const target = await resolveSafe(fs, p);
        if (allowed.has(target)) continue;
        // Do not follow symlinks outside allowed credential path.
        continue;
      }
      if (st.isDirectory()) {
        await walk(p);
        continue;
      }
      if (!st.isFile()) continue;
      if (allowed.has(resolve(p)) || allowed.has(await resolveSafe(fs, p))) continue;
      const buf = await fs.readFile(p);
      for (const { kind, count } of scanBuffer(buf, needles)) {
        findings.push({ path: p, kind, count });
      }
    }
  };

  for (const root of roots) {
    await walk(root);
  }

  return {
    ok: findings.length === 0,
    exitCode: findings.length === 0 ? 0 : 1,
    findings,
  };
}

function parseArgs(argv) {
  const roots = [];
  let credentialPath = DEFAULT_CREDENTIAL_PATH;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--root" && argv[i + 1]) roots.push(argv[++i]);
    else if (a === "--credential" && argv[i + 1]) credentialPath = argv[++i];
    else if (a === "--json") continue;
    else throw new Error("Usage: keith-profile-scan.mjs [--root DIR]... [--credential PATH] [--json]");
  }
  if (!roots.length) {
    roots.push(join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "orca"));
  }
  return { roots, credentialPath };
}

export async function main(argv = process.argv.slice(2)) {
  const { roots, credentialPath } = parseArgs(argv);
  const result = await scanPaths({ roots, credentialPath });
  console.log(JSON.stringify({ ok: result.ok, findings: result.findings }));
  process.exitCode = result.exitCode;
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}
