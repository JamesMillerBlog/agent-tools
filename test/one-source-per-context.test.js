// patches/one-source/*: each required check context is produced by exactly one source per head, superseded
// runs are cancelled only across heads, and the gate judges the LIVE PR body/head, not the event payload.
// The workflow files are protected, so the patches are applied to scratch copies (unless already landed).
import { describe, it, expect, beforeAll } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, copyFileSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse } from 'yaml';

const repoDir = new URL('..', import.meta.url).pathname;
const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString();
const patchOf = kind => join(repoDir, `patches/one-source/${kind === 'tools' ? 'agent-tools' : 'blog'}.one-source-per-context.patch`);
const SHA = 'a'.repeat(40);
const NOW = Date.parse('2026-12-20T12:00:00Z');
const REQUIRED = ['sdlc / gate', 'test', 'sdlc / grant-valid'];

// Scratch tree with the patch applied; when the patch already landed the live files are used as they are.
function scratch(kind) {
  const dir = mkdtempSync(join(tmpdir(), `one-source-${kind}-`));
  mkdirSync(join(dir, '.github/workflows'), { recursive: true });
  mkdirSync(join(dir, 'bin/lib'), { recursive: true });
  mkdirSync(join(dir, 'src/lib'), { recursive: true });
  for (const f of ['grant.js', 'grant-comment.js']) copyFileSync(join(repoDir, 'src/lib', f), join(dir, 'src/lib', f));
  if (kind === 'tools') {
    for (const f of readdirSync(join(repoDir, '.github/workflows'))) if (f.endsWith('.yml')) copyFileSync(join(repoDir, '.github/workflows', f), join(dir, '.github/workflows', f));
    copyFileSync(join(repoDir, 'bin/grant-valid.mjs'), join(dir, 'bin/grant-valid.mjs'));
  } else {
    copyFileSync(join(repoDir, 'test/fixtures/blog-main/sdlc.yml'), join(dir, '.github/workflows/sdlc.yml'));
    copyFileSync(join(repoDir, 'test/fixtures/blog-main/grant-valid.current.mjs'), join(dir, 'bin/grant-valid.mjs'));
    copyFileSync(join(repoDir, 'src/lib/grant.js'), join(dir, 'bin/lib/grant.mjs'));
    copyFileSync(join(repoDir, 'src/lib/grant-comment.js'), join(dir, 'bin/lib/grant-comment.mjs'));
    copyFileSync(join(repoDir, 'src/lib/grant.js'), join(dir, 'bin/lib/grant.js')); // grant-comment imports ./grant.js
  }
  git(dir, 'init', '-q');
  let landed = false;
  try { git(dir, 'apply', '--check', '--reverse', patchOf(kind)); landed = true; } catch { /* not landed */ }
  if (!landed) git(dir, 'apply', patchOf(kind));
  return dir;
}
const wf = (dir, name) => parse(readFileSync(join(dir, '.github/workflows', name), 'utf8'));
const triggers = w => Object.keys(typeof w.on === 'string' ? { [w.on]: 1 } : Array.isArray(w.on) ? Object.fromEntries(w.on.map(k => [k, 1])) : w.on);
const jobName = (id, job) => job.name ?? id;

describe.each(['tools', 'blog'])('one-source patch applies (%s)', kind => {
  it('applies cleanly to the current files (or is already landed)', () => {
    const d = mkdtempSync(join(tmpdir(), `one-source-chk-${kind}-`));
    expect(() => scratch(kind)).not.toThrow();
    expect(d).toBeTruthy();
  });
});

