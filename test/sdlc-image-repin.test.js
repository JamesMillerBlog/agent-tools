import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseDocument } from 'yaml';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const OLD_DIGEST = 'sha256:7fec02c5f1429d3f4fe7c32715b42fc88b3fb920d36663d07ab5d6b8cfaebeda';
const OLD_PREFIX = '7fec02c5';
const IMAGE_PREFIX = 'ghcr.io/jamesmillerblog/agent-tools/sdlc@';
const DIGEST_RE = /^sha256:([a-f0-9]{64})$/;
const ALL_SAME_HEX_RE = /^([a-f0-9])\1{63}$/;

const PINNED_FILES = [
  'image.lock',
  '.github/workflows/gate.yml',
  '.github/workflows/grant-valid.yml',
  '.github/workflows/proof-replay.yml',
  '.github/workflows/self-gate.yml',
];

function assertValidRepinDigest(digest, label) {
  expect(typeof digest, `${label} must be a string`).toBe('string');
  const match = digest.match(DIGEST_RE);
  expect(match, `${label} must match sha256:<64 lowercase hex>`).not.toBeNull();
  const hex = match[1];
  expect(ALL_SAME_HEX_RE.test(hex), `${label} must not be an all-same-character placeholder`).toBe(false);
  expect(digest, `${label} must differ from the pre-PR-190 digest`).not.toBe(OLD_DIGEST);
  expect(hex.startsWith(OLD_PREFIX), `${label} must not carry the stale digest prefix`).toBe(false);
}

function readLockDigest() {
  const raw = readFileSync(join(REPO_ROOT, 'image.lock'), 'utf8');
  const match = raw.match(/^digest: (sha256:[a-f0-9]{64})\r?\n?$/);
  expect(match, 'image.lock must contain a single "digest: sha256:<64 hex>" line').not.toBeNull();
  return match[1];
}

function loadWorkflow(relPath) {
  const raw = readFileSync(join(REPO_ROOT, relPath), 'utf8');
  const doc = parseDocument(raw, { uniqueKeys: true });
  expect(doc.errors, `YAML parse errors in ${relPath}`).toEqual([]);
  return { raw, data: doc.toJS() };
}

describe('JAM-464: SDLC image repin structural verification', () => {
  it('REQ-REPIN-1: image.lock carries a valid non-repeating sha256 digest different from the pre-PR-190 pin', () => {
    const digest = readLockDigest();
    assertValidRepinDigest(digest, 'image.lock');
  });

  it('REQ-REPIN-2: all four workflow files pin the exact same digest as image.lock with zero stale references', () => {
    const digest = readLockDigest();
    assertValidRepinDigest(digest, 'image.lock');
    const expectedImage = `${IMAGE_PREFIX}${digest}`;

    const gate = loadWorkflow('.github/workflows/gate.yml');
    expect(gate.data?.jobs?.gate?.container?.image).toBe(expectedImage);

    const grantValid = loadWorkflow('.github/workflows/grant-valid.yml');
    expect(grantValid.data?.jobs?.recheck?.container?.image).toBe(expectedImage);

    const selfGate = loadWorkflow('.github/workflows/self-gate.yml');
    expect(selfGate.data?.jobs?.['grant-valid']?.container?.image).toBe(expectedImage);

    const proofReplay = loadWorkflow('.github/workflows/proof-replay.yml');
    const replaySteps = proofReplay.data?.jobs?.replay?.steps ?? [];
    const pullStep = replaySteps.find((s) => s?.name === 'Pull pinned sdlc image by digest');
    const runStep = replaySteps.find((s) => s?.id === 'run_replay');
    expect(pullStep, 'proof-replay.yml pull step must exist').toBeDefined();
    expect(runStep, 'proof-replay.yml run_replay step must exist').toBeDefined();
    expect(pullStep.env?.SDLC_PROOF_IMAGE).toBe(digest);
    expect(runStep.env?.SDLC_PROOF_IMAGE).toBe(digest);

    const proofImageMatches = [...proofReplay.raw.matchAll(/SDLC_PROOF_IMAGE:\s*'?(sha256:[a-f0-9]+)'?/g)];
    expect(proofImageMatches.length, 'proof-replay.yml must have exactly 2 SDLC_PROOF_IMAGE pins').toBe(2);
    for (const m of proofImageMatches) {
      expect(m[1]).toBe(digest);
    }

    for (const relPath of PINNED_FILES) {
      const raw = readFileSync(join(REPO_ROOT, relPath), 'utf8');
      expect(raw, `${relPath} must not contain the stale digest`).not.toContain(OLD_DIGEST);
      expect(raw, `${relPath} must not contain the stale digest prefix`).not.toContain(OLD_PREFIX);

      const imagePins = [...raw.matchAll(/ghcr\.io\/jamesmillerblog\/agent-tools\/sdlc@(sha256:[a-f0-9]+)/g)];
      for (const m of imagePins) {
        expect(m[1], `mismatched container image pin in ${relPath}`).toBe(digest);
      }
    }
  });

  it('REQ-REPIN-3: workflow structure and security invariants are preserved with no placeholder tokens', () => {
    const gate = loadWorkflow('.github/workflows/gate.yml');
    expect(gate.data?.on?.workflow_call).toBeDefined();
    expect(gate.data?.permissions?.['pull-requests']).toBe('read');
    const gateSteps = gate.data?.jobs?.gate?.steps ?? [];
    expect(gateSteps.some((s) => typeof s?.run === 'string' && s.run.includes('sdlc ci gate'))).toBe(true);

    const grantValid = loadWorkflow('.github/workflows/grant-valid.yml');
    expect(grantValid.data?.permissions?.checks).toBeUndefined();
    expect(grantValid.data?.permissions?.actions).toBe('write');
    const recheckRun = grantValid.data?.jobs?.recheck?.steps?.[0]?.run ?? '';
    expect(recheckRun).toContain('tryContractAsGrant');
    expect(recheckRun).toContain('enforceRestrictedGrant');

    const selfGate = loadWorkflow('.github/workflows/self-gate.yml');
    expect(selfGate.data?.jobs?.sdlc?.uses).toBe('./.github/workflows/gate.yml');
    expect(selfGate.data?.jobs?.['grant-valid']?.name).toBe('sdlc / grant-valid');
    const selfGrantRun = selfGate.data?.jobs?.['grant-valid']?.steps?.[0]?.run ?? '';
    expect(selfGrantRun).toContain('tryContractAsGrant');
    expect(selfGrantRun).toContain('enforceRestrictedGrant');

    const proofReplay = loadWorkflow('.github/workflows/proof-replay.yml');
    expect(Object.keys(proofReplay.data?.on ?? {})).toEqual(['workflow_run']);
    for (const [perm, level] of Object.entries(proofReplay.data?.permissions ?? {})) {
      expect(level, `proof-replay.yml permission ${perm} must remain read-only`).toBe('read');
    }
    const runStep = (proofReplay.data?.jobs?.replay?.steps ?? []).find((s) => s?.id === 'run_replay');
    expect(runStep?.run).toContain('--image "$SDLC_PROOF_IMAGE"');

    for (const relPath of PINNED_FILES) {
      const raw = readFileSync(join(REPO_ROOT, relPath), 'utf8');
      expect(raw, `${relPath} must not contain placeholder tokens`).not.toMatch(/\b(?:PLACEHOLDER|REPLACE_ME|TBD)\b|<digest>/i);
    }
  });
});
