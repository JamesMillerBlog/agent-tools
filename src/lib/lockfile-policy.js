// @ts-check
import { execFile } from 'node:child_process';
import { dirname, posix } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);

/**
 * @typedef {{ lockfile: string, expectedPackageJson: string, reason: string }} LockfileViolation
 * @typedef {{ ok: boolean, violations: LockfileViolation[] }} LockfilePolicyResult
 */

/** @param {string} file */
function normalize(file) {
  return file.replace(/\\/g, '/').replace(/^\.\//, '');
}

/**
 * Policy: a lockfile (`package-lock.json` at root or any subdirectory) may
 * change in a PR only when the matching `package.json` in the same directory
 * also changes in the same diff. Changing `package.json` alone is allowed
 * (e.g., scripts or metadata updates).
 *
 * @param {string[]} changedFiles
 * @returns {LockfilePolicyResult}
 */
export function checkLockfilePolicy(changedFiles) {
  const normalized = new Set(changedFiles.map(normalize).filter(Boolean));
  /** @type {LockfileViolation[]} */
  const violations = [];

  for (const file of [...normalized].sort()) {
    if (posix.basename(file) !== 'package-lock.json') continue;
    const dir = dirname(file);
    const expectedPackageJson = dir === '.' ? 'package.json' : posix.join(dir, 'package.json');
    if (!normalized.has(expectedPackageJson)) {
      violations.push({
        lockfile: file,
        expectedPackageJson,
        reason: `${file} changed without matching ${expectedPackageJson} change`,
      });
    }
  }

  return { ok: violations.length === 0, violations };
}

/**
 * Parses the base-side `.sdlc/code-standards` opt-in marker file.
 * Defaults to `false` (off) when absent, empty, invalid JSON, or when `enabled`
 * is not the strict boolean `true`.
 *
 * @param {string | null | undefined} raw
 * @returns {boolean}
 */
export function isCodeStandardsEnabled(raw) {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const parsed = JSON.parse(trimmed);
    return (
      parsed !== null &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      parsed.enabled === true
    );
  } catch {
    return false;
  }
}

/**
 * CLI entrypoint for CI and local verification:
 *   node src/lib/lockfile-policy.js --base <ref> [--head <ref>]
 * Exits 0 when the policy passes, 1 on violations, 2 on usage/git errors.
 *
 * @param {string[]} args
 * @returns {Promise<number>}
 */
async function main(args) {
  let base = '';
  let head = 'HEAD';
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--base' && args[i + 1]) {
      base = args[i + 1];
      i += 1;
    } else if (arg === '--head' && args[i + 1]) {
      head = args[i + 1];
      i += 1;
    } else {
      process.stderr.write(`usage: node src/lib/lockfile-policy.js --base <ref> [--head <ref>]\n`);
      return 2;
    }
  }
  if (!base) {
    process.stderr.write(`usage: node src/lib/lockfile-policy.js --base <ref> [--head <ref>]\n`);
    return 2;
  }

  try {
    const { stdout } = await exec(
      'git',
      [
        '-c',
        `safe.directory=${process.cwd()}`,
        '-c',
        'core.quotepath=off',
        'diff',
        '--no-renames',
        '--name-only',
        '-z',
        `${base}...${head}`,
        '--',
      ],
      { maxBuffer: 64 * 1024 * 1024 },
    );
    const changed = stdout.split('\0').filter(Boolean);
    const result = checkLockfilePolicy(changed);
    if (!result.ok) {
      for (const v of result.violations) {
        process.stderr.write(`lockfile-policy: ${v.reason}\n`);
      }
      return 1;
    }
    process.stdout.write('lockfile-policy: ok\n');
    return 0;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`lockfile-policy: failed to diff ${base}...${head}: ${message}\n`);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
