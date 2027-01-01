import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { parseDocument } from 'yaml';
import { makeAuthenticator } from './fixtures/soft-authenticator.js';
import { encodeGrant } from '../src/lib/grant.js';
import { matchProtected } from '../src/lib/protected.js';
import { LOCKED, validateContractGlob } from '../src/lib/contract-format.js';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const PATCH_PATH = join(REPO_ROOT, 'patches/revert-exception-grant/agent-tools.patch');
const REPO = 'JamesMillerBlog/agent-tools';
const SHA = 'a'.repeat(40);
const NOW = Date.parse('2026-12-23T12:00:00.000Z');
const EXP = '2026-12-23T18:00:00.000Z';

const cleanups = [];
let patchedDirCache = null;

afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

function getPatchedDir() {
  if (patchedDirCache) return patchedDirCache;
  const live = readFileSync(join(REPO_ROOT, 'bin/grant-valid.mjs'), 'utf8');
  if (!live.includes('EXCEPTION_GRANT_PREFIX') && !live.includes('verifyExceptionGrant')) {
    patchedDirCache = REPO_ROOT;
    return patchedDirCache;
  }
  if (!existsSync(PATCH_PATH)) {
    throw new Error(`Missing required admin patch: ${PATCH_PATH}`);
  }
  const dir = mkdtempSync(join(tmpdir(), 'noexc-'));
  cleanups.push(dir);
  for (const d of ['bin', 'src', 'rules', '.github', '.sdlc']) {
    if (existsSync(join(REPO_ROOT, d))) {
      cpSync(join(REPO_ROOT, d), join(dir, d), { recursive: true });
    }
  }
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ type: 'module' }));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['apply', PATCH_PATH], { cwd: dir });
  patchedDirCache = dir;
  return patchedDirCache;
}

function makeApi({ files = [], comments = [] } = {}) {
  const writes = [];
  const pr = {
    number: 7,
    state: 'open',
    changed_files: files.length,
    base: { ref: 'main', repo: { full_name: REPO } },
    head: { sha: SHA, ref: 'feature/cleanup', repo: { full_name: REPO } },
    user: { login: 'JamesMillerBlog', type: 'User' },
  };
  const api = async (p, method = 'GET', body) => {
    if (method === 'POST' || method === 'PATCH') {
      writes.push({ method, body });
      return { id: 600, ...body };
    }
    if (p.includes('/check-runs?')) return { check_runs: [] };
    if (p.includes('/pulls/7/files')) return files;
    if (p.includes('/issues/7/comments')) return comments;
    if (p.includes('/pulls?state=open')) return [pr];
    if (p.endsWith('/pulls/7')) return pr;
    if (p === `/repos/${REPO}`) return { default_branch: 'main' };
    if (p.includes('/contents/.sdlc/protected-paths')) {
      return {
        encoding: 'base64',
        content: Buffer.from('.github/workflows/**\n.sdlc/**\nbin/grant-valid.mjs\n', 'utf8').toString('base64'),
      };
    }
    return [];
  };
  return { api, writes };
}

describe('REQ-NOEXC-1: remove sdlc-grant-exception-v1 symbols from bin/grant-valid.mjs via admin patch', () => {
  it('REQ-NOEXC-1 applies patches/revert-exception-grant/agent-tools.patch and removes all exception-grant exports and code', async () => {
    const dir = getPatchedDir();
    const src = readFileSync(join(dir, 'bin/grant-valid.mjs'), 'utf8');
    for (const sym of [
      'EXCEPTION_GRANT_PREFIX',
      'GATE_GRANT_EXCEPTION_PATHS',
      'touchedExceptionPaths',
      'extractExceptionGrantLines',
      'verifyExceptionGrant',
      'evaluateExceptionGrant',
      'sdlc-grant-exception-v1',
      'exception_grant_missing',
    ]) {
      expect(src, `bin/grant-valid.mjs must not contain ${sym}`).not.toContain(sym);
    }
    const mod = await import(pathToFileURL(join(dir, 'bin/grant-valid.mjs')).href);
    expect(mod.EXCEPTION_GRANT_PREFIX).toBeUndefined();
    expect(mod.GATE_GRANT_EXCEPTION_PATHS).toBeUndefined();
    expect(mod.touchedExceptionPaths).toBeUndefined();
    expect(mod.verifyExceptionGrant).toBeUndefined();
    expect(mod.evaluateExceptionGrant).toBeUndefined();
  });
});

