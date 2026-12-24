import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { parseDocument } from 'yaml';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const PATCH_PATH = join(REPO_ROOT, 'patches/revert-exception-grant/agent-tools.patch');
const D4_PATCH_PATH = join(REPO_ROOT, 'patches/revert-exception-grant/d4-protected-paths-and-locked.patch');
const README_PATH = join(REPO_ROOT, 'patches/revert-exception-grant/README.md');
const PR145_TEST_PATH = join(REPO_ROOT, 'test/revert-exception-grant.test.js');
const PR145_TEST_SHA256 = '1b9da8de59a48c5975b23b556c044e1b7c02d89d8e9b5afeddfae5ebcc607570';

const D4_ENTRIES = [
  'bin/merge-pr.mjs',
  'bin/merge-pr.sh',
  'image/**',
  'relay/**',
  'grant-page-src/**',
  'grant-page/**',
];

const cleanups = [];
afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

function getPatchedDir() {
  const liveGv = readFileSync(join(REPO_ROOT, 'bin/grant-valid.mjs'), 'utf8');
  const livePp = readFileSync(join(REPO_ROOT, '.sdlc/protected-paths'), 'utf8');
  const liveCf = readFileSync(join(REPO_ROOT, 'src/lib/contract-format.js'), 'utf8');

  const revertLanded = !liveGv.includes('EXCEPTION_GRANT_PREFIX') && !liveGv.includes('verifyExceptionGrant');
  const d4Landed =
    D4_ENTRIES.every((e) => livePp.split(/\r?\n/).map((l) => l.trim()).includes(e)) &&
    D4_ENTRIES.every((e) => liveCf.includes(`"${e}"`) || liveCf.includes(`'${e}'`));

  const dir = mkdtempSync(join(tmpdir(), 'r145-'));
  cleanups.push(dir);
  for (const d of ['bin', 'src', 'rules', '.github', '.sdlc', 'patches/ts-gate-s2']) {
    if (existsSync(join(REPO_ROOT, d))) {
      cpSync(join(REPO_ROOT, d), join(dir, d), { recursive: true });
    }
  }
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ type: 'module' }));
  execFileSync('git', ['init', '-q'], { cwd: dir });

  if (!revertLanded) {
    expect(existsSync(PATCH_PATH), `Missing required admin patch: ${PATCH_PATH}`).toBe(true);
    execFileSync('git', ['apply', '--check', PATCH_PATH], { cwd: dir });
    execFileSync('git', ['apply', PATCH_PATH], { cwd: dir });
  }
  if (!d4Landed) {
    expect(existsSync(D4_PATCH_PATH), `Missing required D4 admin patch: ${D4_PATCH_PATH}`).toBe(true);
    execFileSync('git', ['apply', '--check', D4_PATCH_PATH], { cwd: dir });
    execFileSync('git', ['apply', D4_PATCH_PATH], { cwd: dir });
  }
  return dir;
}

describe('REQ-R145-1: refreshed admin patches apply cleanly to main and preserve ts-gate-s2/REQ-J404-8 compatibility', () => {
  it('REQ-R145-1 applies agent-tools.patch and d4-protected-paths-and-locked.patch cleanly, removes exception-grant code, locks D4 paths, and keeps 01-protected-paths.patch applicable', async () => {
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

    // D4 protected-paths expansion: all 6 D4 entries + src/lib/plan-record.js present
    const ppLines = readFileSync(join(dir, '.sdlc/protected-paths'), 'utf8')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    expect(ppLines).toContain('src/lib/plan-record.js');
    for (const entry of D4_ENTRIES) {
      expect(ppLines, `.sdlc/protected-paths must contain ${entry}`).toContain(entry);
    }

    // Must preserve trailing context so patches/ts-gate-s2/01-protected-paths.patch still applies cleanly
    const tsGatePatch = join(dir, 'patches/ts-gate-s2/01-protected-paths.patch');
    if (existsSync(tsGatePatch)) {
      execFileSync('git', ['apply', '--check', tsGatePatch], { cwd: dir });
    }

    // D4 LOCKED expansion in src/lib/contract-format.js
    const cfMod = await import(pathToFileURL(join(dir, 'src/lib/contract-format.js')).href);
    for (const entry of D4_ENTRIES) {
      expect(cfMod.LOCKED, `LOCKED must contain ${entry}`).toContain(entry);
      const sample = entry.endsWith('/**') ? `${entry.slice(0, -3)}/file.js` : entry;
      expect(() => cfMod.validateContractGlob(sample, cfMod.LOCKED)).toThrow(/locked/i);
    }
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
  it('REQ-R145-3 cleans JAM-394 grant-native tests of sdlc-grant-exception-v1 and touchedExceptionPaths while keeping core guards', () => {
    const logicSrc = readFileSync(join(REPO_ROOT, 'test/grant-native-logic.test.js'), 'utf8');
    expect(logicSrc).not.toContain('EXCEPTION_GRANT_PREFIX');
    expect(logicSrc).not.toContain('sdlc-grant-exception-v1');
    expect(logicSrc).toContain('MAX_PR_FILES');
    expect(logicSrc).toContain('REQ-GNATIVE-6');
    expect(logicSrc).not.toMatch(/\b(?:describe|it|test)\s*\.\s*(?:skip|skipIf|only|todo)\s*\(/);

    const wfTestSrc = readFileSync(join(REPO_ROOT, 'test/grant-native-workflow.test.js'), 'utf8');
    expect(wfTestSrc).not.toContain('sdlc-grant-exception-v1');
    expect(wfTestSrc).not.toContain('touchedExceptionPaths');
    expect(wfTestSrc).not.toContain('evaluateExceptionGrant');
    expect(wfTestSrc).toContain('evaluatePasskeyGrant');
    expect(wfTestSrc).toContain('checkContractGateEnrolled');
    expect(wfTestSrc).toContain('sdlc-grant-v2 ');
    expect(wfTestSrc).toContain('run_attempt == 1');
    expect(wfTestSrc).not.toMatch(/\b(?:describe|it|test)\s*\.\s*(?:skip|skipIf|only|todo)\s*\(/);
  });
});

describe('REQ-R145-4: Patricia landing order with D4 protected-paths expansion', () => {
  it('REQ-R145-4 README documents single combined admin commit applying both patches with Decision D4 protected-paths expansion', () => {
    expect(existsSync(README_PATH), `Missing ${README_PATH}`).toBe(true);
    const readme = readFileSync(README_PATH, 'utf8');
    expect(readme).toMatch(/one combined admin commit/i);
    expect(readme).toContain('agent-tools.patch');
    expect(readme).toContain('d4-protected-paths-and-locked.patch');
    for (const entry of D4_ENTRIES) {
      expect(readme, `README must list D4 protected path ${entry}`).toContain(entry);
    }
  });
});
