#!/usr/bin/env node
// @ts-check
// One-time host switch-on for the JAM-428 restricted-files grant (prepared patch).
// James runs this himself on his Mac after the JAM-428 bootstrap PR merges.
//
// Defaults to a READ-ONLY preview: it lists the exact locked files the patch touches,
// verifies the patch's SHA-256, requires a clean working tree and confirms the patch
// applies cleanly. Only `--apply` writes to the working tree (James then inspects the
// diff and commits with his own credential). It never publishes, never merges, never
// touches credentials or passkeys, and refuses to run inside any container.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_PATCH_REL = 'patches/restricted-files-grant/switch-on.patch';
const SHA256_RE = /^[0-9a-f]{64}$/;

/**
 * Decode a Git C-style quoted path (e.g. "docs/foo bar.md" or "docs/\303\251.md").
 * @param {string} token
 */
function unquoteGitPath(token) {
  if (!token.startsWith('"') || !token.endsWith('"') || token.length < 2) {
    return token;
  }
  const inner = token.slice(1, -1);
  /** @type {number[]} */
  const bytes = [];
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch !== '\\') {
      bytes.push(...Buffer.from(ch, 'utf8'));
      continue;
    }
    const next = inner[++i];
    if (next === undefined) break;
    if (next >= '0' && next <= '7') {
      let oct = next;
      while (oct.length < 3 && i + 1 < inner.length && inner[i + 1] >= '0' && inner[i + 1] <= '7') {
        oct += inner[++i];
      }
      bytes.push(parseInt(oct, 8) & 0xff);
    } else if (next === 'n') bytes.push(0x0a);
    else if (next === 'r') bytes.push(0x0d);
    else if (next === 't') bytes.push(0x09);
    else if (next === 'b') bytes.push(0x08);
    else if (next === 'f') bytes.push(0x0c);
    else if (next === 'a') bytes.push(0x07);
    else if (next === 'v') bytes.push(0x0b);
    else if (next === '\\') bytes.push(0x5c);
    else if (next === '"') bytes.push(0x22);
    else bytes.push(...Buffer.from(next, 'utf8'));
  }
  return Buffer.from(bytes).toString('utf8');
}

/**
 * Read a single Git path token starting at startIdx, respecting C-style quotes.
 * @param {string} str
 * @param {number} startIdx
 * @returns {{ value: string, nextIdx: number } | null}
 */
function readGitPathToken(str, startIdx) {
  let i = startIdx;
  while (i < str.length && (str[i] === ' ' || str[i] === '\t')) i++;
  if (i >= str.length) return null;
  if (str[i] === '"') {
    const begin = i++;
    while (i < str.length) {
      if (str[i] === '\\') {
        i += 2;
      } else if (str[i] === '"') {
        i++;
        return { value: unquoteGitPath(str.slice(begin, i)), nextIdx: i };
      } else {
        i++;
      }
    }
    return { value: unquoteGitPath(str.slice(begin)), nextIdx: str.length };
  }
  const begin = i;
  while (i < str.length && str[i] !== ' ' && str[i] !== '\t') i++;
  return { value: str.slice(begin, i), nextIdx: i };
}

/**
 * Normalize a patch path by stripping leading a/ or b/ prefixes. Returns null for
 * /dev/null or empty paths.
 * @param {string} raw
 */
function normalizePatchPath(raw) {
  const unquoted = unquoteGitPath(raw.trim());
  if (!unquoted || unquoted === '/dev/null') return null;
  let p = unquoted;
  if (p.startsWith('a/') || p.startsWith('b/')) {
    p = p.slice(2);
  }
  p = posix.normalize(p.replace(/^\/+/, ''));
  return p || null;
}

/**
 * The repo-relative files a unified Git patch touches (both sides of renames),
 * unique and sorted. Presentation only: authority stays with `git apply`.
 * @param {string} patchText
 * @returns {string[]}
 */
function extractPatchPaths(patchText) {
  /** @type {Set<string>} */
  const paths = new Set();
  for (const line of patchText.split(/\r?\n/)) {
    if (line.startsWith('diff --git ')) {
      const rest = line.slice('diff --git '.length);
      const first = readGitPathToken(rest, 0);
      if (first) {
        const second = readGitPathToken(rest, first.nextIdx);
        for (const raw of [first.value, second?.value]) {
          const p = raw ? normalizePatchPath(raw) : null;
          if (p) paths.add(p);
        }
      }
    } else if (
      line.startsWith('rename from ') ||
      line.startsWith('rename to ') ||
      line.startsWith('copy from ') ||
      line.startsWith('copy to ')
    ) {
      const value = line.slice(line.indexOf(' ', line.indexOf(' ') + 1) + 1).trim();
      const p = value ? normalizePatchPath(value) : null;
      if (p) paths.add(p);
    }
  }
  return [...paths].sort();
}

function detectContainer() {
  return (
    existsSync('/run/sdlc/token') || existsSync('/.dockerenv') || process.env.SDLC_CONTAINER === '1'
  );
}

// Git subprocesses must target the given cwd only: inherited repository-location
// variables (GIT_DIR, GIT_WORK_TREE, ...) would silently redirect them to another
// repository, so every git call runs with a scrubbed environment.
function gitEnv() {
  const env = { ...process.env };
  for (const key of [
    'GIT_DIR',
    'GIT_WORK_TREE',
    'GIT_INDEX_FILE',
    'GIT_OBJECT_DIRECTORY',
    'GIT_COMMON_DIR',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  ])
    delete env[key];
  return env;
}

