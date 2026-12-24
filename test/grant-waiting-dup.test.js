import { execFileSync, spawnSync } from 'node:child_process';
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
    // JAM-394 dual-mode: before the native grant job lands, self-gate.yml must not define it;
    // after landing it must be unconditional (never skipped on edited/reopened) and the
    // concurrency policy must still only cancel on a brand-new head (synchronize, attempt 1).
    const nativeGrantJob = selfGate.jobs['grant-valid'];
    if (nativeGrantJob) {
      expect(nativeGrantJob.name).toBe('sdlc / grant-valid');
      expect(nativeGrantJob.if).toBeUndefined();
    } else {
      expect(selfGate.jobs['grant-valid']).toBeUndefined();
    }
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

  it('executes pr-artifacts.yml body-guard script on prose-only vs attest/Ticket/proof edits (Finding #13)', () => {
    const dir = getPatchedDir();
    const wf = parseDocument(readFileSync(join(dir, '.github/workflows/pr-artifacts.yml'), 'utf8')).toJS();
    const script = wf.jobs.publish.steps[0].run.match(/<<'JS'\n([\s\S]*)\nJS/)[1];
    const tmp = mkdtempSync(join(tmpdir(), 'gw-bg-'));
    cleanups.push(tmp);
    const runGuard = event => {
      const evPath = join(tmp, 'event.json');
      const outPath = join(tmp, 'out.txt');
      writeFileSync(evPath, JSON.stringify(event));
      writeFileSync(outPath, '');
      const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
        env: { ...process.env, GITHUB_EVENT_PATH: evPath, GITHUB_OUTPUT: outPath },
        encoding: 'utf8',
      });
      expect(r.status, r.stderr).toBe(0);
      return readFileSync(outPath, 'utf8').trim();
    };
    const base = '## Summary\nOld\n\nTicket: [JAM-373]\nhttps://github.com/x/y/blob/sdlc-proofs/1/a.json\n<!-- sdlc:attest abc -->';
    expect(runGuard({ action: 'edited', changes: { body: { from: base } }, pull_request: { body: base.replace('Old', 'New') } })).toBe('run=false');
    expect(runGuard({ action: 'edited', changes: { body: { from: base } }, pull_request: { body: base.replace('JAM-373', 'JAM-374') } })).toBe('run=true');
    expect(runGuard({ action: 'edited', changes: { body: { from: base } }, pull_request: { body: base.replace('a.json', 'b.json') } })).toBe('run=true');
    expect(runGuard({ action: 'edited', changes: { body: { from: base } }, pull_request: { body: base.replace('abc', 'def') } })).toBe('run=true');
  });
});
