import { execFileSync } from 'node:child_process';
import { createHash, sign } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { parseDocument } from 'yaml';
import { makeAuthenticator, b64u, sha256 } from './fixtures/soft-authenticator.js';
import { encodeGrant } from '../src/lib/grant.js';
import { canonicalContract } from '../src/lib/contract-format.js';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const PATCH_PATH = join(REPO_ROOT, 'patches/grant-waiting/agent-tools.patch');
const WF_PATCH_PATH = join(REPO_ROOT, 'patches/grant-waiting/agent-tools-workflows.patch');
const REPO = 'JamesMillerBlog/agent-tools';
const SHA = 'a'.repeat(40);
const NOW = Date.parse('2026-12-22T12:00:00.000Z');
const APPROVED_AT = '2026-12-22T11:30:00.000Z';
const EXP = '2026-12-22T18:00:00.000Z';

const cleanups = [];
afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

function getPatchedDir() {
  const live = readFileSync(join(REPO_ROOT, 'bin/grant-valid.mjs'), 'utf8');
  const alreadyLanded = live.includes('Waiting for grant') && live.includes('verifyExceptionGrant');
  if (alreadyLanded) return REPO_ROOT;
  const dir = mkdtempSync(join(tmpdir(), 'gw-exception-'));
  cleanups.push(dir);
  for (const d of ['bin', 'src', 'rules', '.github']) {
    if (existsSync(join(REPO_ROOT, d))) cpSync(join(REPO_ROOT, d), join(dir, d), { recursive: true });
  }
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ type: 'module' }));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  if (process.env.GW_UNPATCHED !== '1') {
    execFileSync('git', ['apply', PATCH_PATH], { cwd: dir });
    execFileSync('git', ['apply', WF_PATCH_PATH], { cwd: dir });
  }
  return dir;
}

function makeExceptionGrant(auth, { exceptionPaths, sha = SHA, approvedAt = APPROVED_AT, exp = EXP } = {}) {
  const payload = { v: 1, kind: 'exception', repo: REPO, pr: 7, sha, exceptionPaths, approvedAt, exp };
  const challenge = sha256(Buffer.from(`sdlc-grant-exception-v1\n${canonicalContract(payload)}`, 'utf8')).toString('base64url');
  const authData = Buffer.concat([sha256(auth.credential.rpId), Buffer.from([0x05]), Buffer.alloc(4)]);
  const cd = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge, origin: auth.credential.origin }), 'utf8');
  const sig = sign('sha256', Buffer.concat([authData, sha256(cd)]), auth.privateKey);
  const full = {
    ...payload,
    credId: auth.credential.credentialId,
    authenticatorData: b64u(authData),
    clientDataJSON: b64u(cd),
    signature: b64u(sig),
  };
  return `sdlc-grant-exception-v1 ${b64u(Buffer.from(JSON.stringify(full), 'utf8'))}`;
}

function makeV2Comment(auth, id = 1) {
  const line = encodeGrant(auth.assert({ entries: [{ repo: REPO, pr: 7, sha: SHA }], exp: EXP }));
  return { id, body: `<!-- ${line} -->` };
}

function makeApi({ files = [], comments = [] } = {}) {
  const writes = [];
  const pr = {
    number: 7,
    state: 'open',
    base: { ref: 'main', repo: { full_name: REPO } },
    head: { sha: SHA, ref: 'feature/test', repo: { full_name: REPO } },
    user: { login: 'octocat', type: 'User' },
  };
  const api = async (p, method = 'GET', body) => {
    if (method === 'POST' || method === 'PATCH') { writes.push({ method, body }); return { id: 400, ...body }; }
    if (p.includes('/check-runs?')) return { check_runs: [] };
    if (p.includes('/pulls/7/files')) return files;
    if (p.includes('/issues/7/comments')) return comments;
    if (p.includes('/pulls?state=open')) return [pr];
    if (p.endsWith('/pulls/7')) return pr;
    return [];
  };
  return { api, writes };
}

