import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const DOC_PATH = join(REPO_ROOT, 'docs/pipeline-design.md');
const EXPECTED_SHA256 = '30d67b8ed25a880076a724cc67107b153fe8af74c3dc6212632a7bfcfe35b4da';

describe('REQ-D141-1: finalized docs/pipeline-design.md SHA-256', () => {
  it('REQ-D141-1 docs/pipeline-design.md matches finalized SHA-256 byte-for-byte', () => {
    expect(existsSync(DOC_PATH), `Missing ${DOC_PATH}`).toBe(true);
    const bytes = readFileSync(DOC_PATH);
    const actual = createHash('sha256').update(bytes).digest('hex');
    expect(actual).toBe(EXPECTED_SHA256);
  });
});

describe('REQ-D141-2: finalized OD-1..OD-6 content checks', () => {
  it('REQ-D141-2 docs/pipeline-design.md contains finalized OD-1..OD-6 5-role and planSha256 design', () => {
    expect(existsSync(DOC_PATH), `Missing ${DOC_PATH}`).toBe(true);
    const text = readFileSync(DOC_PATH, 'utf8');
    expect(text).toContain('OD-1');
    expect(text).toContain('OD-2');
    expect(text).toContain('OD-6');
    expect(text).toContain('planSha256');
    expect(text).toContain('fix-planner');
    expect(text).toContain('fix-builder');
    expect(text).toContain('REQ-PIPE-B5');
    // Must not retain the old draft planDoc field in sdlc-plan-record-v1
    expect(text).not.toContain('"planDoc"');
  });
});
