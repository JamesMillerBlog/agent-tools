// @ts-check
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { validateSdlcConfig } from '../src/lib/sdlc-config.js';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const PATCH_DIR = join(REPO_ROOT, 'patches/opencode-go');
const PATCH_PATH = join(PATCH_DIR, 'computer-provider.patch');
const EXPECTED_GO_URL = 'https://opencode.ai/zen/go/v1';
const LEGACY_ZEN_URL = EXPECTED_GO_URL.replace('/zen/go/', '/zen/');

// Matches the pay-as-you-go OpenCode Zen endpoint (e.g. https://opencode.ai/zen/v1)
// while permitting the OpenCode Go endpoint (https://opencode.ai/zen/go/v1).
const BANNED_ZEN_URL_RE =
  /https?:\/\/opencode\.ai\/zen\/v1(?![A-Za-z0-9_-])|https?:\/\/opencode\.ai\/zen\/(?!go(?:\/|$))/i;

const ACTIVE_SCAN_DIRS = [
  '.github',
  '.sdlc',
  'bin',
  'docs',
  'grant-page-src',
  'image',
  'recipes',
  'relay',
  'rules',
  'scripts',
  'skills',
  'src',
  'templates',
  'test',
];

const PATCHED_FILES = ['bin/lib/computer-provider.mjs', 'test/computer.test.js'];

// Tiny explicit allowlist: ONLY this guard test file itself and explanatory
// text in patches/opencode-go/README.md documenting why Zen pay-as-you-go is banned.
const SCAN_ALLOWLIST = new Set([
  'test/opencode-go-url.test.js',
  'patches/opencode-go/README.md',
]);

const cleanups = [];
let cachedPatchedDir = null;
let cachedProviderModPromise = null;

afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

function isLanded() {
  const live = readFileSync(join(REPO_ROOT, 'bin/lib/computer-provider.mjs'), 'utf8');
  return live.includes('export const OPENCODE_GO_BASE_URL');
}

function ensurePatchedDir() {
  if (isLanded()) return null;
  if (cachedPatchedDir) return cachedPatchedDir;
  if (!existsSync(PATCH_PATH)) {
    throw new Error(`Missing required admin patch: ${PATCH_PATH}`);
  }
  const dir = mkdtempSync(join(tmpdir(), 'opencode-go-url-'));
  cleanups.push(dir);
  for (const rel of PATCHED_FILES) {
    const src = join(REPO_ROOT, rel);
    const dst = join(dir, rel);
    mkdirSync(dirname(dst), { recursive: true });
    cpSync(src, dst);
  }
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ type: 'module' }));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['apply', '--check', PATCH_PATH], { cwd: dir });
  execFileSync('git', ['apply', PATCH_PATH], { cwd: dir });
  cachedPatchedDir = dir;
  return dir;
}

function loadComputerProvider() {
  if (!cachedProviderModPromise) {
    const patchedDir = ensurePatchedDir();
    const target = patchedDir
      ? join(patchedDir, 'bin/lib/computer-provider.mjs')
      : join(REPO_ROOT, 'bin/lib/computer-provider.mjs');
    cachedProviderModPromise = import(pathToFileURL(target).href);
  }
  return cachedProviderModPromise;
}

function readEffectiveFile(relPath) {
  const patchedDir = ensurePatchedDir();
  if (patchedDir && PATCHED_FILES.includes(relPath)) {
    return readFileSync(join(patchedDir, relPath), 'utf8');
  }
  return readFileSync(join(REPO_ROOT, relPath), 'utf8');
}

function makeTempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'opencode-go-cfg-'));
  cleanups.push(dir);
  return dir;
}

/** @param {string} dir @param {string[]} [out] */
function walkFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.git') continue;
    const full = join(dir, name);
    const info = statSync(full);
    if (info.isDirectory()) walkFiles(full, out);
    else out.push(full);
  }
  return out;
}

/** @param {string} text @param {string} relPath */
function scanTextForZenUrl(text, relPath) {
  /** @type {string[]} */
  const hits = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (BANNED_ZEN_URL_RE.test(lines[i])) {
      hits.push(`${relPath}:${i + 1}: ${lines[i].trim()}`);
    }
  }
  return hits;
}

