import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { evaluateGrant, evaluatePasskeyGrant } from '../bin/grant-valid.mjs';
import { encodeGrant } from '../src/lib/grant.js';
import { formatGrantComment } from '../src/lib/grant-comment.js';
import { makeAuthenticator } from './fixtures/soft-authenticator.js';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const readTest = (rel) => readFileSync(join(REPO_ROOT, rel), 'utf8');

describe('REQ-UNS-1: restore origin/main base-tree patch checks (b43d70d)', () => {
  it('REQ-UNS-1 restores origin/main base-tree patch checks in all four b43d70d test files', () => {
    const r4 = readTest('test/round4-review-fixes.test.js');
    expect(r4).not.toMatch(/\{\s*label:\s*["']base["'],\s*sha:\s*(?:\/\*\*[^*]*\*\/\s*)?\(?headSha\)?\s*\}/);
    expect(r4).toMatch(/label:\s*["']base["'][\s\S]{0,60}baseSha/);
    expect(r4).toMatch(/label:\s*["']HEAD["'][\s\S]{0,60}headSha/);

    for (const file of [
      'test/contract-gate-enrolment.test.js',
      'test/round3-review-fixes.test.js',
      'test/simplified-contract-binding.test.js',
    ]) {
      const src = readTest(file);
      expect(src, `${file} must not prefer HEAD over origin/main`).not.toContain(
        'resolveRef("HEAD") ?? resolveRef("origin/main")',
      );
      expect(src, `${file} must resolve origin/main first`).toContain(
        'resolveRef("origin/main") ?? resolveRef("main") ?? resolveRef("HEAD")',
      );
    }
  });
});

describe('REQ-UNS-2: restore live concurrency-group checks (740b047)', () => {
  it('REQ-UNS-2 restores live grant-valid.yml concurrency checks in test/recheck-concurrency.test.js', () => {
    const src = readTest('test/recheck-concurrency.test.js');
    expect(src).not.toContain("liveDoc.permissions?.checks !== 'write'");
    expect(src).toMatch(/const landed\s*=\s*\/issue\\\.number\/\.test\(/);
    expect(src).toContain('agent-tools-live');
  });
});

describe('REQ-UNS-3: remove skipIf guards in cp2b, s3, s3d, mergefix suites (740b047)', () => {
  it('REQ-UNS-3 removes skipIf guards from cp2b, s3, s3d, and mergefix suites and verifies live bin/grant-valid.mjs invariants', () => {
    const suites = [
      'test/cp2b-grant-valid.test.js',
      'test/s3-grant-valid.test.js',
      'test/s3d-grant-valid-extract.test.js',
      'test/mergefix-grant-valid.test.js',
    ];
    const forbiddenSkipRe = /\b(?:describe|it|test)\s*\.\s*(?:skip|skipIf|only|todo)\s*\(/;
    for (const file of suites) {
      const src = readTest(file);
      expect(src, `${file} must not contain skip/skipIf/only/todo`).not.toMatch(forbiddenSkipRe);
      expect(src, `${file} must not early-return beforeAll on Waiting for grant`).not.toMatch(
        /includes\(['"]Waiting for grant['"]\)\)\s*return;/,
      );
    }

    // Live behavioral verification of exact-match (no-trim) evaluateGrant and s3d hidden-line extraction
    const sha = 'a'.repeat(40);
    const pr = {
      number: 1,
      state: 'open',
      base: { ref: 'main' },
      head: { sha },
      user: { login: 'agent-sdlc-tools[bot]', type: 'Bot' },
    };
    const review = {
      id: 1,
      user: { login: 'JamesMillerBlog', type: 'User' },
      state: 'COMMENTED',
      body: `sdlc-grant:${sha}`,
      commit_id: sha,
      submitted_at: '2026-12-20T00:00:00Z',
    };
    for (const badBody of [`sdlc-grant:${sha}\n`, ` sdlc-grant:${sha}`, `sdlc-grant:${sha} `]) {
      expect(evaluateGrant(pr, [{ ...review, body: badBody }]).valid).toBe(false);
    }
    expect(evaluateGrant(pr, [review]).valid).toBe(true);

    const auth = makeAuthenticator();
    const now = Date.parse('2026-12-24T12:00:00Z');
    const exp = new Date(now + 3600_000).toISOString();
    const repo = 'JamesMillerBlog/agent-tools';
    const entries = [{ repo, pr: 1, sha }];
    const line = encodeGrant(auth.assert({ entries, exp }));
    const hidden = formatGrantComment(line, entries, exp);
    expect(evaluatePasskeyGrant(pr, [{ id: 10, body: hidden, user: { login: 'someone' } }], auth.credential, repo, now).valid).toBe(true);
    expect(evaluatePasskeyGrant(pr, [{ id: 11, body: `see ${line} here`, user: { login: 'someone' } }], auth.credential, repo, now).valid).toBe(false);
  });
});

describe('REQ-UNS-4: fix pre-workflowLanded early return in test/ts-gate-s2.test.js (ff5ad76)', () => {
  it('REQ-UNS-4 removes pre-workflowLanded early return in test/ts-gate-s2.test.js', () => {
    const src = readTest('test/ts-gate-s2.test.js');
    const fnStart = src.indexOf("it('sdlc check workflow patch applies cleanly before landing or matches live tree after'");
    expect(fnStart).toBeGreaterThan(-1);
    const landedIdx = src.indexOf('if (workflowLanded(livePath))', fnStart);
    expect(landedIdx).toBeGreaterThan(fnStart);
    const beforeLanded = src.slice(fnStart, landedIdx);
    expect(beforeLanded, 'no early return may appear before workflowLanded(livePath)').not.toContain('return;');
    expect(beforeLanded).not.toContain("includes('grant-valid:')");
  });
});
