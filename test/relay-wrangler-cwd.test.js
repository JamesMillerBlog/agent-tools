// JAM-360: verify relay/wrangler.toml [build] cwd fix delivered as an admin patch.
// Valid BEFORE and AFTER the admin patch lands; no network or credentials required.
import { describe, it, expect } from 'vitest';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const WRANGLER_PATH = join(ROOT, 'relay/wrangler.toml');
const PATCH_DIR = join(ROOT, 'patches/relay-wrangler-cwd');
const PATCH_PATH = join(PATCH_DIR, 'relay-wrangler-cwd.patch');
const README_PATH = join(PATCH_DIR, 'README.md');

/**
 * Minimal strict TOML parser for the [build] table's `command` and `cwd` keys.
 * Rejects missing/duplicate [build] tables and missing or unquoted string values.
 */
function parseBuildSection(toml) {
  const lines = toml.split(/\r?\n/);
  let inBuild = false;
  let seenBuild = false;
  const entries = {};

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const section = /^\[([^\]]+)\]$/.exec(line);
    if (section) {
      if (section[1].trim() === 'build') {
        if (seenBuild) throw new Error('Duplicate [build] section');
        seenBuild = true;
        inBuild = true;
      } else {
        inBuild = false;
      }
      continue;
    }

    if (!inBuild) continue;
    const kv = /^([A-Za-z0-9_-]+)\s*=\s*"([^"]*)"\s*(?:#.*)?$/.exec(line);
    if (!kv) {
      throw new Error(`Unsupported or non-quoted line in [build]: ${line}`);
    }
    const [, key, value] = kv;
    if (Object.hasOwn(entries, key)) {
      throw new Error(`Duplicate key in [build]: ${key}`);
    }
    entries[key] = value;
  }

  if (!seenBuild) throw new Error('Missing [build] section');
  if (typeof entries.command !== 'string' || !entries.command) {
    throw new Error('Missing [build].command');
  }
  if (typeof entries.cwd !== 'string' || !entries.cwd) {
    throw new Error('Missing [build].cwd');
  }
  return entries;
}

/**
 * Compute the resolved build script path from the repo root deploy cwd,
 * matching how `relay/deploy-private.mjs` and `relay/deploy.sh` invoke wrangler.
 */
function resolveBuildScript(rootDeployCwd, build) {
  const parts = build.command.trim().split(/\s+/);
  if (parts.length !== 2 || parts[0] !== 'node') {
    throw new Error(`Unexpected [build].command format: ${build.command}`);
  }
  const scriptPath = parts[1];
  const resolved = resolve(rootDeployCwd, build.cwd, scriptPath);
  const rel = relative(rootDeployCwd, resolved);
  const insideRepo = rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
  return { scriptPath, resolved, rel, insideRepo };
}

