import { describe, it, expect, beforeAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, copyFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// JAM-358 . .github/workflows/** is a protected path: the Mergify
// queue bypass ships as patches/queue-bypass/blog.queue-bypass.patch for a repo admin to land.
// This suite applies it to a fixture copy of blog main's sdlc.yml (e235413) and checks that
// exactly one job produces the required context 'sdlc / gate' for every PR kind.
const repo = new URL('..', import.meta.url).pathname;
const patch = join(repo, 'patches/queue-bypass/blog.queue-bypass.patch');
const fixture = join(repo, 'test/fixtures/blog-main/sdlc.yml');
const REQUIRED = 'sdlc / gate'; // caller job id 'sdlc' + gate.yml's single job 'gate'
const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString();

let dir;
let workflow;

const jobsOf = (text) => {
  const section = text.slice(text.indexOf('\njobs:\n') + 7);
  return Object.fromEntries(
    section.split(/^  (?=[a-z][a-z-]*:\n)/m).filter(Boolean).map((chunk) => {
      const id = chunk.slice(0, chunk.indexOf(':'));
      const ifBlock = chunk.match(/\n    if: >-\n([\s\S]*?)\n    [a-z-]+:/)?.[1];
      const name = chunk.match(/\n    name: (.*)\n/)?.[1];
      return [id, { id, chunk, uses: /\n    uses: /.test(chunk), if: ifBlock && ifBlock.replace(/\s+/g, ' ').trim(), name }];
    })
  );
};

// Minimal GitHub-expression evaluator: the workflow only uses ! && || == startsWith and literals.
const evaluate = (expr, pr) => {
  const github = {
    repository: 'JamesMillerBlog/blog',
    head_ref: pr.ref,
    event: { pull_request: { head: { repo: { full_name: pr.repo } }, user: { login: pr.user }, draft: pr.draft } },
  };
  const js = expr.replace(/^\$\{\{\s*|\s*\}\}$/g, '');
  return new Function('github', 'startsWith', `return (${js});`)(github, (s, p) => String(s).startsWith(p));
};

const same = 'JamesMillerBlog/blog';
const kinds = {
  'normal PR': { ref: 'feat/thing', repo: same, user: 'agent-sdlc-tools[bot]', draft: false, bypass: null },
  'release-please PR': { ref: 'release-please--branches--main', repo: same, user: 'github-actions[bot]', draft: false, bypass: 'release-bypass' },
  'mergify merge-queue draft PR': { ref: 'mergify/merge-queue/abc123', repo: same, user: 'mergify[bot]', draft: true, bypass: 'queue-bypass' },
  'fork PR': { ref: 'feat/thing', repo: 'someone/blog', user: 'someone', draft: false, bypass: null },
  'fork PR spoofing the queue branch': { ref: 'mergify/merge-queue/abc123', repo: 'someone/blog', user: 'mergify[bot]', draft: true, bypass: null },
  'fork PR spoofing the release branch': { ref: 'release-please--x', repo: 'someone/blog', user: 'someone', draft: false, bypass: null },
  'queue branch, not draft': { ref: 'mergify/merge-queue/abc123', repo: same, user: 'mergify[bot]', draft: false, bypass: null },
  'queue branch, human author': { ref: 'mergify/merge-queue/abc123', repo: same, user: 'someone', draft: true, bypass: null },
};

// Which jobs report the required context for this PR.
const producers = (jobs, pr) =>
  Object.values(jobs).filter((job) => {
    if (!evaluate(job.if, pr)) return false; // skipped jobs report no usable check
    return job.uses ? true : evaluate(job.name, pr) === REQUIRED; // the reusable caller reports 'sdlc / gate'
  });

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'queue-bypass-'));
  git(dir, 'init', '-q');
  mkdirSync(join(dir, '.github/workflows'), { recursive: true });
  copyFileSync(fixture, join(dir, '.github/workflows/sdlc.yml'));
  expect(existsSync(patch), `missing ${patch}`).toBe(true);
  git(dir, 'apply', '--check', patch);
  git(dir, 'apply', patch);
  workflow = readFileSync(join(dir, '.github/workflows/sdlc.yml'), 'utf8');
});

describe('queue-bypass patch', () => {
  it('adds a queue-bypass job and keeps the other two producers', () => {
    const jobs = jobsOf(workflow);
    expect(Object.keys(jobs)).toEqual(['sdlc', 'release-bypass', 'queue-bypass']);
    expect(jobs.sdlc.uses).toBe(true);
    expect(jobs['queue-bypass'].chunk).toMatch(/\n    permissions: \{\}\n/);
    expect(jobs['queue-bypass'].chunk).toMatch(/\n    timeout-minutes: 5\n/);
    expect(jobs['queue-bypass'].name).toContain("&& 'sdlc / gate' || 'sdlc / queue-bypass'");
  });

  it('leaves the gate pin and release-bypass body untouched', () => {
    const before = jobsOf(readFileSync(fixture, 'utf8'));
    const after = jobsOf(workflow);
    expect(after.sdlc.chunk.match(/uses: .*\n/)[0]).toBe(before.sdlc.chunk.match(/uses: .*\n/)[0]);
    expect(after['release-bypass']).toEqual(before['release-bypass']);
  });

  for (const [label, pr] of Object.entries(kinds)) {
    it(`exactly one producer of '${REQUIRED}': ${label}`, () => {
      const jobs = jobsOf(workflow);
      const who = producers(jobs, pr).map((job) => job.id);
      expect(who).toEqual([pr.bypass ?? 'sdlc']);
    });

    it(`only the active job carries the required name, others are named away: ${label}`, () => {
      const jobs = jobsOf(workflow);
      for (const job of Object.values(jobs).filter((j) => !j.uses)) {
        const active = Boolean(evaluate(job.if, pr));
        expect(evaluate(job.name, pr) === REQUIRED).toBe(active);
      }
    });
  }

  it('gate, release-bypass and queue-bypass conditions are exact complements', () => {
    const jobs = jobsOf(workflow);
    const flags = [
      [same, 'other/blog'], ['release-please--x', 'release/1', 'mergify/merge-queue/x', 'feat/x', 'mergify/other'],
      ['mergify[bot]', 'someone'], [true, false],
    ];
    let combos = 0;
    for (const repoName of flags[0]) for (const ref of flags[1]) for (const user of flags[2]) for (const draft of flags[3]) {
      const pr = { ref, repo: repoName, user, draft };
      const on = Object.values(jobs).map((job) => Boolean(evaluate(job.if, pr)));
      expect(on.filter(Boolean).length, JSON.stringify(pr)).toBe(1);
      combos += 1;
    }
    expect(combos).toBe(40);
  });

  it('the gate if is literally the negation of both bypass conditions', () => {
    const jobs = jobsOf(workflow);
    const gate = jobs.sdlc.if;
    expect(gate.replace(/\s/g, '')).toContain(`!(${jobs['queue-bypass'].if})`.replace(/\s/g, ''));
    expect(gate.replace(/\s/g, '')).toContain(`!(${jobs['release-bypass'].if})`.replace(/\s/g, ''));
  });

  it("the blog's own ported test passes against the patched workflow", () => {
    const out = execFileSync('node', ['--test', 'scripts/release/sdlc-workflow.test.mjs'], { cwd: dir, stdio: 'pipe' }).toString();
    expect(out).toMatch(/fail 0/); // execFileSync also throws on non-zero exit
  });
});
