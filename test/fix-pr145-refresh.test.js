import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { parseDocument } from 'yaml';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const PATCH_PATH = join(REPO_ROOT, 'patches/revert-exception-grant/agent-tools.patch');
const README_PATH = join(REPO_ROOT, 'patches/revert-exception-grant/README.md');
const PR145_TEST_PATH = join(REPO_ROOT, 'test/revert-exception-grant.test.js');
const PR145_TEST_SHA256 = '1b9da8de59a48c5975b23b556c044e1b7c02d89d8e9b5afeddfae5ebcc607570';

const cleanups = [];
afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

function getPatchedDir() {
  const live = readFileSync(join(REPO_ROOT, 'bin/grant-valid.mjs'), 'utf8');
  if (!live.includes('EXCEPTION_GRANT_PREFIX') && !live.includes('verifyExceptionGrant')) {
    return REPO_ROOT;
  }
  expect(existsSync(PATCH_PATH), `Missing required admin patch: ${PATCH_PATH}`).toBe(true);
  const dir = mkdtempSync(join(tmpdir(), 'r145-'));
  cleanups.push(dir);
  for (const d of ['bin', 'src', 'rules', '.github', '.sdlc']) {
    if (existsSync(join(REPO_ROOT, d))) {
      cpSync(join(REPO_ROOT, d), join(dir, d), { recursive: true });
    }
  }
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ type: 'module' }));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['apply', '--check', PATCH_PATH], { cwd: dir });
  execFileSync('git', ['apply', PATCH_PATH], { cwd: dir });
  return dir;
}

describe('REQ-R145-1: refreshed admin patch applies cleanly to main (ee804ce)', () => {
  it('REQ-R145-1 refreshed agent-tools.patch applies cleanly to temp copy and removes exception-grant code from grant-valid.yml and self-gate.yml', () => {
    const dir = getPatchedDir();

    const grantValidWf = readFileSync(join(dir, '.github/workflows/grant-valid.yml'), 'utf8');
    expect(grantValidWf).not.toContain('sdlc-grant-exception-v1');
    expect(grantValidWf).toContain('sdlc-grant-job-recheck-');
    expect(grantValidWf).toContain('sdlc-grant-v2 ');
    const parsedGv = parseDocument(grantValidWf, { uniqueKeys: true });
    expect(parsedGv.errors).toEqual([]);
    expect(parsedGv.toJS().permissions?.checks).toBeUndefined();

    const selfGateWf = readFileSync(join(dir, '.github/workflows/self-gate.yml'), 'utf8');
    expect(selfGateWf).not.toContain('touchedExceptionPaths');
    expect(selfGateWf).not.toContain('evaluateExceptionGrant');
    expect(selfGateWf).not.toContain('exceptionVerdict');
    // Preserves core native grant-valid guards
    expect(selfGateWf).toContain('evaluatePasskeyGrant');
    expect(selfGateWf).toContain('MAX_PR_FILES');
    expect(selfGateWf).toContain('checkContractGateEnrolled');
    const parsedSg = parseDocument(selfGateWf, { uniqueKeys: true });
    expect(parsedSg.errors).toEqual([]);

    const gvSrc = readFileSync(join(dir, 'bin/grant-valid.mjs'), 'utf8');
    expect(gvSrc).not.toContain('EXCEPTION_GRANT_PREFIX');
    const mergeSrc = readFileSync(join(dir, 'bin/merge-pr.mjs'), 'utf8');
    expect(mergeSrc).not.toContain('verifiedExceptionGrantExists');
  });
});

describe('REQ-R145-2: PR #145 planner test remains byte-identical', () => {
  it('REQ-R145-2 keeps test/revert-exception-grant.test.js byte-identical to PR 145 Neon planner test', () => {
    expect(existsSync(PR145_TEST_PATH), `Missing ${PR145_TEST_PATH}`).toBe(true);
    const sha = createHash('sha256').update(readFileSync(PR145_TEST_PATH)).digest('hex');
    expect(sha).toBe(PR145_TEST_SHA256);
  });
});

describe('REQ-R145-3: JAM-394 grant-native tests cleaned of sdlc-grant-exception-v1', () => {
  it('REQ-R145-3 cleans JAM-394 grant-native tests of sdlc-grant-exception-v1 while keeping core guards', () => {
    const logicSrc = readFileSync(join(REPO_ROOT, 'test/grant-native-logic.test.js'), 'utf8');
    expect(logicSrc).not.toContain('EXCEPTION_GRANT_PREFIX');
    expect(logicSrc).not.toContain('sdlc-grant-exception-v1');
    expect(logicSrc).toContain('MAX_PR_FILES');
    expect(logicSrc).toContain('REQ-GNATIVE-6');
    expect(logicSrc).not.toMatch(/\b(?:describe|it|test)\s*\.\s*(?:skip|skipIf|only|todo)\s*\(/);

    const wfTestSrc = readFileSync(join(REPO_ROOT, 'test/grant-native-workflow.test.js'), 'utf8');
    expect(wfTestSrc).not.toContain('sdlc-grant-exception-v1');
    expect(wfTestSrc).toContain('sdlc-grant-v2 ');
    expect(wfTestSrc).toContain('run_attempt == 1');
    expect(wfTestSrc).not.toMatch(/\b(?:describe|it|test)\s*\.\s*(?:skip|skipIf|only|todo)\s*\(/);
  });
});

describe('REQ-R145-4: Patricia landing order with D4 protected-paths expansion', () => {
  it('REQ-R145-4 README documents single combined admin commit with Decision D4 protected-paths expansion', () => {
    expect(existsSync(README_PATH), `Missing ${README_PATH}`).toBe(true);
    const readme = readFileSync(README_PATH, 'utf8');
    expect(readme).toMatch(/one combined admin commit/i);
    for (const entry of [
      'bin/merge-pr.mjs',
      'bin/merge-pr.sh',
      'image/**',
      'relay/**',
      'grant-page-src/**',
      'grant-page/**',
    ]) {
      expect(readme, `README must list D4 protected path ${entry}`).toContain(entry);
    }
  });
});
