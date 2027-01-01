// Planner test for JAM-437 (REQ-BPC-8): vitest.config.mjs exclusion of node:test planner tests
// Runs offline via: node --test test/blog-proof-vitest-config.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const CONFIG_PATH = path.join(ROOT, 'vitest.config.mjs');

function globToRegExp(glob) {
  const normalized = String(glob).replace(/^\.\//, '');
  let re = '^';
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        if (normalized[i + 2] === '/') {
          re += '(?:.*/)?';
          i += 2;
        } else {
          re += '.*';
          i += 1;
        }
      } else {
        re += '[^/]*';
      }
    } else if (ch === '?') {
      re += '[^/]';
    } else if ('\\^$.|+()[]{}'.includes(ch)) {
      re += `\\${ch}`;
    } else {
      re += ch;
    }
  }
  re += '$';
  return new RegExp(re);
}

function globMatches(pattern, candidate) {
  return globToRegExp(pattern).test(candidate);
}

test('REQ-BPC-8: vitest.config.mjs preserves vitest defaults and excludes blog-proof node:test planner tests', async () => {
  assert.ok(fs.existsSync(CONFIG_PATH), 'vitest.config.mjs must exist at repository root');

  const { configDefaults } = await import('vitest/config');
  const mod = await import(pathToFileURL(CONFIG_PATH).href);
  const raw = mod.default;
  const cfg = typeof raw === 'function' ? await raw({ mode: 'test', command: 'serve' }) : raw;

  assert.ok(cfg && typeof cfg === 'object', 'vitest.config.mjs must default-export a config object');
  assert.ok(cfg.test && typeof cfg.test === 'object', 'vitest.config.mjs must define test config');
  assert.ok(Array.isArray(cfg.test.exclude), 'vitest.config.mjs must define test.exclude as an array');

  const exclude = cfg.test.exclude;
  for (const def of configDefaults.exclude) {
    assert.ok(
      exclude.includes(def),
      `vitest.config.mjs test.exclude must retain configDefaults.exclude entry: ${def}`,
    );
  }

  const mustExclude = [
    'test/blog-proof-container.test.mjs',
    'test/blog-proof-vitest-config.test.mjs',
  ];
  for (const target of mustExclude) {
    assert.ok(
      exclude.some((pat) => globMatches(pat, target)),
      `vitest.config.mjs test.exclude must exclude ${target}`,
    );
  }

  const mustNotExclude = [
    'test/sample.test.mjs',
    'src/sample.test.js',
  ];
  for (const target of mustNotExclude) {
    assert.ok(
      !exclude.some((pat) => globMatches(pat, target)),
      `vitest.config.mjs test.exclude must not over-exclude ${target}`,
    );
  }
});