describe('REQ-GVX-1: exception-set enforcement via sdlc-grant-exception-v1', () => {
  it('(a) normal sdlc-grant-v2 grant alone fails with exception_grant_missing for exception-set files', async () => {
    const dir = getPatchedDir();
    const mod = await import(pathToFileURL(join(dir, 'bin/grant-valid.mjs')).href);
    const auth = makeAuthenticator();
    const f = makeApi({
      files: [{ filename: 'bin/merge-pr.mjs', status: 'modified' }],
      comments: [makeV2Comment(auth)],
    });
    const res = await mod.checkPullRequest(f.api, REPO, 7, {
      mode: 'passkey',
      now: () => NOW,
      credentialLoader: async () => ({ credential: auth.credential }),
    });
    expect(res.valid).toBe(false);
    expect(res.code).toBe('exception_grant_missing');
  });

  it('(b) exception grant with mismatched or non-UTF-16-sorted exceptionPaths fails with exception_grant_missing', async () => {
    const dir = getPatchedDir();
    const mod = await import(pathToFileURL(join(dir, 'bin/grant-valid.mjs')).href);
    const auth = makeAuthenticator();
    const files = [
      { filename: 'bin/merge-pr.mjs', status: 'modified' },
      { filename: 'B.mjs', status: 'modified' },
    ];
    // Test subset mismatch
    const subset = makeExceptionGrant(auth, { exceptionPaths: ['bin/merge-pr.mjs'] });
    const f1 = makeApi({
      files: [{ filename: 'bin/merge-pr.mjs', status: 'modified' }, { filename: 'relay/worker.js', status: 'modified' }],
      comments: [makeV2Comment(auth, 1), { id: 2, body: `<!-- ${subset} -->` }],
    });
    const r1 = await mod.checkPullRequest(f1.api, REPO, 7, {
      mode: 'passkey',
      now: () => NOW,
      credentialLoader: async () => ({ credential: auth.credential }),
    });
    expect(r1.valid).toBe(false);
    expect(r1.code).toBe('exception_grant_missing');

    // Non-UTF-16 order (reversed)
    const wrongOrder = makeExceptionGrant(auth, { exceptionPaths: ['relay/worker.js', 'bin/merge-pr.mjs'] });
    const f2 = makeApi({
      files: [{ filename: 'bin/merge-pr.mjs', status: 'modified' }, { filename: 'relay/worker.js', status: 'modified' }],
      comments: [makeV2Comment(auth, 1), { id: 2, body: `<!-- ${wrongOrder} -->` }],
    });
    const r2 = await mod.checkPullRequest(f2.api, REPO, 7, {
      mode: 'passkey',
      now: () => NOW,
      credentialLoader: async () => ({ credential: auth.credential }),
    });
    expect(r2.valid).toBe(false);
    expect(r2.code).toBe('exception_grant_missing');
  });

  it('(c) valid exception grant passes only alongside v2 grant, never alone', async () => {
    const dir = getPatchedDir();
    const mod = await import(pathToFileURL(join(dir, 'bin/grant-valid.mjs')).href);
    const auth = makeAuthenticator();
    const excLine = makeExceptionGrant(auth, { exceptionPaths: ['bin/merge-pr.mjs', 'relay/worker.js'] });

    // Exception grant alone must NOT satisfy the normal v2 merge grant check.
    const fOnlyExc = makeApi({
      files: [{ filename: 'bin/merge-pr.mjs', status: 'modified' }, { filename: 'relay/worker.js', status: 'modified' }],
      comments: [{ id: 2, body: `<!-- ${excLine} -->` }],
    });
    const rOnly = await mod.checkPullRequest(fOnlyExc.api, REPO, 7, {
      mode: 'passkey',
      now: () => NOW,
      credentialLoader: async () => ({ credential: auth.credential }),
    });
    expect(rOnly.valid).toBe(false);
    expect(rOnly.state).toBe('pending');

    // Both grants present succeeds.
    const fBoth = makeApi({
      files: [{ filename: 'bin/merge-pr.mjs', status: 'modified' }, { filename: 'relay/worker.js', status: 'modified' }],
      comments: [makeV2Comment(auth, 1), { id: 2, body: `<!-- ${excLine} -->` }],
    });
    const rBoth = await mod.checkPullRequest(fBoth.api, REPO, 7, {
      mode: 'passkey',
      now: () => NOW,
      credentialLoader: async () => ({ credential: auth.credential }),
    });
    expect(rBoth.valid).toBe(true);
    expect(rBoth.state).toBe('valid');
  });

  it('(d) grant-valid.yml matches sdlc-grant-exception-v1 in both comment.body and edited changes.body.from', () => {
    const dir = getPatchedDir();
    const doc = parseDocument(readFileSync(join(dir, '.github/workflows/grant-valid.yml'), 'utf8')).toJS();
    const group = doc.concurrency.group;
    const jobIf = doc.jobs.recheck.if;
    for (const expr of [group, jobIf]) {
      expect(expr).toContain('sdlc-grant-v2 ');
      expect(expr).toContain('sdlc-grant-exception-v1 ');
      expect(expr).toContain("github.event.action == 'edited'");
      expect(expr).toContain('github.event.changes.body.from');
    }
  });

  it('merge-pr refuses CLEAN exception-set PR without valid sdlc-grant-exception-v1 grant', async () => {
    const dir = getPatchedDir();
    const mod = await import(pathToFileURL(join(dir, 'bin/merge-pr.mjs')).href);
    const auth = makeAuthenticator();
    const calls = [];
    const stderr = [];
    const prObj = {
      state: 'OPEN',
      isDraft: false,
      body: '## Summary\nValid summary text here.\n\n## Verification\nRan npm test exit 0.\n\n## Risks\nNone: test only change.',
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN',
      headRefOid: SHA,
      headRefName: 'feature/test',
      baseRefName: 'main',
      baseRefOid: 'b'.repeat(40),
      author: { login: 'octocat', __typename: 'User' },
      commits: { nodes: [{ commit: { oid: SHA, statusCheckRollup: { contexts: { nodes: [] } } } }] },
    };
    const gh = async args => {
      calls.push(args);
      const joined = args.join(' ');
      if (args[1] === 'graphql') return { code: 0, stdout: JSON.stringify({ data: { repository: { pullRequest: prObj } } }), stderr: '' };
      if (joined.includes('contents/rules/grant-credential.json')) return { code: 0, stdout: JSON.stringify(auth.credential), stderr: '' };
      if (joined.includes('/issues/7/comments')) return { code: 0, stdout: JSON.stringify([makeV2Comment(auth, 1)]), stderr: '' };
      if (joined.includes('/pulls/7/files')) return { code: 0, stdout: JSON.stringify([{ filename: 'bin/merge-pr.mjs', status: 'modified' }]), stderr: '' };
      if (joined.includes('/check-runs?')) return { code: 0, stdout: JSON.stringify({ check_runs: [{ id: 1, name: 'sdlc / grant-valid', status: 'completed', conclusion: 'success', completed_at: '2026-12-22T11:55:00Z', app: { id: 15368 }, external_id: `grant-valid:7:${SHA}` }] }), stderr: '' };
      return { code: 0, stdout: '[]', stderr: '' };
    };
    const code = await mod.main([REPO, '7'], { gh, now: () => NOW, sleep: async () => {}, out: () => {}, err: s => stderr.push(s) });
    expect(code).toBe(1);
    expect(calls.some(a => a[0] === 'pr' && a[1] === 'merge')).toBe(false);
    expect(stderr.join('\n')).toMatch(/exception/i);
  });

  it('merge-pr paginates past 100 PR files and catches exception-set file on page 2 (Finding #1)', async () => {
    const dir = getPatchedDir();
    const mod = await import(pathToFileURL(join(dir, 'bin/merge-pr.mjs')).href);
    const auth = makeAuthenticator();
    const page1 = Array.from({ length: 100 }, (_, i) => ({ filename: `docs/f${i}.md`, status: 'modified' }));
    const page2 = [{ filename: 'bin/merge-pr.mjs', status: 'modified' }];
    const gh = async args => {
      const joined = args.join(' ');
      if (joined.includes('/pulls/7/files')) {
        return { code: 0, stdout: JSON.stringify(joined.includes('page=2') ? page2 : page1), stderr: '' };
      }
      return { code: 0, stdout: '[]', stderr: '' };
    };
    const res = await mod.verifiedExceptionGrantExists({
      gh, repo: REPO, pr: 7, head: SHA, now: NOW,
      credential: auth.credential, comments: [makeV2Comment(auth, 1)],
      changedFiles: 101,
    });
    expect(res.ok).toBe(false);
    expect(res.why).toMatch(/exception/i);
  });

  it('grant-valid fails closed when PR file count hits 3000-file truncation cap (Finding #2)', async () => {
    const dir = getPatchedDir();
    const mod = await import(pathToFileURL(join(dir, 'bin/grant-valid.mjs')).href);
    const auth = makeAuthenticator();
    const pr = {
      number: 7,
      state: 'open',
      changed_files: 3001,
      base: { ref: 'main', repo: { full_name: REPO } },
      head: { sha: SHA, ref: 'feature/test', repo: { full_name: REPO } },
      user: { login: 'octocat', type: 'User' },
    };
    const api = async (p, method = 'GET', body) => {
      if (method === 'POST' || method === 'PATCH') return { id: 500, ...body };
      if (p.includes('/check-runs?')) return { check_runs: [] };
      if (p.includes('/pulls/7/files')) {
        return Array.from({ length: 100 }, (_, i) => ({ filename: `docs/f${i}.md`, status: 'modified' }));
      }
      if (p.includes('/issues/7/comments')) return [makeV2Comment(auth, 1)];
      if (p.includes('/pulls?state=open')) return [pr];
      if (p.endsWith('/pulls/7')) return pr;
      return [];
    };
    const res = await mod.checkPullRequest(api, REPO, 7, {
      mode: 'passkey',
      now: () => NOW,
      credentialLoader: async () => ({ credential: auth.credential }),
    });
    expect(res.valid).toBe(false);
    expect(res.code).toBe('files_truncated');
  });

  it('enforces UTF-16 order vectors, renames (previous_filename), deletions, and ASCII case-folded collision (Findings #10, #13)', async () => {
    const dir = getPatchedDir();
    const mod = await import(pathToFileURL(join(dir, 'bin/grant-valid.mjs')).href);
    expect(mod.compareUtf16('B.mjs', 'a.mjs')).toBeLessThan(0);
    expect(mod.compareUtf16('a-b.mjs', 'a_b.mjs')).toBeLessThan(0);
    expect(mod.touchedExceptionPaths([{ filename: 'docs/moved.md', previous_filename: 'bin/merge-pr.mjs', status: 'renamed' }]))
      .toEqual(['bin/merge-pr.mjs']);
    expect(mod.touchedExceptionPaths([{ filename: 'relay/worker.js', status: 'removed' }]))
      .toEqual(['relay/worker.js']);
    expect(mod.isExceptionPath('Relay/worker.js')).toBe(true);
  });
});
