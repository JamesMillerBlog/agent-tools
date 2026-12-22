// @ts-check
import { describe, expect, it } from 'vitest';
import { checkLockfilePolicy, isCodeStandardsEnabled } from '../src/lib/lockfile-policy.js';

describe('package-lock.json change policy', () => {
  it('passes when no lockfile changed', () => {
    expect(checkLockfilePolicy([])).toEqual({ ok: true, violations: [] });
    expect(checkLockfilePolicy(['src/foo.js', 'docs/readme.md'])).toEqual({
      ok: true,
      violations: [],
    });
  });

  it('passes when package.json changes without package-lock.json', () => {
    expect(checkLockfilePolicy(['package.json'])).toEqual({
      ok: true,
      violations: [],
    });
  });

  it('passes when package-lock.json changes with matching package.json', () => {
    expect(checkLockfilePolicy(['package.json', 'package-lock.json'])).toEqual({
      ok: true,
      violations: [],
    });
  });

  it('fails when root package-lock.json changes without package.json', () => {
    const result = checkLockfilePolicy(['package-lock.json', 'src/foo.js']);
    expect(result.ok).toBe(false);
    expect(result.violations).toHaveLength(1);
    expect(result.violations[0].lockfile).toBe('package-lock.json');
    expect(result.violations[0].expectedPackageJson).toBe('package.json');
  });

  it('requires same-directory package.json for nested lockfiles', () => {
    const wrongDir = checkLockfilePolicy(['package.json', 'sub/package-lock.json']);
    expect(wrongDir.ok).toBe(false);
    expect(wrongDir.violations).toHaveLength(1);
    expect(wrongDir.violations[0].lockfile).toBe('sub/package-lock.json');
    expect(wrongDir.violations[0].expectedPackageJson).toBe('sub/package.json');

    const rightDir = checkLockfilePolicy(['sub/package.json', 'sub/package-lock.json']);
    expect(rightDir).toEqual({ ok: true, violations: [] });
  });

  it('normalizes backslashes and leading ./ prefixes', () => {
    expect(checkLockfilePolicy(['./package.json', './package-lock.json'])).toEqual({
      ok: true,
      violations: [],
    });
    expect(checkLockfilePolicy(['sub\\package.json', 'sub/package-lock.json'])).toEqual({
      ok: true,
      violations: [],
    });
  });
});

describe('code standards opt-in marker (.sdlc/code-standards)', () => {
  it('defaults to off when missing, empty, or invalid', () => {
    expect(isCodeStandardsEnabled(null)).toBe(false);
    expect(isCodeStandardsEnabled(undefined)).toBe(false);
    expect(isCodeStandardsEnabled('')).toBe(false);
    expect(isCodeStandardsEnabled('not-json')).toBe(false);
    expect(isCodeStandardsEnabled('{}')).toBe(false);
    expect(isCodeStandardsEnabled('{"enabled": false}')).toBe(false);
    expect(isCodeStandardsEnabled('{"enabled": "true"}')).toBe(false);
    expect(isCodeStandardsEnabled('[]')).toBe(false);
  });

  it('enables only when JSON has strict boolean enabled: true', () => {
    expect(isCodeStandardsEnabled('{"enabled": true}\n')).toBe(true);
    expect(isCodeStandardsEnabled('  { "enabled": true }  ')).toBe(true);
  });
});
