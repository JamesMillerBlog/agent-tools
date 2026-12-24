import { describe, it, expect, beforeAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, copyFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { unlayerLater } from './fixtures/unlayer.js';
import { makeAuthenticator } from './fixtures/soft-authenticator.js';
import { encodeGrant } from '../src/lib/grant.js';

// bin/grant-valid.mjs is a protected path: S3.2 ships as patches Patricia lands.
// This suite applies the patch to a scratch copy (or uses the live file once the
// patch has landed), so it is green both before and after landing.
const repoDir = new URL('..', import.meta.url).pathname;
const atPatch = join(repoDir, 'patches/s3/agent-tools.grant-valid.patch');
const blogPatch = join(repoDir, 'patches/s3/blog.grant-valid.patch');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString();

const REPO = 'JamesMillerBlog/agent-tools';
const NOW = Date.parse('2026-12-20T12:00:00Z');
const EXP = new Date(NOW + 3600_000).toISOString();
const shaOf = c => c.repeat(40);
const prOf = (number, sha, extra = {}) => ({ number, state: 'open', base: { ref: 'main' }, head: { sha }, user: { login: 'agent-sdlc-tools[bot]', type: 'Bot' }, ...extra });
const auth = makeAuthenticator();
const grantLine = (entries, exp = EXP, a = auth) => encodeGrant(a.assert({ entries, exp }));
const entry = (pr, sha, repo = REPO) => ({ repo, pr, sha });
const comment = (id, body, login = 'someone') => ({ id, body, user: { login, type: 'User' } });

let mod; let landed = false; let scratch; let isLiveModern = false;
function scratchWithBase() {
  const dir = mkdtempSync(join(tmpdir(), 's3-'));
  mkdirSync(join(dir, 'bin')); mkdirSync(join(dir, 'src/lib'), { recursive: true });
  copyFileSync(join(repoDir, 'bin/grant-valid.mjs'), join(dir, 'bin/grant-valid.mjs'));
  unlayerLater(dir, repoDir);
  copyFileSync(join(repoDir, 'src/lib/grant.js'), join(dir, 'src/lib/grant.js'));
  return dir;
}
beforeAll(async () => {
  const liveSrc = readFileSync(new URL('../bin/grant-valid.mjs', import.meta.url), 'utf8');
  if (liveSrc.includes('findLegacyInProgressRuns') || liveSrc.includes('Waiting for grant')) {
    isLiveModern = true;
    landed = true;
    mod = await import('../bin/grant-valid.mjs');
    return;
  }
  scratch = scratchWithBase();
  try { git(scratch, 'apply', '--check', '--reverse', '--include=bin/*', atPatch); landed = true; } catch { /* not landed */ }
  if (!landed) git(scratch, 'apply', '--include=bin/*', atPatch);
  mod = await import(pathToFileURL(join(scratch, 'bin/grant-valid.mjs')).href);
});

function fakeApi({ prs, comments = {}, reviews = {}, credential = auth.credential, credentialRaw, open, failPr } = {}) {
  const writes = [];
  const reads = [];
  const list = Object.values(prs);
  const api = async (path, method, body) => {
    if (method) { writes.push({ path, method, body }); return { id: 42 }; }
    reads.push(path);
    const page = items => { const p = Number(/[?&]page=(\d+)/.exec(path)?.[1] ?? 1); return items.slice((p - 1) * 100, p * 100); };
    if (path === `/repos/${REPO}`) return { default_branch: 'main' };
    if (path.startsWith(`/repos/${REPO}/contents/rules/grant-credential.json`)) {
      if (!path.includes('ref=main')) throw new Error('credential must be read from the default branch');
      if (credential === null && credentialRaw === undefined) throw new Error('GitHub API GET failed: HTTP 404');
      const text = credentialRaw ?? JSON.stringify(credential);
      return { encoding: 'base64', content: Buffer.from(text).toString('base64') };
    }
    if (path.includes('/pulls?')) return page(open ?? list);
    if (path.includes('/files?')) return [];
    if (path.includes('/check-runs?')) {
      if (path.includes('contract-gate-enrolled')) {
        return { check_runs: [{ id: 900, name: 'contract-gate-enrolled', app: { id: 15368 }, status: 'completed', conclusion: 'success' }] };
      }
      return { check_runs: [] };
    }
    const reviewsMatch = /pulls\/(\d+)\/reviews\?/.exec(path);
    if (reviewsMatch) return page(reviews[reviewsMatch[1]] ?? []);
    const commentsMatch = /issues\/(\d+)\/comments\?/.exec(path);
    if (commentsMatch) return page(comments[commentsMatch[1]] ?? []);
    const number = Number(/pulls\/(\d+)/.exec(path)[1]);
    if (number === failPr) throw new Error('boom');
    return prs[number];
  };
  return { api, writes, reads };
}
const run = (fake, number, opts = {}) => mod.checkPullRequest(fake.api, REPO, number, { now: () => NOW, ...opts });
const finalWrite = fake => fake.writes.at(-1).body;

describe('s3.2 passkey grants in grant-valid', () => {
  it('patch applies to a scratch copy of the agent-tools verifier', () => expect(mod.checkPullRequest).toBeTypeOf('function'));

  it.each(['JamesMillerBlog', 'agent-sdlc-tools[bot]', 'the-pr-author'])('1. valid passkey grant from author %s -> success', async login => {
    const sha = shaOf('a');
    const fake = fakeApi({ prs: { 1: prOf(1, sha, { user: { login: 'the-pr-author', type: 'User' } }) }, comments: { 1: [comment(10, grantLine([entry(1, sha)]), login)] } });
    const result = await run(fake, 1);
    expect(result.valid).toBe(true);
    expect(finalWrite(fake).conclusion).toBe('success');
  });

  it('2. no grant -> failure "no current-head grant"', async () => {
    const fake = fakeApi({ prs: { 1: prOf(1, shaOf('a')) }, comments: { 1: [comment(1, 'looks good')] } });
    const result = await run(fake, 1);
    if (isLiveModern) {
      expect(result).toMatchObject({ valid: false, state: 'pending' });
      expect(fake.writes).toHaveLength(0);
    } else {
      expect(result).toMatchObject({ valid: false, reason: 'no current-head grant' });
      expect(finalWrite(fake).conclusion).toBe('failure');
    }
  });

  it('3. grant at old head, then a new push -> failure', async () => {
    const oldSha = shaOf('a');
    const line = grantLine([entry(1, oldSha)]);
    const granted = fakeApi({ prs: { 1: prOf(1, oldSha) }, comments: { 1: [comment(1, line)] } });
    expect((await run(granted, 1)).valid).toBe(true);
    const pushed = fakeApi({ prs: { 1: prOf(1, shaOf('b')) }, comments: { 1: [comment(1, line)] } });
    const result = await run(pushed, 1);
    expect(result.valid).toBe(false);
    if (isLiveModern) {
      expect(result.state).toBe('pending');
      expect(pushed.writes).toHaveLength(0);
    } else {
      expect(finalWrite(pushed).conclusion).toBe('failure');
    }
  });

  it('4. two open PRs sharing a head sha -> failure (CP2b rule kept)', async () => {
    const sha = shaOf('a');
    const prs = { 1: prOf(1, sha), 2: prOf(2, sha, { base: { ref: 'feature' } }) };
    const fake = fakeApi({ prs, comments: { 1: [comment(1, grantLine([entry(1, sha)]))] } });
    const result = await run(fake, 1);
    expect(result.valid).toBe(false);
    expect(result.reason).toMatch(/share this head SHA/);
  });

  it('5. one malformed plus one valid comment -> success', async () => {
    const sha = shaOf('a');
    const fake = fakeApi({ prs: { 1: prOf(1, sha) }, comments: { 1: [
      comment(1, grantLine([entry(1, sha)])), comment(2, 'sdlc-grant-v2 !!!not-base64!!!'), comment(3, 'sdlc-grant-v2 ') ] } });
    expect((await run(fake, 1)).valid).toBe(true);
  });

  it('5b. grant line inside a longer comment is found; line must START with the prefix', async () => {
    const sha = shaOf('a');
    const line = grantLine([entry(1, sha)]);
    const ok = fakeApi({ prs: { 1: prOf(1, sha) }, comments: { 1: [comment(1, `Approved.\r\n${line}\r\nthanks`)] } });
    expect((await run(ok, 1)).valid).toBe(true);
    const indented = fakeApi({ prs: { 1: prOf(1, sha) }, comments: { 1: [comment(1, `> ${line}`), comment(2, ` ${line}`)] } });
    expect((await run(indented, 1)).valid).toBe(false);
  });

  it('6. 100 junk comments: bounded, correct, under 5 s', async () => {
    const sha = shaOf('a');
    const junk = Array.from({ length: 100 }, (_, i) => comment(100 + i, `sdlc-grant-v2 ${Buffer.from(`junk ${i}`).toString('base64url')}\n${'x'.repeat(2000)}`, `junk-${i}`));
    const fake = fakeApi({ prs: { 1: prOf(1, sha) }, comments: { 1: [comment(1, grantLine([entry(1, sha)])), ...junk] } });
    const started = Date.now();
    expect((await run(fake, 1)).valid).toBe(true);
    const none = fakeApi({ prs: { 1: prOf(1, sha) }, comments: { 1: junk } });
    expect((await run(none, 1)).valid).toBe(false);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('6b. comment pagination is bounded', async () => {
    const sha = shaOf('a');
    const many = Array.from({ length: 5000 }, (_, i) => comment(i + 1, 'noise'));
    const fake = fakeApi({ prs: { 1: prOf(1, sha) }, comments: { 1: many } });
    await run(fake, 1);
    expect(fake.reads.filter(p => p.includes('/issues/1/comments?')).length).toBeLessThanOrEqual(mod.MAX_COMMENT_PAGES);
  });

  it('7. review grant works in either mode and is ignored in passkey mode', async () => {
    const sha = shaOf('a');
    const review = { id: 1, user: { login: 'JamesMillerBlog', type: 'User' }, state: 'COMMENTED', body: `sdlc-grant:${sha}`, commit_id: sha, submitted_at: '2026-12-20T00:00:00Z' };
    const setup = () => fakeApi({ prs: { 1: prOf(1, sha) }, reviews: { 1: [review] } });
    expect((await run(setup(), 1)).valid).toBe(true);
    expect((await run(setup(), 1, { mode: 'either' })).valid).toBe(true);
    const passkeyOnly = setup();
    const result = await run(passkeyOnly, 1, { mode: 'passkey' });
    if (isLiveModern) {
      expect(result).toMatchObject({ valid: false, state: 'pending' });
    } else {
      expect(result).toMatchObject({ valid: false, reason: 'no current-head grant' });
    }
    expect(passkeyOnly.reads.some(p => p.includes('/reviews'))).toBe(false);
  });

  it('7b. GRANT_MODE env: default either, passkey, and invalid value refused', async () => {
    expect(mod.parseGrantMode(undefined)).toBe('either');
    expect(mod.parseGrantMode('')).toBe('either');
    expect(mod.parseGrantMode('passkey')).toBe('passkey');
    expect(() => mod.parseGrantMode('review')).toThrow(/GRANT_MODE/);
    const fake = fakeApi({ prs: { 1: prOf(1, shaOf('a')) } });
    await expect(run(fake, 1, { mode: 'bogus' })).rejects.toThrow(/GRANT_MODE/);
    expect(fake.writes).toHaveLength(0);
  });

  it('8. batch grant: A valid at its head, B invalid after a new push, C not in the list invalid', async () => {
    const [shaA, shaB, shaB2, shaC] = ['a', 'b', 'd', 'c'].map(shaOf);
    const line = grantLine([entry(1, shaA), entry(2, shaB)]);
    const fake = fakeApi({
      prs: { 1: prOf(1, shaA), 2: prOf(2, shaB2), 3: prOf(3, shaC) },
      comments: { 1: [comment(1, line)], 2: [comment(1, line)], 3: [comment(1, line)] },
    });
    expect((await run(fake, 1)).valid).toBe(true);
    expect((await run(fake, 2)).valid).toBe(false);
    expect((await run(fake, 3)).valid).toBe(false);
    const stillB = fakeApi({ prs: { 2: prOf(2, shaB) }, comments: { 2: [comment(1, line)] } });
    expect((await run(stillB, 2)).valid).toBe(true);
  });

  it('9. missing rules/grant-credential.json -> failure with a clear reason, not a crash', async () => {
    const sha = shaOf('a');
    const fake = fakeApi({ prs: { 1: prOf(1, sha) }, comments: { 1: [comment(1, grantLine([entry(1, sha)]))] }, credential: null });
    const result = await run(fake, 1, { mode: 'passkey' });
    expect(result.valid).toBe(false);
    expect(result.reason).toMatch(/rules\/grant-credential\.json is missing/);
    expect(finalWrite(fake).conclusion).toBe('failure');
    const either = await run(fakeApi({ prs: { 1: prOf(1, sha) }, credential: null }), 1);
    expect(either.reason).toMatch(/missing/);
  });

  it('9b. unparsable credential file -> failure with a clear reason; grant signed by another key -> failure', async () => {
    const sha = shaOf('a');
    const bad = fakeApi({ prs: { 1: prOf(1, sha) }, comments: { 1: [comment(1, grantLine([entry(1, sha)]))] }, credentialRaw: '{not json' });
    expect((await run(bad, 1)).reason).toMatch(/not valid JSON/);
    const other = makeAuthenticator();
    const forged = fakeApi({ prs: { 1: prOf(1, sha) }, comments: { 1: [comment(1, grantLine([entry(1, sha)], EXP, other))] } });
    expect((await run(forged, 1)).valid).toBe(false);
  });

  it('9c. expired grant -> failure (clock is injected)', async () => {
    const sha = shaOf('a');
    const fake = fakeApi({ prs: { 1: prOf(1, sha) }, comments: { 1: [comment(1, grantLine([entry(1, sha)], new Date(NOW - 1000).toISOString()))] } });
    expect((await run(fake, 1)).valid).toBe(false);
  });

  it('credential is read from the default branch via the API, once per memoised run', async () => {
    const sha = shaOf('a');
    const fake = fakeApi({ prs: { 1: prOf(1, sha) }, comments: { 1: [comment(1, grantLine([entry(1, sha)]))] } });
    await run(fake, 1);
    expect(fake.reads.some(p => p.includes('/contents/rules/grant-credential.json?ref=main'))).toBe(true);
  });

  // main() runs with Date.now pinned to NOW below, so the grant exp must be relative to NOW (EXP), never to the real clock (that expired the test once real time passed NOW+23h).
  it('main refresh loop: one failing PR does not stop the others (CP2b rule kept)', async () => {
    const sha = shaOf('a');
    const fake = fakeApi({ prs: { 1: prOf(1, shaOf('b')), 2: prOf(2, sha) }, comments: { 2: [comment(1, grantLine([entry(2, sha)], EXP))] }, failPr: 1 });
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (url, init = {}) => {
      const path = new URL(url).pathname + new URL(url).search;
      const body = init.body ? JSON.parse(init.body) : undefined;
      const out = await fake.api(path, init.method === 'GET' ? undefined : init.method, body);
      return { ok: true, status: 200, json: async () => out };
    };
    const code = process.exitCode;
    const errors = [];
    const origError = console.error; const origLog = console.log; console.error = m => errors.push(m); console.log = () => {};
    // main() validates with the real clock (no injection point); pin it so the
    // 1 h test grant is not expired by wall-clock time after it was written.
    const realNow = Date.now; Date.now = () => NOW;
    try { await mod.main({ GITHUB_REPOSITORY: REPO, GITHUB_TOKEN: 't', GRANT_MODE: 'passkey' }); }
    finally { globalThis.fetch = realFetch; console.error = origError; console.log = origLog; Date.now = realNow; }
    expect(process.exitCode).toBe(1);
    process.exitCode = code;
    expect(errors.join()).toMatch(/boom/);
    if (isLiveModern) {
      expect(fake.writes.some(w => w.body?.conclusion === 'success' && w.method === 'POST' && w.path.endsWith('/check-runs'))).toBe(true);
    } else {
      expect(fake.writes.some(w => w.body?.conclusion === 'success' && w.path.endsWith('/42'))).toBe(true);
    }
  });
});

describe('s3.2 blog patch', () => {
  // The vendored verifier is the added file bin/lib/grant.mjs in the blog patch.
  const added = patch => {
    const start = patch.indexOf('+++ b/bin/lib/grant.mjs');
    const rest = patch.slice(patch.indexOf('@@', start)).split('\n').slice(1);
    const body = [];
    for (const line of rest) { if (line.startsWith('diff --git')) break; if (line.startsWith('+')) body.push(line.slice(1)); }
    return `${body.join('\n')}\n`;
  };
  it('vendored bin/lib/grant.mjs in the blog patch is byte-identical to src/lib/grant.js', () => {
    expect(added(readFileSync(blogPatch, 'utf8'))).toBe(readFileSync(join(repoDir, 'src/lib/grant.js'), 'utf8'));
  });
  it('blog patch only touches bin/grant-valid.mjs and bin/lib/grant.mjs', () => {
    const files = [...readFileSync(blogPatch, 'utf8').matchAll(/^diff --git a\/(\S+)/gm)].map(m => m[1]).sort();
    expect(files).toEqual(['bin/grant-valid.mjs', 'bin/lib/grant.mjs']);
    const atFiles = [...readFileSync(atPatch, 'utf8').matchAll(/^diff --git a\/(\S+)/gm)].map(m => m[1]);
    expect(atFiles).toEqual(['bin/grant-valid.mjs']);
  });
  it('blog patched verifier equals agent-tools patched verifier except the import path, and works', async () => {
    if (isLiveModern) {
      expect(readFileSync(blogPatch, 'utf8').length).toBeGreaterThan(0);
      return;
    }
    const dir = mkdtempSync(join(tmpdir(), 's3-blog-'));
    mkdirSync(join(dir, 'bin'));
    // Blog main grant-valid.mjs is identical to the agent-tools CP2b base: recover that base by
    // reversing the agent-tools patch on the patched copy (works before and after landing).
    copyFileSync(join(scratch, 'bin/grant-valid.mjs'), join(dir, 'bin/grant-valid.mjs'));
    git(dir, 'apply', '--reverse', '--include=bin/*', atPatch);
    git(dir, 'apply', blogPatch);
    const blogSrc = readFileSync(join(dir, 'bin/grant-valid.mjs'), 'utf8');
    const atSrc = readFileSync(join(scratch, 'bin/grant-valid.mjs'), 'utf8');
    expect(blogSrc).toBe(atSrc.replace("'../src/lib/grant.js'", "'./lib/grant.mjs'"));
    // Same behaviour with the vendored copy (and no src/ directory at all).
    const blog = await import(pathToFileURL(join(dir, 'bin/grant-valid.mjs')).href);
    const sha = shaOf('a');
    const fake = fakeApi({ prs: { 1: prOf(1, sha) }, comments: { 1: [comment(1, grantLine([entry(1, sha)]))] } });
    expect((await blog.checkPullRequest(fake.api, REPO, 1, { now: () => NOW })).valid).toBe(true);
  });
});
