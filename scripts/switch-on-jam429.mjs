#!/usr/bin/env node
// @ts-check
// Safe host-only switch-on script for JAM-429 prepared patch.
// Defaults to preview (read-only). Pass --apply on the host to apply locally.
// Never pushes, never uses admin/bypass/force, and refuses inside a container.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_PATCH_REL = 'patches/jam429-container-merge/container-merge.patch';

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
  if (/^diff --git a\/docs\//m.test(patchText)) {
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
    execFileSync('git', ['apply', '--check', targetPatch], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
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

  execFileSync('git', ['apply', targetPatch], {
    cwd: repoRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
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
    if (a === '--apply') apply = true;
    else if (a === '--expected-sha256') expectedSha256 = argv[++i] ?? null;
    else if (a === '--patch') patchPath = argv[++i];
    else return { error: `Unknown option: ${a}` };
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
