import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { parseDocument } from 'yaml';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const PATCH_DIR = join(REPO_ROOT, 'patches/grant-native');
const WORKFLOW_PATCH = join(PATCH_DIR, 'agent-tools-workflows.patch');
const README_PATH = join(PATCH_DIR, 'README.md');

const cleanups = [];
let cachedPatchedDir = null;

afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

function parseYamlFile(path) {
  const doc = parseDocument(readFileSync(path, 'utf8'), { uniqueKeys: true });
  expect(doc.errors, `YAML parse errors in ${path}`).toEqual([]);
  return doc.toJS();
}

function expectedImage() {
  const lock = readFileSync(join(REPO_ROOT, 'image.lock'), 'utf8');
  const m = lock.match(/^digest:\s*(sha256:[a-f0-9]{64})$/m);
  if (!m) throw new Error('Could not read digest from image.lock');
  return `ghcr.io/jamesmillerblog/agent-tools/sdlc@${m[1]}`;
}

function getPatchedWorkflowRoot() {
  if (cachedPatchedDir) return cachedPatchedDir;
  const liveSelf = parseYamlFile(join(REPO_ROOT, '.github/workflows/self-gate.yml'));
  const liveGrant = parseYamlFile(join(REPO_ROOT, '.github/workflows/grant-valid.yml'));
  const alreadyLanded = Boolean(liveSelf?.jobs?.['grant-valid']) && liveGrant?.permissions?.checks !== 'write';
  if (alreadyLanded) {
    cachedPatchedDir = REPO_ROOT;
    return cachedPatchedDir;
  }
  if (!existsSync(WORKFLOW_PATCH)) {
    throw new Error(`Missing required admin workflow patch: ${WORKFLOW_PATCH}`);
  }
  const dir = mkdtempSync(join(tmpdir(), 'grant-native-wf-'));
  cleanups.push(dir);
  cpSync(join(REPO_ROOT, '.github'), join(dir, '.github'), { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['apply', '--check', WORKFLOW_PATCH], { cwd: dir });
  execFileSync('git', ['apply', WORKFLOW_PATCH], { cwd: dir });
  cachedPatchedDir = dir;
  return cachedPatchedDir;
}

function evalExpr(text, github) {
  const body = text.replace(/\$\{\{\s*([\s\S]*?)\s*\}\}/g, (_m, e) => `\${(${e})}`);
  return Function('github', 'contains', 'format', `return \`${body}\`;`)(
    github,
    (s, t) => String(s ?? '').toLowerCase().includes(String(t).toLowerCase()),
    (f, ...a) => f.replace(/\{(\d+)\}/g, (_m, i) => a[i]),
  );
}

function evalCond(text, github) {
  const body = text.replace(/^\$\{\{\s*|\s*\}\}$/g, '');
  return Function('github', 'contains', `return Boolean(${body});`)(
    github,
    (s, t) => String(s ?? '').toLowerCase().includes(String(t).toLowerCase()),
  );
}

function hasPullRequestTarget(wf) {
  const on = wf?.on;
  if (typeof on === 'string') return on === 'pull_request_target';
  if (Array.isArray(on)) return on.includes('pull_request_target');
  return Boolean(on && typeof on === 'object' && Object.hasOwn(on, 'pull_request_target'));
}

function collectStrings(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const item of value) collectStrings(item, out);
  else if (value && typeof value === 'object') for (const v of Object.values(value)) collectStrings(v, out);
  return out;
}

const HEAD_REF_PATTERN = /github\.event\.pull_request\.head\b|pull_request\.head\b|\bhead\.(?:sha|ref|repo)\b|\bgithub\.head_ref\b/i;