describe('REQ-GOURL-1: computer-provider exports Go base URL constant with no Zen fallback', () => {
  it('REQ-GOURL-1 exports OPENCODE_GO_BASE_URL and uses it in providerConfig with glm-5.3 and no fallback', async () => {
    const mod = await loadComputerProvider();
    expect(mod.OPENCODE_GO_BASE_URL).toBe(EXPECTED_GO_URL);
    expect(Object.keys(mod.providerConfig.providers)).toEqual(['opencode']);
    expect(mod.providerConfig.providers.opencode.baseUrl).toBe(mod.OPENCODE_GO_BASE_URL);
    expect(mod.providerConfig.providers.opencode.api).toBe('openai-completions');
    expect(mod.providerConfig.providers.opencode.apiKey).toBe('!cat /run/sdlc/opencode-api-key');
    expect(mod.providerConfig.providers.opencode.models).toHaveLength(1);
    expect(mod.providerConfig.providers.opencode.models[0].id).toBe('glm-5.3');
    expect(JSON.stringify(mod.providerConfig)).not.toMatch(BANNED_ZEN_URL_RE);
  });

  it('REQ-GOURL-1 admin patch README documents apply order and rollback when patch bundle is present', () => {
    const bundleExpected = !isLanded() || existsSync(PATCH_PATH);
    if (bundleExpected) {
      expect(existsSync(PATCH_PATH)).toBe(true);
      const readmePath = join(PATCH_DIR, 'README.md');
      expect(existsSync(readmePath)).toBe(true);
      const readme = readFileSync(readmePath, 'utf8');
      expect(readme).toContain('computer-provider.patch');
      expect(readme).toContain('git apply --check');
      expect(readme).toMatch(/rollback/i);
    }
  });
});

describe('REQ-GOURL-2: configureProvider writes Go base URL and safely upgrades legacy configs', () => {
  it('REQ-GOURL-2 writes Go baseUrl at mode 0600 and is idempotent', async () => {
    const mod = await loadComputerProvider();
    const dir = makeTempDir();
    const path = join(dir, 'models.json');
    await mod.configureProvider(path);
    const written = JSON.parse(await readFile(path, 'utf8'));
    expect(written).toEqual(mod.providerConfig);
    expect(written.providers.opencode.baseUrl).toBe(EXPECTED_GO_URL);
    expect((await stat(path)).mode & 0o777).toBe(0o600);

    const before = await readFile(path, 'utf8');
    await mod.configureProvider(path);
    expect(await readFile(path, 'utf8')).toBe(before);
  });

  it('REQ-GOURL-2 upgrades both legacy apiKey-only config and prior Zen pay-as-you-go config', async () => {
    const mod = await loadComputerProvider();

    // 1. Legacy apiKey-only config.
    const dir1 = makeTempDir();
    const p1 = join(dir1, 'models.json');
    await writeFile(
      p1,
      JSON.stringify({
        providers: { opencode: { apiKey: '!cat /run/sdlc/opencode-api-key' } },
      }),
    );
    await mod.configureProvider(p1);
    expect(JSON.parse(await readFile(p1, 'utf8')).providers.opencode.baseUrl).toBe(
      EXPECTED_GO_URL,
    );

    // 2. Prior Zen pay-as-you-go config from an existing sdlc-computer container.
    const dir2 = makeTempDir();
    const p2 = join(dir2, 'models.json');
    const priorZen = {
      providers: {
        opencode: {
          ...mod.providerConfig.providers.opencode,
          baseUrl: LEGACY_ZEN_URL,
        },
      },
    };
    await writeFile(p2, JSON.stringify(priorZen));
    await mod.configureProvider(p2);
    const upgraded = JSON.parse(await readFile(p2, 'utf8'));
    expect(upgraded).toEqual(mod.providerConfig);
    expect(upgraded.providers.opencode.baseUrl).toBe(EXPECTED_GO_URL);
  });

  it('REQ-GOURL-2 still refuses unrelated existing provider configuration', async () => {
    const mod = await loadComputerProvider();
    const dir = makeTempDir();
    const path = join(dir, 'models.json');
    await writeFile(
      path,
      JSON.stringify({
        providers: { local: { baseUrl: 'http://localhost:1234' } },
      }),
    );
    await expect(mod.configureProvider(path)).rejects.toThrow(/unrelated/i);
  });
});

describe('REQ-GOURL-3: docs/computer.md and test/computer.test.js updated to Go base URL', () => {
  it('REQ-GOURL-3 docs/computer.md models.json example uses the Go base URL and glm-5.3', () => {
    const doc = readFileSync(join(REPO_ROOT, 'docs/computer.md'), 'utf8');
    expect(doc).toContain(`"baseUrl":"${EXPECTED_GO_URL}"`);
    expect(doc).toContain('"id":"glm-5.3"');
    expect(scanTextForZenUrl(doc, 'docs/computer.md')).toEqual([]);
  });

  it('REQ-GOURL-3 patched test/computer.test.js asserts the Go base URL and has no Zen URL', () => {
    const testSource = readEffectiveFile('test/computer.test.js');
    expect(testSource).toContain('OPENCODE_GO_BASE_URL');
    expect(testSource).toContain(EXPECTED_GO_URL);
    expect(scanTextForZenUrl(testSource, 'test/computer.test.js')).toEqual([]);
  });
});

