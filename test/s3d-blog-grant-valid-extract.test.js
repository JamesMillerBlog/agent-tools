import { describe, it, expect, beforeAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { makeAuthenticator } from './fixtures/soft-authenticator.js';
import { encodeGrant } from '../src/lib/grant.js';
import { formatGrantComment } from '../src/lib/grant-comment.js';

// Blog side (patches/s3d/blog.grant-valid-extract.patch). test/fixtures/blog-main/grant-valid.mjs is a copy
// of JamesMillerBlog/blog main; blog's bin/lib/grant.mjs is byte-identical to src/lib/grant.js.
// Applied to a scratch copy; a patch that already landed in the fixture is detected by reverse check.
const repoDir = new URL('..', import.meta.url).pathname;
const patch = join(repoDir, 'patches/s3d/blog.grant-valid-extract.patch');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString();

const REPO = 'JamesMillerBlog/blog';
const NOW = Date.parse('2026-12-20T12:00:00Z');
const EXP = new Date(NOW + 3600_000).toISOString();
const SHA = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const auth = makeAuthenticator();
const prOf = (number, sha) => ({ number, state: 'open', base: { ref: 'main' }, head: { sha } });
const signed = entries => encodeGrant(auth.assert({ entries, exp: EXP }));
const entry = (pr, sha) => ({ repo: REPO, pr, sha });
const comment = (id, body) => ({ id, body, user: { login: 'someone', type: 'User' } });
const newFormat = (line, entries, exp = EXP) => formatGrantComment(line, entries, exp);

let mod;
beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), 's3d-blog-'));
  mkdirSync(join(dir, 'bin/lib'), { recursive: true });
  copyFileSync(join(repoDir, 'test/fixtures/blog-main/grant-valid.mjs'), join(dir, 'bin/grant-valid.mjs'));
  copyFileSync(join(repoDir, 'src/lib/grant.js'), join(dir, 'bin/lib/grant.mjs'));
  let landed = false;
  try { git(dir, 'apply', '--check', '--reverse', patch); landed = true; } catch { /* not landed */ }
  if (!landed) git(dir, 'apply', patch);
  mod = await import(pathToFileURL(join(dir, 'bin/grant-valid.mjs')).href);
});

const verdict = (body, { head = SHA, number = 1 } = {}) =>
  mod.evaluatePasskeyGrant(prOf(number, head), [comment(10, body)], auth.credential, REPO, NOW);

describe('blog grant-valid accepts old and new comment formats', () => {
  it('new format (hidden line) is valid', () => {
    const line = signed([entry(1, SHA)]);
    expect(verdict(newFormat(line, [entry(1, SHA)])).valid).toBe(true);
  });
  it('old raw format is still valid', () => {
    expect(verdict(signed([entry(1, SHA)])).valid).toBe(true);
  });
  it('batch new format is valid for each signed PR', () => {
    const entries = [entry(1, SHA), entry(2, OTHER)];
    const body = newFormat(signed(entries), entries);
    expect(verdict(body, { number: 1, head: SHA }).valid).toBe(true);
    expect(verdict(body, { number: 2, head: OTHER }).valid).toBe(true);
  });
  it('visible text claiming another PR/sha never changes the verdict', () => {
    const line = signed([entry(1, SHA)]);
    // Text claims PR 9 @ bbbbbbb; signed entries are PR 1 @ aaaaaaa.
    const lying = `Grant from James (passkey) for ${REPO}#9 @ bbbbbbb, expires Mon 21 Dec 2026 11:00 UTC\n\n<!-- ${line} -->`;
    expect(verdict(lying, { number: 1, head: SHA }).valid).toBe(true);
    expect(verdict(lying, { number: 9, head: OTHER }).valid).toBe(false);
    // Text claims the right PR, signature covers a different one: red.
    const wrong = newFormat(signed([entry(5, OTHER)]), [entry(1, SHA)]);
    expect(verdict(wrong, { number: 1, head: SHA }).valid).toBe(false);
  });
  it('tampered hidden line is red', () => {
    const line = signed([entry(1, SHA)]);
    const i = line.length - 8;
    const tampered = `${line.slice(0, i)}${line[i] === 'A' ? 'B' : 'A'}${line.slice(i + 1)}`;
    expect(verdict(newFormat(tampered, [entry(1, SHA)])).valid).toBe(false);
  });
  it('a grant-looking line in visible text (not hidden, not at line start) is not extracted', () => {
    const line = signed([entry(1, SHA)]);
    expect(verdict(`see ${line} here`).valid).toBe(false);
    expect(verdict(`<!-- ${line} --> trailing`).valid).toBe(false);
  });
});