describe('REQ-GNATIVE-1: native sdlc / grant-valid job in self-gate.yml', () => {
  it('REQ-GNATIVE-1 applies workflow patch cleanly and defines unconditional native sdlc / grant-valid job', () => {
    const dir = getPatchedWorkflowRoot();
    const selfGate = parseYamlFile(join(dir, '.github/workflows/self-gate.yml'));

    expect(Object.keys(selfGate.on)).toEqual(['pull_request']);
    expect(selfGate.on.pull_request.types).toEqual(['opened', 'synchronize', 'reopened', 'edited']);
    expect(selfGate.permissions).toEqual({
      contents: 'read',
      packages: 'read',
      'pull-requests': 'read',
    });

    const job = selfGate.jobs?.['grant-valid'];
    expect(job, 'self-gate.yml must define jobs.grant-valid').toBeTruthy();
    expect(job.name).toBe('sdlc / grant-valid');
    expect(job.if).toBeUndefined();
    expect(job.needs).toBeUndefined();
    expect(job['continue-on-error']).toBeUndefined();
    expect(job.permissions).toEqual({
      contents: 'read',
      packages: 'read',
      'pull-requests': 'read',
    });
    expect(job.container?.image).toBe(expectedImage());
    expect(Array.isArray(job.steps) && job.steps.length >= 1).toBe(true);
    expect(job.steps.every(step => !step.uses)).toBe(true);

    const run = job.steps.map(s => s.run ?? '').join('\n');
    expect(run).toContain("'/opt/agent-tools/bin/grant-valid.mjs'");
    expect(run).toContain('evaluatePasskeyGrant');
    expect(run).toContain('touchedExceptionPaths');
    expect(run).toContain('evaluateExceptionGrant');
    expect(run).toContain('classifyEnrollment');
    expect(run).toContain('checkContractGateEnrolled');
    expect(run).not.toMatch(/check-runs|checkPullRequest|actions\/checkout|\bnpm\s/);
  });

  it('REQ-GNATIVE-1 self-gate.yml concurrency never cancels the grant job on edited, reopened, or reruns', () => {
    const dir = getPatchedWorkflowRoot();
    const selfGate = parseYamlFile(join(dir, '.github/workflows/self-gate.yml'));
    const cancel = selfGate.concurrency?.['cancel-in-progress'];
    expect(typeof cancel).toBe('string');

    expect(evalCond(cancel, { event: { action: 'synchronize' }, run_attempt: 1 })).toBe(true);
    expect(evalCond(cancel, { event: { action: 'synchronize' }, run_attempt: 2 })).toBe(false);
    expect(evalCond(cancel, { event: { action: 'edited' }, run_attempt: 1 })).toBe(false);
    expect(evalCond(cancel, { event: { action: 'reopened' }, run_attempt: 1 })).toBe(false);
    expect(evalCond(cancel, { event: { action: 'opened' }, run_attempt: 1 })).toBe(false);
  });
});

