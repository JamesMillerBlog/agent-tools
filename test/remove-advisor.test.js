// @ts-check
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = resolve(import.meta.dirname, '..')

const ALLOWLIST = new Set([
  'test/remove-advisor.test.js',
  // Failing-first test output captured before removing the advisor wording in SKILL.md.
  'proofs/jam-372-remove-advisor-failing-first.txt',
])

const FORBIDDEN_PATTERNS = [
  { label: 'pi-advisor-flow', regex: /pi-advisor-flow/i },
  { label: 'rpiv-advisor', regex: /rpiv-advisor/i },
  { label: 'advisorModel', regex: /advisorModel/i },
  { label: 'advisor model', regex: /advisor model/i },
  { label: 'advisor tool', regex: /advisor tool/i },
]

/** @returns {string[]} */
function listTrackedFiles() {
  const out = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' })
  return out.split('\0').filter(Boolean)
}

describe('no advisor-model references in agent-tools (JAM-372)', () => {
  it('contains none of the forbidden advisor strings in tracked files outside the allowlist', () => {
    /** @type {string[]} */
    const hits = []
    for (const rel of listTrackedFiles()) {
      if (ALLOWLIST.has(rel)) continue
      const full = join(ROOT, rel)
      if (!existsSync(full)) continue
      const buf = readFileSync(full)
      if (buf.includes(0)) continue
      const lines = buf.toString('utf8').split(/\r?\n/)
      for (let i = 0; i < lines.length; i++) {
        for (const { label, regex } of FORBIDDEN_PATTERNS) {
          if (regex.test(lines[i])) {
            hits.push(`${rel}:${i + 1} (${label})`)
          }
        }
      }
    }
    expect(hits, `unexpected advisor references:\n${hits.join('\n')}`).toEqual([])
  })

  it('documents that review-agent-pr gets second opinions only from a reviewer worker', () => {
    const skill = readFileSync(join(ROOT, 'skills/worker/review-agent-pr/SKILL.md'), 'utf8')
    expect(skill).toMatch(/reviewer worker \(a fresh, separate, read-only worker\)/i)
  })
})