function applyPatchToTempCopy(patchPath) {
  const tmp = mkdtempSync(join(tmpdir(), 'relay-wrangler-cwd-'));
  try {
    mkdirSync(join(tmp, 'relay'), { recursive: true });
    writeFileSync(join(tmp, 'relay/wrangler.toml'), readFileSync(WRANGLER_PATH));
    const init = spawnSync('git', ['init', '-q'], { cwd: tmp, encoding: 'utf8' });
    if (init.status !== 0) throw new Error(`git init failed: ${init.stderr}`);
    const check = spawnSync('git', ['apply', '--check', patchPath], { cwd: tmp, encoding: 'utf8' });
    if (check.status !== 0) throw new Error(`git apply --check failed: ${check.stderr}`);
    const apply = spawnSync('git', ['apply', patchPath], { cwd: tmp, encoding: 'utf8' });
    if (apply.status !== 0) throw new Error(`git apply failed: ${apply.stderr}`);
    return readFileSync(join(tmp, 'relay/wrangler.toml'), 'utf8');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const liveToml = readFileSync(WRANGLER_PATH, 'utf8');
const liveBuild = parseBuildSection(liveToml);
const isAlreadyLanded = liveBuild.cwd === '.';

describe('relay/wrangler.toml [build] cwd fix (JAM-360)', () => {
  it('strict parser rejects missing [build], missing cwd, and detects out-of-repo escape', () => {
    expect(() => parseBuildSection('name = "x"\n')).toThrow(/Missing \[build\]/);
    expect(() => parseBuildSection('[build]\ncommand = "node relay/build-assets.mjs"\n')).toThrow(/Missing \[build\]\.cwd/);
    const escaped = resolveBuildScript(ROOT, {
      command: 'node relay/build-assets.mjs',
      cwd: '..',
    });
    expect(escaped.insideRepo).toBe(false);
    expect(escaped.rel.startsWith('..')).toBe(true);
  });

  it('deploy-private.mjs spawns wrangler with cwd = repo root', () => {
    const deployPrivate = readFileSync(join(ROOT, 'relay/deploy-private.mjs'), 'utf8');
    expect(deployPrivate).toMatch(/spawnSync\("npx",\s*args,\s*\{\s*cwd:\s*root,\s*stdio:\s*"inherit"\s*\}\)/);
    expect(deployPrivate).toMatch(/--config",\s*\n?\s*"relay\/wrangler\.toml"/);
  });

  it('patches/relay-wrangler-cwd bundle contains patch and README with apply order and rollback', () => {
    expect(existsSync(PATCH_PATH), 'missing relay-wrangler-cwd.patch').toBe(true);
    expect(existsSync(README_PATH), 'missing README.md').toBe(true);
    const readme = readFileSync(README_PATH, 'utf8');
    expect(readme).toMatch(/relay\/wrangler\.toml/);
    expect(readme).toMatch(/git apply --check/);
    expect(readme).toMatch(/rollback/i);
    expect(readme).toMatch(/apply order/i);
    const patch = readFileSync(PATCH_PATH, 'utf8');
    expect(patch).toContain('--- a/relay/wrangler.toml');
    expect(patch).toContain('+++ b/relay/wrangler.toml');
    expect(patch).toContain('-cwd = ".."');
    expect(patch).toContain('+cwd = "."');
  });

  it('patched relay/wrangler.toml resolves [build] script inside the repo to an existing file', () => {
    const patchedToml = isAlreadyLanded ? liveToml : applyPatchToTempCopy(PATCH_PATH);
    const build = parseBuildSection(patchedToml);
    expect(build.cwd).toBe('.');
    const { resolved, insideRepo } = resolveBuildScript(ROOT, build);
    expect(insideRepo).toBe(true);
    expect(existsSync(resolved)).toBe(true);
    expect(resolved).toBe(join(ROOT, 'relay/build-assets.mjs'));
  });

  it.skipIf(isAlreadyLanded)('patch applies cleanly on unpatched main via git apply --check', () => {
    const res = spawnSync('git', ['apply', '--check', PATCH_PATH], { cwd: ROOT, encoding: 'utf8' });
    expect(res.status, res.stderr).toBe(0);
  });

  it.skipIf(!isAlreadyLanded)('patch reverses cleanly once landed via git apply --reverse --check', () => {
    const res = spawnSync('git', ['apply', '--reverse', '--check', PATCH_PATH], { cwd: ROOT, encoding: 'utf8' });
    expect(res.status, res.stderr).toBe(0);
  });

  // Before landing, live relay/wrangler.toml still has cwd = ".." (expected-fail / skipped so main stays green).
  // After landing, this actively asserts the live file resolves inside the repo.
  it.skipIf(liveBuild.cwd === '..')('live relay/wrangler.toml [build] script resolves inside the repo', () => {
    const { resolved, insideRepo } = resolveBuildScript(ROOT, liveBuild);
    expect(insideRepo).toBe(true);
    expect(existsSync(resolved)).toBe(true);
    expect(resolved).toBe(join(ROOT, 'relay/build-assets.mjs'));
  });
});