describe('REQ-GNATIVE-2: rerun-only grant-valid.yml', () => {
  it('REQ-GNATIVE-2 retires POST /check-runs and configures rerun-only triggers, permissions, and image pin', () => {
    const dir = getPatchedWorkflowRoot();
    const wf = parseYamlFile(join(dir, '.github/workflows/grant-valid.yml'));

    expect(Object.keys(wf.on).sort()).toEqual(['issue_comment', 'schedule', 'workflow_dispatch', 'workflow_run']);
    expect(wf.on.issue_comment.types).toEqual(['created', 'edited', 'deleted']);
    expect(wf.on.workflow_run.types).toEqual(['completed']);
    expect(wf.on.workflow_run.workflows).toEqual(['sdlc', 'SDLC contract gate']);
    expect(wf.on.schedule).toEqual([{ cron: '*/5 * * * *' }]);

    expect(wf.permissions).toEqual({
      contents: 'read',
      packages: 'read',
      'pull-requests': 'read',
      actions: 'write',
    });
    expect(wf.permissions.checks).toBeUndefined();

    const job = wf.jobs?.recheck;
    expect(job, 'grant-valid.yml must define jobs.recheck').toBeTruthy();
    expect(job.container?.image).toBe(expectedImage());
    expect(job.steps.every(step => !step.uses)).toBe(true);

    const run = job.steps.map(s => s.run ?? '').join('\n');
    expect(run).toContain('/actions/jobs/');
    expect(run).toContain('/rerun');
    expect(run).not.toMatch(/check-runs|checkPullRequest|comment\.body|\$\{\{.*github\.event/);
  });

  it('REQ-GNATIVE-2 uses per-PR concurrency (cancel-in-progress: false) and safe issue_comment / workflow_run filters', () => {
    const dir = getPatchedWorkflowRoot();
    const wf = parseYamlFile(join(dir, '.github/workflows/grant-valid.yml'));
    const groupExpr = wf.concurrency?.group;
    const jobIf = wf.jobs?.recheck?.if;

    expect(wf.concurrency?.['cancel-in-progress']).toBe(false);
    expect(groupExpr).toContain('github.event.issue.number');
    expect(jobIf).toContain('run_attempt == 1');
    expect(jobIf).toContain('sdlc-grant-v2 ');
    expect(jobIf).toContain('sdlc-grant-exception-v1 ');

    const mkComment = (number, body, action = 'created', from = '', run_id = 100 + number, pr = {}) => ({
      event_name: 'issue_comment',
      run_id,
      event: { action, issue: { number, pull_request: pr }, comment: { body }, changes: { body: { from } } },
    });

    // Distinct PRs get distinct concurrency groups
    const g1 = evalExpr(groupExpr, mkComment(10, '<!-- sdlc-grant-v2 abc -->'));
    const g2 = evalExpr(groupExpr, mkComment(11, '<!-- sdlc-grant-v2 def -->'));
    const gExc = evalExpr(groupExpr, mkComment(12, '<!-- sdlc-grant-exception-v1 xyz -->'));
    const gSkip = evalExpr(groupExpr, mkComment(10, 'ordinary comment', 'created', '', 999));
    const gSweep = evalExpr(groupExpr, { event_name: 'schedule', run_id: 500, event: {} });

    expect(new Set([g1, g2, gExc, gSkip, gSweep]).size).toBe(5);
    expect(evalCond(jobIf, mkComment(10, '<!-- sdlc-grant-v2 abc -->'))).toBe(true);
    expect(evalCond(jobIf, mkComment(10, '<!-- sdlc-grant-exception-v1 xyz -->'))).toBe(true);
    expect(evalCond(jobIf, mkComment(10, 'removed', 'edited', '<!-- sdlc-grant-v2 abc -->'))).toBe(true);
    expect(evalCond(jobIf, mkComment(10, 'ordinary comment'))).toBe(false);
    expect(evalCond(jobIf, mkComment(10, '<!-- sdlc-grant-v2 abc -->', 'created', '', 101, null))).toBe(false);
    expect(evalCond(jobIf, { event_name: 'workflow_run', event: { workflow_run: { run_attempt: 1 } } })).toBe(true);
    expect(evalCond(jobIf, { event_name: 'workflow_run', event: { workflow_run: { run_attempt: 2 } } })).toBe(false);
  });
});

describe('REQ-GNATIVE-3: single producer and pull_request_target policy', () => {
  it('REQ-GNATIVE-3 ensures zero checks: write workflows, one sdlc / grant-valid producer, and strict pull_request_target policy', () => {
    const dir = getPatchedWorkflowRoot();
    const wfDir = join(dir, '.github/workflows');
    const files = readdirSync(wfDir).filter(f => /\.(ya?ml)$/.test(f));
    expect(files.length).toBeGreaterThan(0);

    const producers = [];
    for (const file of files) {
      const wf = parseYamlFile(join(wfDir, file));
      expect(wf.permissions?.checks, `${file} must not request checks: write`).not.toBe('write');
      for (const [id, job] of Object.entries(wf.jobs ?? {})) {
        expect(job?.permissions?.checks, `${file}:${id} must not request checks: write`).not.toBe('write');
        if (job?.name === 'sdlc / grant-valid') producers.push(`${file}:${id}`);
        for (const step of job?.steps ?? []) {
          expect(step.run ?? '', `${file}:${id} must not run legacy grant-valid CLI`).not.toMatch(/node bin\/grant-valid\.mjs/);
        }
      }
      if (hasPullRequestTarget(wf)) {
        expect(file, `${file} must not use pull_request_target`).toBe('contract-gate.yml');
        for (const [id, job] of Object.entries(wf.jobs ?? {})) {
          for (const step of job?.steps ?? []) {
            if (String(step.uses ?? '').toLowerCase().startsWith('actions/checkout')) {
              expect(step.with?.ref, `${file}:${id} checkout must pin github.sha`).toBe('${{ github.sha }}');
              expect(step.with?.['persist-credentials']).toBe(false);
            }
            for (const text of collectStrings([step.run, step.env, step.with, step.if])) {
              expect(text, `${file}:${id} must not reference PR head`).not.toMatch(HEAD_REF_PATTERN);
            }
          }
        }
      }
    }
    expect(producers).toEqual(['self-gate.yml:grant-valid']);
  });
});

describe('REQ-GNATIVE-4: admin patch bundle README and rollout/rollback docs', () => {
  it('REQ-GNATIVE-4 provides patches/grant-native/README.md with apply, rollback, stuck-PR migration, and throwaway PR acceptance', () => {
    expect(existsSync(README_PATH), `Missing ${README_PATH}`).toBe(true);
    const readme = readFileSync(README_PATH, 'utf8');
    expect(readme).toContain('agent-tools-workflows.patch');
    expect(readme).toContain('bin-merge-pr.patch');
    expect(readme).toContain('git apply --check');
    expect(readme).toContain('git apply');
    expect(readme).toMatch(/rollback|revert/i);
    expect(readme).toMatch(/close.*reopen|reopen/i);
    expect(readme).toMatch(/throwaway/i);
    expect(readme).toContain('CLEAN');
  });
});