describe('REQ-NOEXC-2: normal sdlc-grant-v2 works without exception grant, and exception comments are ignored', () => {
  it('REQ-NOEXC-2 passes normal sdlc-grant-v2 for formerly exception-listed unlocked files and ignores sdlc-grant-exception-v1', async () => {
    const dir = getPatchedDir();
    const mod = await import(pathToFileURL(join(dir, 'bin/grant-valid.mjs')).href);
    const auth = makeAuthenticator();
    const v2 = encodeGrant(auth.assert({ entries: [{ repo: REPO, pr: 7, sha: SHA }], exp: EXP }));

    const f1 = makeApi({
      files: [{ filename: 'src/lib/pr-threads.js', status: 'modified' }],
      comments: [{ id: 1, body: `<!-- ${v2} -->` }],
    });
    const r1 = await mod.checkPullRequest(f1.api, REPO, 7, {
      mode: 'passkey',
      now: () => NOW,
      credentialLoader: async () => ({ credential: auth.credential }),
    });
    expect(r1.valid).toBe(true);

    const f2 = makeApi({
      files: [{ filename: 'src/lib/pr-threads.js', status: 'modified' }],
      comments: [{ id: 2, body: 'sdlc-grant-exception-v1 e30' }],
    });
    const r2 = await mod.checkPullRequest(f2.api, REPO, 7, {
      mode: 'passkey',
      now: () => NOW,
      credentialLoader: async () => ({ credential: auth.credential }),
    });
    expect(r2.valid).toBe(false);
    expect(r2.state).toBe('pending');
  });
});

describe('REQ-NOEXC-3: remove exception-grant check from bin/merge-pr.mjs while keeping normal grant and contract-gate checks', () => {
  it('REQ-NOEXC-3 removes verifiedExceptionGrantExists and exception imports from bin/merge-pr.mjs', async () => {
    const dir = getPatchedDir();
    const src = readFileSync(join(dir, 'bin/merge-pr.mjs'), 'utf8');
    expect(src).not.toContain('verifiedExceptionGrantExists');
    expect(src).not.toContain('touchedExceptionPaths');
    expect(src).not.toContain('verifyExceptionGrant');
    expect(src).not.toContain('sdlc-grant-exception-v1');

    const mod = await import(pathToFileURL(join(dir, 'bin/merge-pr.mjs')).href);
    expect(mod.verifiedExceptionGrantExists).toBeUndefined();
    expect(typeof mod.verifiedGrantExists).toBe('function');
    expect(typeof mod.checkContractGateEnrolledForMerge).toBe('function');
  });
});

describe('REQ-NOEXC-4: clean workflow triggers and waiting tests', () => {
  it('REQ-NOEXC-4 removes sdlc-grant-exception-v1 from grant-valid.yml, deletes grant-waiting-exception.test.js, and updates waiting test sentinels', () => {
    const dir = getPatchedDir();
    const wfRaw = readFileSync(join(dir, '.github/workflows/grant-valid.yml'), 'utf8');
    expect(wfRaw).not.toContain('sdlc-grant-exception-v1');
    expect(wfRaw).toContain('sdlc-grant-v2 ');
    const wf = parseDocument(wfRaw).toJS();
    expect(wf.jobs.recheck.if).toContain('sdlc-grant-v2 ');

    expect(existsSync(join(REPO_ROOT, 'test/grant-waiting-exception.test.js'))).toBe(false);
    for (const f of [
      'test/grant-waiting-dup.test.js',
      'test/grant-waiting-states.test.js',
      'test/grant-waiting-merge.test.js',
      'test/grant-waiting-expiry.test.js',
      'test/grant-waiting-forgery.test.js',
      'test/grant-waiting-contract-gate.test.js',
    ]) {
      const content = readFileSync(join(REPO_ROOT, f), 'utf8');
      expect(content, `${f} must not depend on verifyExceptionGrant`).not.toContain('verifyExceptionGrant');
      expect(content, `${f} must not require sdlc-grant-exception-v1`).not.toContain('sdlc-grant-exception-v1');
    }
  });
});

describe('REQ-NOEXC-5: locked-path protection remains intact after reverting exception grants', () => {
  it('REQ-NOEXC-5 keeps .sdlc/protected-paths, protected.js, and contract-format LOCKED rejecting locked paths', () => {
    const protectedText = readFileSync(join(REPO_ROOT, '.sdlc/protected-paths'), 'utf8');
    const globs = protectedText.split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'));
    expect(globs).toContain('.github/workflows/**');
    expect(globs).toContain('.sdlc/**');
    expect(globs).toContain('bin/grant-valid.mjs');

    const hits = matchProtected(['.github/workflows/grant-valid.yml', 'bin/grant-valid.mjs', 'src/lib/ok.js'], globs);
    expect(hits.map(h => h.file)).toEqual(['.github/workflows/grant-valid.yml', 'bin/grant-valid.mjs']);

    expect(LOCKED).toContain('.github/workflows/**');
    expect(LOCKED).toContain('bin/grant-valid.mjs');
    expect(() => validateContractGlob('bin/grant-valid.mjs', LOCKED)).toThrow(/locked/i);
    expect(() => validateContractGlob('.github/workflows/grant-valid.yml', LOCKED)).toThrow(/locked/i);
  });
});