/**
 * Preview (default) or apply the prepared JAM-428 switch-on patch on the host.
 * Preview never modifies the working tree. Both modes require a clean tree, an
 * exact SHA-256 match and a clean `git apply` check; any drift fails closed.
 * @param {{
 *   cwd?: string,
 *   patchPath?: string,
 *   apply?: boolean,
 *   expectedSha256?: string | null,
 *   insideContainer?: boolean,
 * }} [options]
 */
export async function runSwitchOn({
  cwd = process.cwd(),
  patchPath,
  apply = false,
  expectedSha256 = null,
  insideContainer,
} = {}) {
  const isContainer = insideContainer ?? detectContainer();
  if (isContainer) {
    return {
      ok: false,
      code: 'CONTAINER_REFUSED',
      error:
        'Refused: switch-on-restricted-grant.mjs must run on the host, never inside a container.',
    };
  }

  let repoRoot;
  try {
    repoRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd,
      encoding: 'utf8',
      env: gitEnv(),
    }).trim();
  } catch (err) {
    return {
      ok: false,
      code: 'NOT_A_GIT_REPO',
      error: err instanceof Error ? err.message : String(err),
    };
  }

  const targetPatch = patchPath ? resolve(cwd, patchPath) : join(repoRoot, DEFAULT_PATCH_REL);
  if (!existsSync(targetPatch)) {
    return {
      ok: false,
      code: 'PATCH_MISSING',
      error: `Prepared patch not found: ${targetPatch}`,
    };
  }

  const patchBytes = readFileSync(targetPatch);
  const sha256 = createHash('sha256').update(patchBytes).digest('hex');

  if (expectedSha256 && sha256.toLowerCase() !== expectedSha256.trim().toLowerCase()) {
    return {
      ok: false,
      code: 'HASH_MISMATCH',
      sha256,
      expectedSha256,
      error: `Patch SHA-256 mismatch: expected ${expectedSha256}, got ${sha256}. The prepared patch drifted; do not apply it.`,
    };
  }

  const files = extractPatchPaths(patchBytes.toString('utf8'));
  if (!files.length) {
    return {
      ok: false,
      code: 'PATCH_EMPTY',
      sha256,
      error: 'Prepared patch lists no files; refusing to run it.',
    };
  }

  const status = execFileSync('git', ['status', '--porcelain'], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: gitEnv(),
  }).trim();
  if (status) {
    return {
      ok: false,
      code: 'DIRTY_TREE',
      sha256,
      files,
      error: 'Working tree is dirty; commit or clean changes before switching on.',
    };
  }

  // Both git commands consume the exact bytes whose SHA-256 was verified above
  // through stdin, never the path again: a patch swapped on disk after the hash
  // check cannot be applied.
  try {
    execFileSync('git', ['apply', '--check', '-'], {
      cwd: repoRoot,
      input: patchBytes,
      encoding: 'utf8',
      env: gitEnv(),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (err) {
    return {
      ok: false,
      code: 'PATCH_DRIFT',
      sha256,
      files,
      error: `Patch does not apply cleanly to this tree: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (!apply) {
    return {
      ok: true,
      mode: 'preview',
      applied: false,
      repoRoot,
      patchPath: targetPatch,
      sha256,
      files,
    };
  }

  execFileSync('git', ['apply', '-'], {
    cwd: repoRoot,
    input: patchBytes,
    encoding: 'utf8',
    env: gitEnv(),
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  return {
    ok: true,
    mode: 'applied',
    applied: true,
    repoRoot,
    patchPath: targetPatch,
    sha256,
    files,
  };
}

function parseCliArgs(argv) {
  let apply = false;
  let expectedSha256 = null;
  let patchPath;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--apply') {
      apply = true;
    } else if (a === '--expected-sha256') {
      const val = argv[++i];
      if (val === undefined || val.trim() === '' || val.startsWith('-')) {
        return { error: '--expected-sha256 requires a non-empty SHA-256 hex value' };
      }
      if (!SHA256_RE.test(val)) {
        return { error: '--expected-sha256 must match /^[0-9a-f]{64}$/' };
      }
      expectedSha256 = val;
    } else if (a === '--patch') {
      const val = argv[++i];
      if (val === undefined || val.trim() === '' || val.startsWith('-')) {
        return { error: '--patch requires a non-empty file path' };
      }
      patchPath = val;
    } else {
      return { error: `Unknown option: ${a}` };
    }
  }
  if (!expectedSha256) {
    return { error: 'refusing to run without --expected-sha256: the patch hash must be verified' };
  }
  return { apply, expectedSha256, patchPath };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const parsed = parseCliArgs(process.argv.slice(2));
  if ('error' in parsed) {
    console.error(parsed.error);
    process.exit(2);
  }
  const result = await runSwitchOn(parsed);
  if (!result.ok) {
    console.error(`switch-on-restricted-grant: ${result.code}: ${result.error}`);
    process.exit(1);
  }
  console.log(`mode: ${result.mode}`);
  console.log(`patch: ${result.patchPath}`);
  console.log(`sha256: ${result.sha256}`);
  console.log(`files (${result.files.length}):`);
  for (const f of result.files) console.log(`  - ${f}`);
  if (result.mode === 'preview') {
    console.log(
      'Read-only preview complete. Re-run with --apply to write these changes to the working tree.',
    );
  } else {
    console.log(
      'Applied to the working tree. Inspect the diff, then commit with your own credential.',
    );
  }
}
