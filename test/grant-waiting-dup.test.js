import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { parseDocument } from 'yaml';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const WF_PATCH_PATH = join(REPO_ROOT, 'patches/grant-waiting/agent-tools-workflows.patch');

const cleanups = [];
afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

function getPatchedDir() {
  const live = readFileSync(join(REPO_ROOT, 'bin/grant-valid.mjs'), 'utf8');
  const alreadyLanded = live.includes('Waiting for grant') && live.includes('verifyExceptionGrant');
  if (alreadyLanded) return REPO_ROOT;
  const dir = mkdtempSync(join(tmpdir(), 'gw-dup-'));
  cleanups.push(dir);
  for (const d of ['.github']) {
    if (existsSync(join(REPO_ROOT, d))) cpSync(join(REPO_ROOT, d), join(dir, d), { recursive: true });
  }
  execFileSync('git', ['init', '-q'], { cwd: dir });
  if (process.env.GW_UNPATCHED !== '1') {
    execFileSync('git', ['apply', WF_PATCH_PATH], { cwd: dir });
  }
  return dir;
}

describe('REQ-GVD-1: edited event duplicate-run guard without skipping/cancelling required checks', () => {
  it('self-gate.yml never skips or cancels required checks sdlc / gate or sdlc / grant-valid on edited', () => {
    const dir = getPatchedDir();
    const selfGate = parseDocument(readFileSync(join(dir, '.github/workflows/self-gate.yml'), 'utf8')).toJS();
    expect(selfGate.concurrency['cancel-in-progress']).toContain("github.event.action == 'synchronize'");
    expect(selfGate.jobs.sdlc.if).toBeUndefined();
    expect(selfGate.jobs['grant-valid']).toBeUndefined();
  });

  it('pr-artifacts.yml guards edited events so non-body edits are skipped and body edits check attest/Ticket/proof links', () => {
    const dir = getPatchedDir();
    const wf = parseDocument(readFileSync(join(dir, '.github/workflows/pr-artifacts.yml'), 'utf8')).toJS();
    const publish = wf.jobs.publish;
    expect(publish.if).toContain("github.event.action != 'edited'");
    expect(publish.if).toContain('github.event.changes.body.from != null');

    const guardStep = publish.steps[0];
    expect(guardStep.name).toMatch(/body fields/i);
    expect(guardStep.run).toContain('sdlc:attest');
    expect(guardStep.run).toContain('Ticket:');
    expect(guardStep.run).toContain('sdlc-proofs');

    const subsequentSteps = publish.steps.slice(1);
    expect(subsequentSteps.length).toBeGreaterThan(0);
    for (const step of subsequentSteps) {
      expect(step.if).toContain("steps.body-guard.outputs.run == 'true'");
    }
  });

  it('grant-valid.yml does not skip edited comments that add, edit, or remove grant lines', () => {
    const dir = getPatchedDir();
    const wf = parseDocument(readFileSync(join(dir, '.github/workflows/grant-valid.yml'), 'utf8')).toJS();
    expect(wf.jobs.recheck.if).toContain("github.event.action == 'edited'");
    expect(wf.jobs.recheck.if).toContain('github.event.changes.body.from');
    expect(wf.jobs.recheck.if).toContain('sdlc-grant-v2 ');
    expect(wf.jobs.recheck.if).toContain('sdlc-grant-exception-v1 ');
  });
});