describe('REQ-GOURL-4: repo-wide guard bans pay-as-you-go Zen URL with file:line reporting', () => {
  it('REQ-GOURL-4 scanner flags Zen pay-as-you-go URLs with file:line and allows Go URLs', () => {
    const sample = [
      'line 1 ok',
      `baseUrl: "${EXPECTED_GO_URL}"`,
      `usage: "https://opencode.ai/inference/go/v1/usage"`,
      `bad: "${LEGACY_ZEN_URL}"`,
      `bad2: "${LEGACY_ZEN_URL}/chat/completions"`,
    ].join('\n');
    const hits = scanTextForZenUrl(sample, 'example/file.js');
    expect(hits).toHaveLength(2);
    expect(hits[0]).toMatch(/^example\/file\.js:4:/);
    expect(hits[1]).toMatch(/^example\/file\.js:5:/);
  });

  it('REQ-GOURL-4 finds zero pay-as-you-go Zen URLs in tracked code, config, and docs', () => {
    ensurePatchedDir();
    /** @type {string[]} */
    const hits = [];

    // Scan top-level files (excluding package-lock.json).
    for (const name of readdirSync(REPO_ROOT)) {
      if (name === 'package-lock.json' || name === '.git' || name === 'node_modules') continue;
      const full = join(REPO_ROOT, name);
      if (statSync(full).isDirectory()) continue;
      if (SCAN_ALLOWLIST.has(name)) continue;
      const text = readFileSync(full, 'utf8');
      hits.push(...scanTextForZenUrl(text, name));
    }

    // Scan active tracked directories (using patched copies for files modified by the admin patch).
    for (const dir of ACTIVE_SCAN_DIRS) {
      for (const file of walkFiles(join(REPO_ROOT, dir))) {
        const rel = relative(REPO_ROOT, file).replace(/\\/g, '/');
        if (SCAN_ALLOWLIST.has(rel)) continue;
        const text = readEffectiveFile(rel);
        hits.push(...scanTextForZenUrl(text, rel));
      }
    }

    // Also ensure the admin patch itself never adds a line containing the banned Zen URL.
    if (existsSync(PATCH_PATH)) {
      const patchLines = readFileSync(PATCH_PATH, 'utf8').split(/\r?\n/);
      for (let i = 0; i < patchLines.length; i++) {
        const line = patchLines[i];
        if (line.startsWith('+') && !line.startsWith('+++') && BANNED_ZEN_URL_RE.test(line)) {
          hits.push(`patches/opencode-go/computer-provider.patch:${i + 1}: ${line.trim()}`);
        }
      }
    }

    expect(hits, `Banned pay-as-you-go Zen URL found:\n${hits.join('\n')}`).toEqual([]);
  });
});

describe('REQ-GOURL-5: egress allowlist and sdlc-config compatibility', () => {
  it('REQ-GOURL-5 image/egress-allow permits the Go endpoint host without path pins', async () => {
    const mod = await loadComputerProvider();
    const goHost = new URL(mod.OPENCODE_GO_BASE_URL).hostname;
    expect(goHost).toBe('opencode.ai');

    const allowlist = readFileSync(join(REPO_ROOT, 'image/egress-allow'), 'utf8')
      .split(/\r?\n/)
      .map((line) => line.replace(/#.*/, '').trim())
      .filter(Boolean);
    expect(allowlist).toContain(goHost);
    // Egress allowlist is host-level only (no URL schemes or path pins).
    for (const entry of allowlist) {
      expect(entry).not.toContain('/');
      expect(entry).not.toContain(':');
    }
  });

  it('REQ-GOURL-5 sdlc-config accepts opencode/glm-5.3 for container Pi and still refuses opencode-go', async () => {
    const mod = await loadComputerProvider();
    const modelId = `opencode/${mod.providerConfig.providers.opencode.models[0].id}`;
    expect(modelId).toBe('opencode/glm-5.3');

    const { config: accepted } = validateSdlcConfig({
      version: 1,
      container: {
        workers: { agent: 'pi', model: modelId, effort: 'medium' },
      },
    });
    expect(accepted.container.workers.model).toBe('opencode/glm-5.3');

    expect(() =>
      validateSdlcConfig({
        version: 1,
        container: {
          workers: { agent: 'pi', model: 'opencode-go/glm-5.3', effort: 'medium' },
        },
      }),
    ).toThrow(/opencode-go/i);
  });
});
