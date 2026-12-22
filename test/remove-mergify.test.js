// @ts-check
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { parseProtectedPaths } from '../src/commands/ci.js'

const ROOT = resolve(import.meta.dirname, '..')
const PATCH_DIR = join(ROOT, 'patches/remove-mergify')
const PATCH = join(PATCH_DIR, 'agent-tools.patch')
const README = join(PATCH_DIR, 'README.md')

const KEPT_PROTECTED_ENTRIES = [
  '.github/workflows/**',
  '.github/CODEOWNERS',
  '.sdlc/**',
  'orca.yaml',
  'bin/grant-valid.mjs',
  'patches/cp2/**',
  '.github/workflows/grant-valid.yml',
  'patches/cp2b/**',
  'src/commands/ci.js',
  'src/lib/protected.js',
  'src/lib/attest.js',
  'rules/attest-ca.pub',
  'image.lock',
  'patches/cp5/**',
]

const REMOVED_DOCS_AND_BUNDLES = [
  'docs/merge-queue.md',
  'patches/merge-queue',
  'test/merge-queue.test.js',
  'test/fixtures/merge-queue',
]

const ACTIVE_SCAN_DIRS = ['bin', 'src', 'docs', 'test', '.github']
const HISTORICAL_EXCLUDES = new Set([
  'docs/pr-blocked-investigation.md',
  'docs/proofs/computer-bridge-supervisor.md',
  'test/remove-mergify.test.js',
])
const REF_PATTERN = /mergify|queue-bypass|queue_bypass|merge-queue/i

/** @param {string} dir @param {string[]} [out] */
function walk(dir, out = []) {
  if (!existsSync(dir)) return out
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) walk(full, out)
    else out.push(full)
  }
  return out
}

function isLanded() {
  return !existsSync(join(ROOT, '.mergify.yml'))
}

/** @param {string} repoDir */
function assertProtectedPathsAfterRemoval(repoDir) {
  const entries = parseProtectedPaths(readFileSync(join(repoDir, '.sdlc/protected-paths'), 'utf8'))
  expect(entries).not.toContain('.mergify.yml')
  for (const kept of KEPT_PROTECTED_ENTRIES) {
    expect(entries, `expected protected entry ${kept} to remain`).toContain(kept)
  }
}

/** @param {string} repoDir */
function assertPatchedTree(repoDir) {
  expect(existsSync(join(repoDir, '.mergify.yml')), '.mergify.yml must be removed').toBe(false)
  assertProtectedPathsAfterRemoval(repoDir)
  // patches/ts-gate-s2/01-protected-paths.patch must still apply cleanly after .mergify.yml is removed.
  const tsGatePatch = join(repoDir, 'patches/ts-gate-s2/01-protected-paths.patch')
  expect(readFileSync(tsGatePatch, 'utf8')).not.toContain('.mergify.yml')
  execFileSync('git', ['apply', '--check', tsGatePatch], { cwd: repoDir })
}

describe('remove-mergify admin patch and cleanup (JAM-365)', () => {
  it('ships a README documenting apply order and rollback', () => {
    expect(existsSync(README)).toBe(true)
    const readme = readFileSync(README, 'utf8')
    expect(readme).toContain('agent-tools.patch')
    expect(readme).toContain('git apply --check')
    expect(readme).toContain('Rollback')
    expect(readme).toContain('patches/ts-gate-s2/01-protected-paths.patch')
  })

  it('removes Mergify docs, patch bundle, and stale tests from the normal tree', () => {
    for (const rel of REMOVED_DOCS_AND_BUNDLES) {
      expect(existsSync(join(ROOT, rel)), `${rel} should be removed`).toBe(false)
    }
  })

  it('leaves no active reference to mergify or queue-bypass outside patches/remove-mergify', () => {
    /** @type {string[]} */
    const hits = []
    for (const dir of ACTIVE_SCAN_DIRS) {
      for (const file of walk(join(ROOT, dir))) {
        const rel = relative(ROOT, file)
        if (HISTORICAL_EXCLUDES.has(rel)) continue
        const text = readFileSync(file, 'utf8')
        if (REF_PATTERN.test(text)) hits.push(rel)
      }
    }
    expect(hits, `unexpected references: ${hits.join(', ')}`).toEqual([])
  })

  it('applies cleanly before landing or matches the landed state afterwards', () => {
    if (isLanded()) {
      assertPatchedTree(ROOT)
      return
    }
    expect(existsSync(PATCH)).toBe(true)
    const scratch = mkdtempSync(join(tmpdir(), 'remove-mergify-'))
    const repo = join(scratch, 'repo')
    try {
      execFileSync('git', ['clone', '--quiet', '--no-hardlinks', ROOT, repo])
      execFileSync('git', ['apply', '--check', PATCH], { cwd: repo })
      execFileSync('git', ['apply', PATCH], { cwd: repo })
      assertPatchedTree(repo)
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  })
})