describe('agent-tools workflows (patched)', () => {
  let dir; let files;
  beforeAll(() => { dir = scratch('tools'); files = readdirSync(join(dir, '.github/workflows')).filter(f => f.endsWith('.yml')); });

  it('no workflow has duplicate job ids or duplicate job display names', () => {
    for (const f of files) {
      const w = wf(dir, f);
      const names = Object.entries(w.jobs).map(([id, j]) => jobName(id, j));
      expect(new Set(names).size, `${f}: ${names.join(', ')}`).toBe(names.length);
      // YAML.parse with uniqueKeys (default) throws on duplicate mapping keys, so a duplicate job id cannot parse.
    }
  });

  it('sdlc / gate has exactly one producer: one pull_request caller of gate.yml, whose only trigger is workflow_call', () => {
    const callers = files.flatMap(f => Object.entries(wf(dir, f).jobs).filter(([, j]) => /gate\.yml$/.test(j.uses ?? '')).map(([id]) => `${f}:${id}`));
    expect(callers).toEqual(['self-gate.yml:sdlc']);
    expect(triggers(wf(dir, 'gate.yml'))).toEqual(['workflow_call']);
    expect(Object.keys(wf(dir, 'gate.yml').jobs)).toEqual(['gate']);
    expect(triggers(wf(dir, 'self-gate.yml'))).toEqual(['pull_request']);
  });

  it('test has exactly one producer, on pull_request only', () => {
    const producers = files.flatMap(f => Object.entries(wf(dir, f).jobs).filter(([id, j]) => jobName(id, j) === 'test').map(() => f));
    expect(producers).toEqual(['test.yml']);
    expect(triggers(wf(dir, 'test.yml'))).toEqual(['pull_request']);
  });

  it('sdlc / grant-valid is written by grant-valid.yml only, serialised in one group that never cancels', () => {
    const mentions = files.filter(f => /grant-valid/.test(readFileSync(join(dir, '.github/workflows', f), 'utf8')) && f !== 'grant-valid.yml');
    expect(mentions).toEqual([]);
    const w = wf(dir, 'grant-valid.yml');
    expect(w.concurrency['cancel-in-progress']).toBe(false);
    expect(w.concurrency.group).toContain("'sdlc-grant-valid-refresh'");
    expect(Object.keys(w.jobs)).toEqual(['refresh']);
  });

  it('every required context is covered by a single known source', () => {
    const produced = [];
    for (const f of files) {
      const w = wf(dir, f);
      for (const [id, j] of Object.entries(w.jobs)) {
        if (/gate\.yml$/.test(j.uses ?? '')) produced.push(`${jobName(id, j)} / gate`);
        else if (!j.uses) produced.push(jobName(id, j));
      }
    }
    produced.push('sdlc / grant-valid'); // API check written by bin/grant-valid.mjs (asserted above)
    for (const ctx of REQUIRED) expect(produced.filter(p => p === ctx), ctx).toHaveLength(1);
  });

  it('gate and tests: concurrency per PR; only a new head (synchronize, first attempt) cancels; never a literal true', () => {
    for (const f of ['self-gate.yml', 'test.yml', 'pr-artifacts.yml']) {
      const c = wf(dir, f).concurrency;
      expect(c, f).toBeTruthy();
      expect(c.group, f).toContain('github.event.pull_request.number');
      expect(c['cancel-in-progress'], f).not.toBe(true);
      expect(String(c['cancel-in-progress']), f).toContain("github.event.action == 'synchronize'");
      expect(String(c['cancel-in-progress']), f).toContain('github.run_attempt == 1');
    }
  });

  it('the gate never reads the PR body from the event payload; it reads the live API and hands that to the gate', () => {
    for (const f of ['gate.yml', 'self-gate.yml']) expect(readFileSync(join(dir, '.github/workflows', f), 'utf8')).not.toMatch(/github\.event\.pull_request\.(body|head)/);
    const steps = wf(dir, 'gate.yml').jobs.gate.steps;
    const live = steps.findIndex(s => /pulls\/\$\{number\}/.test(s.run ?? ''));
    const run = steps.findIndex(s => /sdlc ci gate/.test(s.run ?? ''));
    expect(live).toBeGreaterThan(-1);
    expect(run).toBeGreaterThan(live);
    expect(steps[run].run).toContain('GITHUB_EVENT_PATH="$LIVE_EVENT_OUT"');
    expect(steps[live].env.LIVE_EVENT_OUT).toBe(steps[run].env.LIVE_EVENT_OUT);
    expect(wf(dir, 'gate.yml').permissions['pull-requests']).toBe('read');
    expect(wf(dir, 'self-gate.yml').permissions['pull-requests']).toBe('read');
  });
});

describe('live-PR step behaviour', () => {
  let script;
  beforeAll(() => {
    const run = wf(scratch('tools'), 'gate.yml').jobs.gate.steps.find(s => /pulls\/\$\{number\}/.test(s.run ?? '')).run;
    script = run.split("<<'JS'\n")[1].split('\nJS')[0];
  });
  async function runStep({ eventPr, live, status = 200 }) {
    const dir = mkdtempSync(join(tmpdir(), 'live-pr-'));
    const eventPath = join(dir, 'event.json'); const out = join(dir, 'live.json');
    writeFileSync(eventPath, JSON.stringify({ action: 'edited', pull_request: eventPr }));
    const seen = [];
    const server = createServer((req, res) => { seen.push({ url: req.url, auth: req.headers.authorization }); res.statusCode = status; res.end(JSON.stringify(live)); });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const env = { PATH: process.env.PATH, GITHUB_EVENT_PATH: eventPath, GITHUB_REPOSITORY: 'o/r', GH_TOKEN: 't0k', LIVE_EVENT_OUT: out,
      GITHUB_API_URL: `http://127.0.0.1:${server.address().port}` };
    const child = spawn(process.execPath, ['--input-type=module', '-'], { env });
    let stderr = ''; child.stderr.on('data', d => { stderr += d; });
    child.stdin.end(script);
    const code = await new Promise(r => child.on('close', r));
    server.close();
    let written = null; try { written = JSON.parse(readFileSync(out, 'utf8')); } catch { /* none */ }
    return { code, stderr, written, seen };
  }
  const stale = { number: 7, head: { sha: SHA }, body: 'OLD BODY without attestation' };
  it('a rerun judges the current body: the written event carries the live body, not the payload body', async () => {
    const r = await runStep({ eventPr: stale, live: { number: 7, head: { sha: SHA }, body: 'NEW BODY with attestation' } });
    expect(r.code).toBe(0);
    expect(r.written.pull_request.body).toBe('NEW BODY with attestation');
    expect(r.written.action).toBe('edited');
    expect(r.seen).toEqual([{ url: '/repos/o/r/pulls/7', auth: 'Bearer t0k' }]);
  });
  it('fails closed when the head moved (superseded) and writes nothing', async () => {
    const r = await runStep({ eventPr: stale, live: { number: 7, head: { sha: 'b'.repeat(40) }, body: 'x' } });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('superseded');
    expect(r.written).toBeNull();
  });
  it('fails closed on an API error', async () => {
    const r = await runStep({ eventPr: stale, live: { message: 'nope' }, status: 500 });
    expect(r.code).toBe(1);
    expect(r.written).toBeNull();
  });
});

