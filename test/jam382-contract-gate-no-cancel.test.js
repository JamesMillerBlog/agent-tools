// @ts-check
// JAM-382: contract-gate.yml must cancel only superseded-head runs. Cancelling a
// same-head run (the body-edit re-run) poisons the oldest check suite for the
// head, and GitHub then keeps a granted, fully green PR BLOCKED (PRs 135/136/138).
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseDocument } from 'yaml';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(import.meta.dirname, '..');
const LANDED = join(ROOT, '.github/workflows/contract-gate.yml');
const CANDIDATES = [['agent-tools', LANDED]];
// Repo convention for PR workflows (test.yml, pr-artifacts.yml, self-gate.yml):
// cancel only when a synchronize push supersedes the old head, never on edits.
const CONDITIONAL_CANCEL = "${{ github.event.action == 'synchronize' && github.run_attempt == 1 }}";

/** @param {string} text */
function parseYaml(text) {
  const doc = parseDocument(text, { uniqueKeys: true });
  expect(doc.errors).toEqual([]);
  return doc.toJS();
}
/** @param {any} wf */
function pullRequestTarget(wf) {
  const on = wf.on ?? wf.true; // YAML `on` may parse as boolean true
  const triggers = on && typeof on === 'object' ? on : {};
  return triggers.pull_request_target;
}

describe('JAM-382 contract-gate.yml', () => {
  for (const [label, path] of CANDIDATES) {
    const wf = parseYaml(readFileSync(path, 'utf8'));

    it(`${label}: cancels only superseded-head runs, never same-head re-triggers`, () => {
      expect(wf.concurrency?.['cancel-in-progress']).toBe(CONDITIONAL_CANCEL);
    });

    it(`${label}: keeps the per-PR concurrency group`, () => {
      expect(String(wf.concurrency?.group ?? '')).toContain('contract-gate-${{ github.event.pull_request.number }}');
    });

    it(`${label}: keeps the pull_request_target trigger and event types (edited stays)`, () => {
      const trigger = pullRequestTarget(wf);
      expect(trigger).toBeDefined();
      expect(trigger.types).toEqual(['opened', 'synchronize', 'reopened', 'edited']);
    });

    it(`${label}: keeps the three gate jobs and their guards unchanged`, () => {
      expect(Object.keys(wf.jobs ?? {})).toEqual(['classify', 'contract-gate-enrolled', 'contract-gate-not-enrolled']);
      const raw = readFileSync(path, 'utf8');
      // The gate must still refuse non-default-branch bases and never check out PR head code.
      expect(raw).toContain("pull_request_target");
      expect(raw).not.toMatch(/ref:\s*\$\{\{ github\.event\.pull_request\.head/);
      if (label === 'agent-tools') expect(raw).toContain('ref: ${{ github.sha }}');
      if (label === 'blog') {
        expect(raw).toContain('repository: JamesMillerBlog/agent-tools');
        expect(raw).toContain('ref: c23cbef936280016c82dad25f3b2d6f5003190dc');
      }
    });
  }
});

describe('landed .github/workflows/contract-gate.yml', () => {
  const wf = parseYaml(readFileSync(LANDED, 'utf8'));

  it('does not cancel same-head gate runs (no oldest-suite poisoning)', () => {
    expect(wf.concurrency?.['cancel-in-progress']).toBe(CONDITIONAL_CANCEL);
  });

  it('still keeps the edited re-verification trigger and per-PR group', () => {
    expect(pullRequestTarget(wf)?.types).toContain('edited');
    expect(String(wf.concurrency?.group ?? '')).toContain('contract-gate-${{ github.event.pull_request.number }}');
  });
});
