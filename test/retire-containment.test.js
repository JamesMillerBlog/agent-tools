// @ts-check
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'

const ROOT = resolve(import.meta.dirname, '..')
const PATCH = join(ROOT, 'patches/retire-containment/agent-tools.patch')

const REMOVED_PATHS = [
  '.github/workflows/requires-recheck.yml',
  '.github/workflows/self-requires-recheck.yml',
  'patches/cp5/requires-recheck.yml.txt',
  'patches/cp5/self-requires-recheck.yml.txt',
  'src/lib/requires.js',
  'src/lib/proof.js',
  'test/requires.test.js',
]

function isLanded() {
  return !existsSync(join(ROOT, '.github/workflows/requires-recheck.yml'))
    && !existsSync(join(ROOT, 'src/lib/requires.js'))
}

describe('retire-containment admin patch (JAM-350 follow-up)', () => {
  it('applies cleanly before landing or matches the landed state afterwards', async () => {
    if (isLanded()) {
      for (const rel of REMOVED_PATHS) {
        expect(existsSync(join(ROOT, rel)), `${rel} should be removed`).toBe(false)
      }
      const ci = await readFile(join(ROOT, 'src/commands/ci.js'), 'utf8')
      expect(ci).not.toContain('requiresChecks')
      expect(ci).not.toContain('evaluateRequires')
      expect(ci).not.toContain('parseRequires')
      expect(ci).not.toContain('../lib/requires.js')

      const proofCmd = await readFile(join(ROOT, 'src/commands/proof.js'), 'utf8')
      expect(proofCmd).not.toContain('verifyContainment')
      expect(proofCmd).not.toContain('../lib/proof.js')

      const cli = await readFile(join(ROOT, 'src/cli.js'), 'utf8')
      expect(cli).not.toContain('verify containment')

      const help = await readFile(join(ROOT, 'test/golden/help-s0.txt'), 'utf8')
      expect(help).not.toContain('verify containment')
      return
    }

    const scratch = await mkdtemp(join(tmpdir(), 'retire-containment-'))
    const repo = join(scratch, 'repo')
    try {
      execFileSync('git', ['clone', '--quiet', '--no-hardlinks', ROOT, repo])
      execFileSync('git', ['apply', '--check', PATCH], { cwd: repo })
      execFileSync('git', ['apply', PATCH], { cwd: repo })

      for (const rel of REMOVED_PATHS) {
        expect(existsSync(join(repo, rel)), `${rel} should be removed by patch`).toBe(false)
      }
      const ci = await readFile(join(repo, 'src/commands/ci.js'), 'utf8')
      expect(ci).not.toContain('requiresChecks')
      expect(ci).not.toContain('../lib/requires.js')

      const proofCmd = await readFile(join(repo, 'src/commands/proof.js'), 'utf8')
      expect(proofCmd).not.toContain('verifyContainment')
      expect(proofCmd).not.toContain('../lib/proof.js')

      const cli = await readFile(join(repo, 'src/cli.js'), 'utf8')
      expect(cli).not.toContain('verify containment')

      const help = await readFile(join(repo, 'test/golden/help-s0.txt'), 'utf8')
      expect(help).not.toContain('verify containment')

      const ciTest = await readFile(join(repo, 'test/ci.test.js'), 'utf8')
      expect(ciTest).not.toMatch(/name === 'requires'\)\)\.toMatchObject/)
    } finally {
      await rm(scratch, { recursive: true, force: true })
    }
  })
})
