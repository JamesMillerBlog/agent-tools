#!/usr/bin/env node
// check-contract-tests.mjs --contract <path> [--repo-root <dir>]
// Scans test/**/*.{js,mjs} and relay/*.acceptance.mjs under --repo-root for references to non-glob
// entries in the contract's allowed-files. Exits 1 listing each uncovered test
// file on stderr unless it is covered by allowed-files, plannerTests, or
// forbidden-files. Exits 0 when all referencing tests are covered, 2 on usage
// errors.
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const USAGE = "usage: check-contract-tests.mjs --contract <path> [--repo-root <dir>]";
const GLOB_RE = /[*?[\]{}]/;

function normalizeRelPath(p) {
  return p.replaceAll("\\", "/").replace(/^\.\//, "");
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function globToRegex(pattern) {
  const norm = normalizeRelPath(pattern);
  let re = "^";
  for (let i = 0; i < norm.length; i++) {
    const ch = norm[i];
    if (ch === "*") {
      if (norm[i + 1] === "*") {
        if (norm[i + 2] === "/") {
          re += "(?:.*/)?";
          i += 2;
        } else {
          re += ".*";
          i += 1;
        }
      } else {
        re += "[^/]*";
      }
    } else if (ch === "?") {
      re += "[^/]";
    } else {
      re += escapeRegex(ch);
    }
  }
  re += "$";
  return new RegExp(re);
}

function parseContract(raw) {
  const trimmed = raw.trim();
  if (trimmed.startsWith("{")) {
    return JSON.parse(trimmed);
  }
  const sectionMatch = trimmed.match(
    /^##\s+Proof contract\b[\s\S]*?```json[ \t]*\r?\n([\s\S]*?)\r?\n```/im,
  );
  if (!sectionMatch) {
    throw new Error("missing '## Proof contract' JSON block");
  }
  return JSON.parse(sectionMatch[1]);
}

function collectTestFiles(dir, repoRoot, results = []) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if (error?.code === "ENOENT") return results;
    throw error;
  }
  for (const entry of entries) {
    if (entry.name === "node_modules") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      collectTestFiles(full, repoRoot, results);
    } else if (
      entry.isFile() &&
      (entry.name.endsWith(".js") || entry.name.endsWith(".mjs"))
    ) {
      results.push(normalizeRelPath(relative(repoRoot, full)));
    }
  }
  return results;
}

function makeRefRegex(token) {
  return new RegExp(`(?:^|[^A-Za-z0-9_.-])${escapeRegex(token)}(?:$|[^A-Za-z0-9_.-])`);
}

function toStringList(value) {
  if (!Array.isArray(value)) return [];
  return value.filter((item) => typeof item === "string" && item.length > 0);
}

export async function main(argv = [], deps = {}) {
  const out = deps.stdout ?? ((s) => process.stdout.write(`${s}\n`));
  const err = deps.stderr ?? ((s) => process.stderr.write(`${s}\n`));

  let contractPath;
  let repoRoot = process.cwd();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--contract") {
      contractPath = argv[++i];
      if (!contractPath) {
        err(`check-contract-tests: missing value for --contract\n${USAGE}`);
        return 2;
      }
    } else if (arg === "--repo-root") {
      repoRoot = argv[++i];
      if (!repoRoot) {
        err(`check-contract-tests: missing value for --repo-root\n${USAGE}`);
        return 2;
      }
    } else {
      err(`check-contract-tests: unknown option ${arg}\n${USAGE}`);
      return 2;
    }
  }

  if (!contractPath) {
    err(`check-contract-tests: --contract is required\n${USAGE}`);
    return 2;
  }

  let contract;
  try {
    const raw = readFileSync(contractPath, "utf8");
    contract = parseContract(raw);
  } catch (error) {
    err(
      `check-contract-tests: failed to read contract ${contractPath}: ${error?.message ?? error}`,
    );
    return 1;
  }

  const allowedFiles = toStringList(contract?.["allowed-files"]).map(normalizeRelPath);
  const forbiddenFiles = toStringList(contract?.["forbidden-files"]).map(normalizeRelPath);
  const plannerTests = (Array.isArray(contract?.plannerTests) ? contract.plannerTests : [])
    .map((entry) => (typeof entry === "string" ? entry : entry?.path))
    .filter((p) => typeof p === "string" && p.length > 0)
    .map(normalizeRelPath);

  const coverageMatchers = [...allowedFiles, ...plannerTests, ...forbiddenFiles].map(
    globToRegex,
  );
  const isCovered = (relPath) => coverageMatchers.some((re) => re.test(relPath));

  const targetFiles = allowedFiles
    .filter((p) => !GLOB_RE.test(p))
    .map((relPath) => {
      const base = basename(relPath);
      const matchers = [makeRefRegex(relPath)];
      if (base && base !== relPath) {
        matchers.push(makeRefRegex(base));
      }
      return { relPath, matchers };
    });

  try {
    if (!statSync(repoRoot).isDirectory()) throw new Error("not a directory");
  } catch {
    err(`check-contract-tests: --repo-root ${repoRoot} is not an existing directory`);
    return 2;
  }

  const relayAcceptance = (() => {
    try {
      return readdirSync(join(repoRoot, "relay"), { withFileTypes: true })
        .filter((e) => e.isFile() && e.name.endsWith(".acceptance.mjs"))
        .map((e) => `relay/${e.name}`);
    } catch (error) {
      if (error?.code === "ENOENT") return [];
      throw error;
    }
  })();
  const testFiles = [
    ...collectTestFiles(join(repoRoot, "test"), repoRoot),
    ...relayAcceptance,
  ].sort();
  const uncovered = [];

  for (const testRelPath of testFiles) {
    if (isCovered(testRelPath)) continue;
    const content = readFileSync(join(repoRoot, testRelPath), "utf8");
    const matchedTargets = targetFiles
      .filter(({ matchers }) => matchers.some((re) => re.test(content)))
      .map(({ relPath }) => relPath);
    if (matchedTargets.length > 0) {
      uncovered.push({ testRelPath, matchedTargets });
    }
  }

  if (uncovered.length > 0) {
    for (const item of uncovered) {
      err(
        `check-contract-tests: uncovered test ${item.testRelPath} references ${item.matchedTargets.join(", ")}`,
      );
    }
    return 1;
  }

  out(
    `check-contract-tests: ok (${targetFiles.length} allowed file(s), ${testFiles.length} test file(s) scanned)`,
  );
  return 0;
}

if (
  process.argv[1] &&
  realpathSync.native(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exitCode = await main(process.argv.slice(2));
}
