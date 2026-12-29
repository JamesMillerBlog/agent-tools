#!/usr/bin/env node
// @ts-check
// Safe host-only switch-on script for JAM-429 prepared patch.
// Defaults to preview (read-only). Pass --apply on the host to apply locally.
// Never pushes, never uses admin/bypass/force, and refuses inside a container.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_PATCH_REL = 'patches/jam429-container-merge/container-merge.patch';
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
 * Normalize a patch path by stripping leading a/ or b/ prefixes and normalizing segments.
 * Returns null for /dev/null or empty paths.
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
 * Returns true if a normalized path targets docs/.
 * @param {string | null} p
 */
function isDocsPath(p) {
  if (!p) return false;
  return p === 'docs' || p.startsWith('docs/');
}

/**
 * Extract source and destination paths from a git/unified patch.
 * Handles diff --git, quoted headers, rename/copy from/to, and ---/+++ lines.
 * @param {string} patchText
 * @returns {string[]}
 */
function extractPatchPaths(patchText) {
  /** @type {string[]} */
  const paths = [];
  const lines = patchText.split(/\r?\n/);
  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      const rest = line.slice('diff --git '.length);
      const first = readGitPathToken(rest, 0);
      if (first) {
        paths.push(first.value);
        const second = readGitPathToken(rest, first.nextIdx);
        if (second) paths.push(second.value);
      }
      // Also handle unquoted paths containing spaces (e.g. a/dir name/f b/docs/g).
      if (!rest.startsWith('"')) {
        const sepIdx = rest.indexOf(' b/');
        if (sepIdx !== -1) {
          paths.push(rest.slice(0, sepIdx));
          paths.push(rest.slice(sepIdx + 1));
        }
      }
    } else if (
      line.startsWith('rename from ') ||
      line.startsWith('rename to ') ||
      line.startsWith('copy from ') ||
      line.startsWith('copy to ')
    ) {
      const value = line.slice(line.indexOf(' ', line.indexOf(' ') + 1) + 1).trim();
      if (value) paths.push(unquoteGitPath(value));
    } else if (line.startsWith('--- ') || line.startsWith('+++ ')) {
      const rest = line.slice(4);
      if (rest.startsWith('"')) {
        const tok = readGitPathToken(rest, 0);
        if (tok) paths.push(tok.value);
      } else {
        const tabIdx = rest.indexOf('\t');
        const value = (tabIdx === -1 ? rest : rest.slice(0, tabIdx)).trim();
        if (value) paths.push(value);
      }
    }
  }
  return paths;
}

/**
 * Returns true if any source or destination path in the patch touches docs/.
 * @param {string} patchText
 */
function patchTouchesDocs(patchText) {
  return extractPatchPaths(patchText).some((raw) => isDocsPath(normalizePatchPath(raw)));
}

function detectContainer() {
  return (
    existsSync('/run/sdlc/token') ||
    existsSync('/.dockerenv') ||
    process.env.SDLC_CONTAINER === '1'
  );
}

/**
 * Preview or apply the JAM-429 container-merge patch safely on the host.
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
      error: 'Refused: switch-on-jam429.mjs must run on the host, not inside a container.',
    };
  }

  let repoRoot;
  try {
    repoRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd,
      encoding: 'utf8',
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
      code: 'SHA256_MISMATCH',
      sha256,
      expectedSha256,
      error: `Patch SHA-256 mismatch: expected ${expectedSha256}, got ${sha256}`,
    };
  }

  const patchText = patchBytes.toString('utf8');
  if (patchTouchesDocs(patchText)) {
    return {
      ok: false,
      code: 'DOCS_NOT_ALLOWED',
      sha256,
      error: 'Prepared patch must not touch docs/.',
    };
  }

  if (apply) {
    const status = execFileSync('git', ['status', '--porcelain'], {
      cwd: repoRoot,
      encoding: 'utf8',
    }).trim();
    if (status) {
      return {
        ok: false,
        code: 'DIRTY_TREE',
        sha256,
        error: 'Working tree is dirty; commit or clean changes before applying.',
      };
    }
  }

  try {
    execFileSync('git', ['apply', '--check', '-'], {
      cwd: repoRoot,
      input: patchBytes,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (err) {
    return {
      ok: false,
      code: 'PATCH_CHECK_FAILED',
      sha256,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  if (!apply) {
    return {
      ok: true,
      mode: 'preview',
      repoRoot,
      patchPath: targetPatch,
      sha256,
    };
  }

  execFileSync('git', ['apply', '-'], {
    cwd: repoRoot,
    input: patchBytes,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  return {
    ok: true,
    mode: 'applied',
    repoRoot,
    patchPath: targetPatch,
    sha256,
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
    console.error(`switch-on-jam429: ${result.code}: ${result.error}`);
    process.exit(1);
  }
  console.log(`mode: ${result.mode}`);
  console.log(`patch: ${result.patchPath}`);
  console.log(`sha256: ${result.sha256}`);
}