describe.each(['tools', 'blog'])('grant-valid single completed check (%s)', kind => {
  const repo = kind === 'tools' ? 'agent-tools' : 'blog';
  const pr = { number: 7, state: 'open', base: { ref: 'main' }, head: { sha: SHA }, user: { login: 'bot' } };
  const review = { id: 1, state: 'APPROVED', body: `sdlc-grant:${SHA}`, commit_id: SHA, submitted_at: '2026-12-20T11:00:00Z', user: { login: 'JamesMillerBlog', type: 'User' } };
  const api = existing => { const calls = []; return { calls, api: async (path, method = 'GET', body) => {
    calls.push({ path, method, body });
    if (method !== 'GET') return { id: 99 };
    if (/\/pulls\/7$/.test(path)) return pr;
    if (path.includes('/pulls/7/reviews')) return [review];
    if (path.includes('/check-runs?')) return { check_runs: existing };
    if (path.includes('/pulls?state=open')) return [pr];
    throw new Error(`unmocked ${path}`);
  } }; };
  const posts = f => f.calls.filter(c => c.method !== 'GET');
  const load = () => import(pathToFileURL(join(scratch(kind), 'bin/grant-valid.mjs')).href);
  const prior = (conclusion, summary, extra = {}) => ({ id: 5, name: 'sdlc / grant-valid', status: 'completed', conclusion, app: { id: 15368 }, output: { summary }, ...extra });

  it('no grant run yet: exactly one completed success POST, never in_progress', async () => {
    const m = await load(); const f = api([]);
    expect((await m.checkPullRequest(f.api, `JamesMillerBlog/${repo}`, 7, { mode: 'either', now: () => NOW })).valid).toBe(true);
    expect(posts(f)).toHaveLength(1);
    expect(posts(f)[0].body).toMatchObject({ name: 'sdlc / grant-valid', status: 'completed', conclusion: 'success' });
    expect(JSON.stringify(f.calls)).not.toMatch(/in_progress|queued/);
  });
  it('already success from another valid grant comment (different summary): writes nothing', async () => {
    const m = await load(); const f = api([prior('success', 'Passkey grant verified from comment 111')]);
    await m.checkPullRequest(f.api, `JamesMillerBlog/${repo}`, 7, { mode: 'either', now: () => NOW });
    expect(posts(f)).toHaveLength(0);
  });
  it('a failure that becomes a valid grant still writes one completed success', async () => {
    const m = await load(); const f = api([prior('failure', 'no current-head grant')]);
    await m.checkPullRequest(f.api, `JamesMillerBlog/${repo}`, 7, { mode: 'either', now: () => NOW });
    expect(posts(f)).toHaveLength(1);
  });
});

describe('blog sdlc.yml (patched)', () => {
  let w; let raw;
  beforeAll(() => { const d = scratch('blog'); w = wf(d, 'sdlc.yml'); raw = readFileSync(join(d, '.github/workflows/sdlc.yml'), 'utf8'); });
  const norm = s => String(s).replace(/\s+/g, ' ').trim();
  it('one trigger; the gate caller is pinned to a full agent-tools commit sha', () => {
    expect(triggers(w)).toEqual(['pull_request']);
    expect(w.jobs.sdlc.uses).toMatch(/^JamesMillerBlog\/agent-tools\/\.github\/workflows\/gate\.yml@[0-9a-f]{40}$/);
    expect(Object.keys(w.jobs).sort()).toEqual(['release-bypass', 'sdlc']);
  });
  it("'sdlc / gate' has one producer per PR: sdlc and release-bypass conditions are exact complements", () => {
    const cond = norm(w.jobs['release-bypass'].if);
    expect(norm(w.jobs.sdlc.if)).toBe(`!(${cond})`);
    expect(String(w.jobs['release-bypass'].name)).toContain("'sdlc / gate' || 'sdlc / release-bypass'");
  });
  it('per-PR concurrency, new-head-only cancel, pull-requests: read, no payload body', () => {
    expect(w.concurrency.group).toContain('github.event.pull_request.number');
    expect(w.concurrency['cancel-in-progress']).not.toBe(true);
    expect(String(w.concurrency['cancel-in-progress'])).toContain("github.event.action == 'synchronize'");
    expect(String(w.concurrency['cancel-in-progress'])).toContain('github.run_attempt == 1');
    expect(w.permissions['pull-requests']).toBe('read');
    expect(raw).not.toMatch(/github\.event\.pull_request\.body/);
  });
});
