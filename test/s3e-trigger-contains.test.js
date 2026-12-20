// S3.e workflow patch (patches/s3e): the issue_comment filter matches a body that CONTAINS "sdlc-grant-v2 ",
// so the tidy relay comment (visible sentence + hidden HTML-comment line) triggers a refresh like the raw line.
// The workflow file is protected: the patches are applied to a scratch copy (or the live file once landed).
import { describe, it, expect, beforeAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, copyFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { formatGrantComment } from '../src/lib/grant-comment.js';

const repoDir = new URL('..', import.meta.url).pathname;
const WF = '.github/workflows/grant-valid.yml';
const p = name => join(repoDir, name);
const S3B = p('patches/s3b/agent-tools.grant-valid-trigger.patch');
const S3E = [p('patches/s3e/grant-valid-trigger-contains.patch'), p('patches/s3e/blog.grant-valid-trigger-contains.patch')];
const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString();
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), 's3e-'));
  mkdirSync(join(dir, '.github/workflows'), { recursive: true });
  copyFileSync(join(repoDir, WF), join(dir, WF));
  git(dir, 'init', '-q');
  return dir;
};
let after; let base;

beforeAll(() => {
  const dir = scratch();
  const text = () => readFileSync(join(dir, WF), 'utf8');
  if (!text().includes('issue_comment:')) git(dir, 'apply', S3B); // s3b not landed yet
  base = text();
  if (!base.includes("contains(github.event.comment.body, 'sdlc-grant-v2 ')")) git(dir, 'apply', S3E[0]); // s3e not landed yet
  after = text();
});

// Minimal evaluator for the job `if` expression: only the constructs the workflow uses.
function jobIf(text) {
  const block = text.match(/\n  refresh:\n    if: >-\n((?:      .*\n)+)/)[1];
  return block.split('\n').map(l => l.trim()).join(' ').trim();
}
function evaluate(expression, ev) {
  const js = expression
    .replace(/github\.event_name/g, 'ev.name')
    .replace(/github\.event\.issue\.pull_request/g, 'ev.pr')
    .replace(/contains\(github\.event\.comment\.body, '([^']*)'\)/g, (_m, s) => `ev.body.toLowerCase().includes(${JSON.stringify(s.toLowerCase())})`)
    .replace(/startsWith\(github\.event\.comment\.body, '([^']*)'\)/g, (_m, s) => `ev.body.toLowerCase().startsWith(${JSON.stringify(s.toLowerCase())})`);
  if (/github\./.test(js)) throw new Error(`unsupported expression: ${js}`);
  return new Function('ev', `return Boolean(${js})`)(ev);
}

const RAW = `sdlc-grant-v2 ${'A'.repeat(40)}`;
const SHA = 'a'.repeat(40);
const TIDY = formatGrantComment(RAW, [{ repo: 'JamesMillerBlog/agent-tools', pr: 7, sha: SHA }], '2026-12-20T13:00:00Z');
const comment = (body, pr = {}) => ({ name: 'issue_comment', pr, body });

describe('s3e: grant comment trigger matches anywhere in the body', () => {
  it('the tidy relay body really starts with visible text and hides the signed line', () => {
    expect(TIDY.startsWith('Grant from James')).toBe(true);
    expect(TIDY).toContain(`<!-- ${RAW} -->`);
  });
  it('raw old-format body matches', () => expect(evaluate(jobIf(after), comment(RAW))).toBe(true));
  it('tidy new-format body matches', () => expect(evaluate(jobIf(after), comment(TIDY))).toBe(true));
  it('unrelated comments do not match', () => {
    for (const body of ['LGTM, thanks', 'sdlc-grant-v2', 'sdlc-grant-v2x abc', 'please re-run the grant', '']) {
      expect(evaluate(jobIf(after), comment(body))).toBe(false);
    }
  });
  it('a grant-looking comment on a plain issue (not a pull request) does not match', () => {
    expect(evaluate(jobIf(after), { name: 'issue_comment', pr: null, body: TIDY })).toBe(false);
  });
  it('schedule, workflow_run and workflow_dispatch events are unaffected', () => {
    for (const name of ['schedule', 'workflow_run', 'workflow_dispatch']) expect(evaluate(jobIf(after), { name, pr: null, body: '' })).toBe(true);
  });
  it('the old prefix filter would have missed the tidy body (the gap this patch closes)', () => {
    const old = jobIf(base.includes("startsWith(github.event.comment.body, 'sdlc-grant-v2 ')") ? base : after.replaceAll('contains(', 'startsWith('));
    expect(evaluate(old, comment(TIDY))).toBe(false);
    expect(evaluate(old, comment(RAW))).toBe(true);
  });
  it('the concurrency group uses the same predicate as the job if', () => {
    const group = after.match(/group: >-\n([\s\S]*?)\n  cancel-in-progress/)[1];
    expect(group).toContain("github.event.issue.pull_request != null && contains(github.event.comment.body, 'sdlc-grant-v2 ')");
    expect(group).toContain("format('sdlc-grant-valid-skip-{0}', github.run_id)");
  });
  it('keeps the trusted checkout, minimal permissions, and no comment text in scripts or env', () => {
    expect(after).toContain('ref: ${{ github.event.repository.default_branch }}');
    expect(after).toContain('persist-credentials: false');
    expect(after).toMatch(/permissions:\n  contents: read\n  pull-requests: read\n  checks: write\n/);
    expect(after).toContain('github.event.issue.pull_request != null');
    const outside = after.replace(/if: >-[\s\S]*?\n    runs-on/, 'runs-on').replace(/group: >-[\s\S]*?\n  cancel-in-progress/, 'cancel-in-progress');
    expect(outside).not.toMatch(/github\.event\.comment/);
    expect(outside.split('\n').filter(l => !l.trim().startsWith('#')).join('\n')).not.toMatch(/pull_request_target|head\.sha/);
  });
  it('the two patches are identical and change only the two filter lines', () => {
    expect(readFileSync(S3E[0], 'utf8')).toBe(readFileSync(S3E[1], 'utf8'));
    const lines = readFileSync(S3E[0], 'utf8').split('\n');
    expect(lines.filter(l => l.startsWith('-') && !l.startsWith('---')).length).toBe(2);
    expect(lines.filter(l => l.startsWith('+') && !l.startsWith('+++')).length).toBe(2);
  });
  it('the patch applies to the s3b-landed workflow (or is already landed)', () => {
    if (base.includes("contains(github.event.comment.body, 'sdlc-grant-v2 ')")) return;
    for (const patch of S3E) expect(() => git(scratchWith(base), 'apply', '--check', patch)).not.toThrow();
  });
  const actionlint = process.env.ACTIONLINT || (existsSync('/tmp/al/actionlint') ? '/tmp/al/actionlint' : null);
  it.skipIf(!actionlint)('actionlint is clean on the patched workflow', () => {
    const dir = scratchWith(after);
    expect(() => execFileSync(actionlint, ['-color=false', join(dir, WF)], { stdio: 'pipe' })).not.toThrow();
  });
});

function scratchWith(text) {
  const dir = scratch();
  execFileSync('node', ['-e', 'require("fs").writeFileSync(process.argv[1], process.argv[2])', join(dir, WF), text]);
  git(dir, 'add', '-A'); // keep the index aware so git apply --check sees the file
  return dir;
}
