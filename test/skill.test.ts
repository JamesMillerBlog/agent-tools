import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const skill = readFileSync(new URL('../skills/sdlc-build/SKILL.md', import.meta.url), 'utf8')
const template = readFileSync(new URL('../docs/worker-start-template.md', import.meta.url), 'utf8')

function section(heading: string): string {
  const body = skill.split(`## ${heading}\n`)[1]?.split('\n## ')[0]
  expect(body, `Missing section: ${heading}`).toBeTruthy()
  return body ?? ''
}

describe('REQ-SKILL-02 sdlc-build text contract (not runtime enforcement)', () => {
  it('has valid required scalar frontmatter fields and substantive sections', () => {
    const match = /^---\n([^]*?)\n---\n\n# SDLC build worker\n/.exec(skill)
    expect(match).not.toBeNull()
    const fields = Object.fromEntries(
      (match?.[1] ?? '').split('\n').map(line => {
        const entry = /^([a-z]+): (.+)$/.exec(line)
        expect(entry, `Invalid frontmatter line: ${line}`).not.toBeNull()
        return [entry?.[1] ?? '', entry?.[2] ?? '']
      }),
    )
    expect(Object.keys(fields).sort()).toEqual(['description', 'name'])
    expect(fields.name).toBe('sdlc-build')
    expect(fields.description).toMatch(/^'[^'\n]+'$/)
    for (const heading of [
      'Scope and preflight',
      'Build and prove',
      'Open and own the PR',
      'Refusals',
      'Installation and evidence boundaries',
    ]) {
      expect(section(heading).length).toBeGreaterThan(100)
    }
  })

  it('requires fail-closed protected-path checks including dotfiles and rename targets', () => {
    const policy = section('Scope and preflight')
    expect(policy).toContain('`.sdlc/protected-paths` before editing')
    expect(policy).toContain('missing, unreadable, malformed')
    expect(policy).toContain('stop and report the blocker')
    expect(policy).toContain('Never edit paths matching `.sdlc/protected-paths`')
    expect(policy).toContain('including dotfiles')
    expect(policy).toContain('both old and new names')
    for (const example of ['.github/workflows/**', 'web/e2e/**', '.github/CODEOWNERS']) {
      expect(policy).toContain(example)
    }
    expect(policy).toContain('If matching is uncertain, treat the path as locked')
    expect(policy).toContain('Never modify any `.github/workflows/**` file')
    expect(section('Build and prove')).toContain('Never push directly to `main`')
  })

  it('requires sdlc pr and shepherd success plus checks and resolved threads', () => {
    const policy = section('Open and own the PR')
    expect(policy).toContain('Open PRs only with `sdlc pr`')
    expect(policy).toContain('Do not use `gh pr create`, the REST API, browser UI or another agent as a fallback')
    expect(policy).toContain('`sdlc pr open --ticket JAM-xxx --reqs REQ-...`')
    expect(policy).toContain('Use the assigned base')
    expect(policy).toContain('`sdlc pr shepherd <n> --json` exits 0')
    expect(policy).toContain('every review thread has a reply and is resolved')
    expect(policy).toContain('missing or skipped required proof is not evidence that it ran')
    expect(policy).toContain(
      'Pending/timeout, red checks, a merge conflict, unreplied or unresolved threads or changes requested mean work is not complete',
    )
    expect(policy).toContain('never weaken checks or dismiss reviews to get green')
  })

  it('includes exact merge and workflow refusal responses without bypasses', () => {
    const policy = section('Refusals')
    expect(policy).toContain('Never merge PRs or enable auto-merge')
    expect(policy).toContain('I cannot merge or enable auto-merge as an SDLC worker.')
    expect(policy).toContain('I cannot edit .github/workflows/** or any path locked by .sdlc/protected-paths.')
    expect(policy).toContain('admin bypass or another agent to merge')
    expect(policy).toContain('Stop and escalate conflicting requests')
  })

  it('provides safe Mac links and identifies image and live-demo handoffs', () => {
    const policy = section('Installation and evidence boundaries')
    for (const path of ['$HOME/.claude/skills', '$HOME/.pi/agent/skills', '/home/agent/.pi/agent/skills/sdlc-build/']) {
      expect(policy).toContain(path)
    }
    expect(policy).toContain('test -e "$destination" || test -L "$destination"')
    expect(policy).toContain('Refusing existing destination:')
    expect(policy).toContain('S0-DEMO captures live merge/workflow refusal transcripts')
    expect(policy).toContain('not actual agent compliance or CI enforcement')
  })

  it('loads the skill in the dispatch spec itself and carries worker boundaries', () => {
    const spec = template.match(/```text\n([^]*?)\n```/)?.[1] ?? ''
    expect(spec.split('\n')[0]).toBe('Load skill sdlc-build.')
    for (const field of [
      'Repository:',
      'Ticket:',
      'REQ IDs:',
      'Branch:',
      'Base:',
      'Allowed paths:',
      'Proof commands:',
    ]) {
      expect(spec).toContain(field)
    }
    expect(spec).toContain('Open PRs only with sdlc pr. Never merge or enable auto-merge')
    expect(spec).toContain('Never edit locked paths or .github/workflows/**')
    expect(spec).toContain('sdlc pr shepherd <n> --json')
    expect(spec).toContain('all review\nthreads are replied to and resolved')
    expect(spec).toContain("never use James's host token")
  })
})
