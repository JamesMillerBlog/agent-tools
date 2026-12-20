import { describe, it, expect, beforeAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, copyFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// bin/grant-valid.mjs is a protected path: fixes ship as patches Patricia lands.
// This suite applies the patch to a scratch copy (or uses the live file once the
// patch has landed) and tests the fixed verifier, so CI is green before and after.
const repo = new URL('..', import.meta.url).pathname;
const patch = join(repo, 'patches/cp2b/agent-tools.grant-valid.patch');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe' });
const sha = 'a'.repeat(40);
const pr = { number: 1, state: 'open', base: { ref: 'main' }, head: { sha }, user: { login: 'agent-sdlc-tools[bot]', type: 'Bot' } };
const review = { id: 1, user: { login: 'JamesMillerBlog', type: 'User' }, state: 'COMMENTED', body: `sdlc-grant:${sha}`, commit_id: sha, submitted_at: '2026-12-20T00:00:00Z' };
let mod;
let patchedFile;

beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cp2b-'));
  mkdirSync(join(dir, 'bin'));
  copyFileSync(join(repo, 'bin/grant-valid.mjs'), join(dir, 'bin/grant-valid.mjs'));
  let landed = false;
  try { git(dir, 'apply', '--include=bin/*', '--check', '--reverse', patch); landed = true; } catch { /* not landed */ }
  if (!landed) git(dir, 'apply', '--include=bin/*', patch);
  patchedFile = join(dir, 'bin/grant-valid.mjs');
  mod = await import(pathToFileURL(patchedFile).href);
});

const fakeApi = ({ open = [pr], reviews = [review], failPr } = {}) => {
  const writes = [];
  const api = async (path, method, body) => {
    if (method) { writes.push({ path, method, body }); return { id: 42 }; }
    if (path.includes('/pulls?')) return open;
    if (path.includes('/reviews?')) return reviews;
    const number = Number(/pulls\/(\d+)/.exec(path)[1]);
    if (number === failPr) throw new Error('boom');
    return open.find(item => item.number === number) ?? pr;
  };
  return { api, writes };
};

describe('cp2b grant-valid fixes', () => {
  it('patch applies cleanly to a scratch copy of the verifier', () => expect(mod.evaluateGrant).toBeTypeOf('function'));
  it.each([`sdlc-grant:${sha}\n`, ` sdlc-grant:${sha}`, `sdlc-grant:${sha} `])('review body is compared exactly, no trim: %j', body => {
    expect(mod.evaluateGrant(pr, [{ ...review, body }]).valid).toBe(false);
    expect(mod.evaluateGrant(pr, [review]).valid).toBe(true);
  });
  it('two open PRs sharing a head sha: neither gets success', async () => {
    const other = { ...pr, number: 2, base: { ref: 'feature' } };
    const { api, writes } = fakeApi({ open: [pr, other] });
    const result = await mod.checkPullRequest(api, 'JamesMillerBlog/agent-tools', 1);
    expect(result.valid).toBe(false);
    expect(result.reason).toMatch(/share this head SHA/);
    expect(writes.at(-1).body.conclusion).toBe('failure');
  });
  it('single open PR at the sha still succeeds', async () => {
    const { api, writes } = fakeApi();
    expect((await mod.checkPullRequest(api, 'JamesMillerBlog/agent-tools', 1)).valid).toBe(true);
    expect(writes.at(-1).body.conclusion).toBe('success');
  });
  it('one failing PR does not stop the refresh of the rest', async () => {
    const second = { ...pr, number: 2, head: { sha: 'b'.repeat(40) } };
    const { api, writes } = fakeApi({ open: [pr, second], failPr: 1, reviews: [] });
    const realFetch = globalThis.fetch;
    const logs = [];
    const log = console.log, err = console.error;
    console.log = line => logs.push(line); console.error = line => logs.push(line);
    globalThis.fetch = async (url, init) => {
      const path = new URL(url).pathname + new URL(url).search;
      const data = await api(path, init?.method === 'GET' ? undefined : init?.method, init?.body && JSON.parse(init.body));
      return { ok: true, status: 200, json: async () => data };
    };
    const previous = process.exitCode;
    try { await mod.main({ GITHUB_REPOSITORY: 'JamesMillerBlog/agent-tools', GITHUB_TOKEN: 't' }); }
    finally { globalThis.fetch = realFetch; console.log = log; console.error = err; }
    const exit = process.exitCode; process.exitCode = previous;
    expect(exit).toBe(1);
    expect(logs.some(line => line.includes('"pr":1') && line.includes('boom'))).toBe(true);
    expect(logs.some(line => line.includes('"pr":2') && line.includes('"valid":false'))).toBe(true);
    expect(writes.some(write => write.path.includes('/check-runs') && write.body.head_sha === 'b'.repeat(40))).toBe(true);
  });
  it('blog patch yields the same fixed verifier as the agent-tools patch', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cp2b-blog-'));
    mkdirSync(join(dir, 'bin'));
    copyFileSync(join(repo, 'bin/grant-valid.mjs'), join(dir, 'bin/grant-valid.mjs'));
    const blog = join(repo, 'patches/cp2b/blog.grant-valid.patch');
    let landed = false;
    try { git(dir, 'apply', '--check', '--reverse', blog); landed = true; } catch { /* pending */ }
    if (!landed) git(dir, 'apply', blog);
    expect(readFileSync(join(dir, 'bin/grant-valid.mjs'), 'utf8')).toBe(readFileSync(patchedFile, 'utf8'));
  });
});
