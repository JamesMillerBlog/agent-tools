// @ts-check
import { describe, expect, it } from 'vitest'
import { checkBody, parseSections, setSection } from '../src/lib/pr-body.js'
import { goodBody, goodSections, RISKS, SUMMARY, VERIFICATION } from './fixtures/pr-body.js'

/** Body shape of PR 52: managed block, then all three sections present but empty. Proof URL generic. */
const pr52 = '<!-- sdlc:pr v1 -->\n### SDLC\n\nTicket: [JAM-358](https://linear.app/issue/JAM-358)\n\nREQs: REQ-CONT-01\n\nProofs:\n- https://github.com/owner/repo/blob/0000000/52/sdlc-proof-0.md\n<!-- /sdlc:pr -->\n\n## Summary\n\n## Verification\n\n## Risks and follow-up\n\n  '
const make = (/** @type {string} */ summary, /** @type {string} */ verification, /** @type {string} */ risks) => `## Summary\n\n${summary}\n\n## Verification\n\n${verification}\n\n## Risks and follow-up\n\n${risks}\n`
const problems = (/** @type {string} */ body) => checkBody(body).problems

describe('PR body sections (gate and pr open share these rules)', () => {
  it('rejects the exact body shape of PR 52 (all three sections empty)', () => {
    const result = checkBody(pr52)
    expect(result.ok).toBe(false)
    expect(result.problems).toHaveLength(3)
    expect(result.problems[0]).toMatch(/^Summary: section is empty/)
    expect(result.problems[1]).toMatch(/^Verification: section is empty/)
    expect(result.problems[2]).toMatch(/^Risks: section is empty/)
  })
  it('accepts a normal good body, with or without the managed block', () => {
    expect(checkBody(goodBody)).toEqual({ ok: true, problems: [] })
    expect(checkBody(goodSections).ok).toBe(true)
  })
  it('accepts minimal real text', () => {
    expect(problems(make('Fixes the retry loop in the sync job.', 'Ran `npm test`, exit 0.', 'None: docs only change'))).toEqual([])
    expect(problems(make('Fixes the retry loop in the sync job.', 'Output saved in proofs/run-1.md, exit 0.', 'Rollout may need a restart.'))).toEqual([])
  })
  it.each(['', '   ', '\n\n\t\n'])('rejects empty or whitespace-only sections %j', text => {
    const result = problems(make(text, text, text))
    expect(result.map(item => item.split(':')[0])).toEqual(['Summary', 'Verification', 'Risks'])
    expect(result.every(item => /is empty/.test(item))).toBe(true)
  })
  it.each(['TBD', 'tbd.', 'TODO', 'N/A', 'n/a', '...', '…', '-', '- ', '* \n*', 'WIP', 'xxx', 'To be filled in', 'Fill in', 'placeholder'])('rejects placeholder %j', text => {
    expect(problems(make(text, VERIFICATION, RISKS)).join()).toMatch(/Summary: /)
    expect(problems(make(SUMMARY, text, RISKS)).join()).toMatch(/Verification: /)
    expect(problems(make(SUMMARY, VERIFICATION, text)).join()).toMatch(/Risks: /)
  })
  it.each(['<!-- describe the change -->', '<!--\nmulti\nline\n-->', '<!-- a --><!-- b -->', '<!-- unterminated'])('rejects comment-only %j', text => {
    expect(problems(make(text, text, text))).toHaveLength(3)
    expect(problems(make(text, VERIFICATION, RISKS))[0]).toMatch(/^Summary: section is empty \(only an HTML comment\)/)
  })
  it('ignores a comment next to real text', () => {
    expect(problems(make(`<!-- say why -->\n${SUMMARY}`, VERIFICATION, RISKS))).toEqual([])
  })
  it.each(['Describe change.', 'Describe the change', '- Describe the change\n', 'What changed and why'])('rejects unedited template prompt %j', text => {
    expect(problems(make(text, VERIFICATION, RISKS))[0]).toMatch(/^Summary: template prompt text left unedited/)
  })
  it.each(['How was this verified?', 'How it was verified', 'Commands run with exit codes or proof files'])('rejects unedited verification prompt %j', text => {
    expect(problems(make(SUMMARY, text, RISKS))[0]).toMatch(/^Verification: template prompt text left unedited/)
  })
  it('rejects the unchanged "Risks and follow-up" prompt', () => {
    expect(problems(make(SUMMARY, VERIFICATION, 'Risks and follow-up'))[0]).toMatch(/^Risks: template prompt text left unedited/)
  })
  it('accepts prose verification that cites exit codes, a proof or a passing suite', () => {
    expect(problems(make(SUMMARY, 'Full suite passes after the merge: 25 test files, 787 tests. Exit codes are in the attached proof file.', RISKS))).toEqual([])
  })
  it('does not accept a bare claim that tests pass', () => {
    expect(problems(make(SUMMARY, 'Made sure all the tests pass, looks good to me.', RISKS))[0]).toMatch(/^Verification: must name a command/)
    expect(problems(make(SUMMARY, 'The full suite is green and the proof looks fine.', RISKS))[0]).toMatch(/^Verification: must name a command/)
  })
  it('requires Summary and Verification to be real sentences', () => {
    expect(problems(make('Fix bug.', VERIFICATION, RISKS))[0]).toMatch(/^Summary: too short/)
    expect(problems(make(SUMMARY, 'It works.', RISKS))[0]).toMatch(/^Verification: too short/)
    expect(problems(make(SUMMARY, 'I checked it carefully and it looked fine to me.', RISKS))[0]).toMatch(/^Verification: must name a command/)
  })
  it.each(['None', 'none.', 'None.', 'N/A', 'None: ', 'None: TBD', 'None - n/a', 'None: ok', 'None because fine'])('rejects Verification/Risks "None" without proof or reason %j', text => {
    expect(problems(make(SUMMARY, text, RISKS))[0]).toMatch(/^Verification: /)
    if (!/^None because fine$/.test(text)) expect(problems(make(SUMMARY, VERIFICATION, text))[0]).toMatch(/^Risks: "None" needs a reason of at least 3 words/)
  })
  it.each(['None: docs only change', 'none - this only edits a markdown file', 'None. Docs only change.', 'None because it is a docs only change'])('allows Risks None with a reason %j', text => {
    expect(problems(make(SUMMARY, VERIFICATION, text))).toEqual([])
  })
  it('rejects Risks None with a one or two word reason', () => {
    expect(problems(make(SUMMARY, VERIFICATION, 'None: docs only'))[0]).toMatch(/^Risks: "None" needs a reason/)
  })
  it('names the missing section', () => {
    expect(problems(`## Summary\n\n${SUMMARY}\n\n## Risks\n\n${RISKS}\n`)).toEqual(['Verification: section is missing; add a "## Verification" heading with real text'])
    expect(problems('just some prose without headings')).toHaveLength(3)
    expect(problems('')).toHaveLength(3)
    expect(checkBody(null).ok).toBe(false)
    expect(checkBody(undefined).ok).toBe(false)
  })
  it('accepts any section order', () => {
    const body = `## Risks and follow-up\n\n${RISKS}\n\n## Verification\n\n${VERIFICATION}\n\n## Summary\n\n${SUMMARY}\n`
    expect(checkBody(body).ok).toBe(true)
    expect(checkBody(`## Verification\n${VERIFICATION}\n## Summary\n${SUMMARY}\n## Risks\n${RISKS}`).ok).toBe(true)
  })
  it('handles CRLF line endings', () => {
    expect(checkBody(make(SUMMARY, VERIFICATION, RISKS).replace(/\n/g, '\r\n')).ok).toBe(true)
    expect(checkBody(pr52.replace(/\n/g, '\r\n')).problems).toHaveLength(3)
    expect(checkBody(make('', '', '').replace(/\n/g, '\r\n')).problems).toHaveLength(3)
  })
  it.each(['## SUMMARY', '## summary', '### Summary', '# Summary', '## **Summary**', '## Summary ##'])('accepts heading style %j (any case or level)', heading => {
    const body = `${heading}\n\n${SUMMARY}\n\n## VERIFICATION\n\n${VERIFICATION}\n\n## risks\n\n${RISKS}\n`
    expect(checkBody(body)).toEqual({ ok: true, problems: [] })
  })
  it('does not count headings inside comments, code fences or the managed block', () => {
    expect(problems(`<!--\n## Summary\n${SUMMARY}\n-->\n## Verification\n${VERIFICATION}\n## Risks\n${RISKS}`)[0]).toMatch(/^Summary: section is missing/)
    expect(problems('```\n## Summary\nreal looking text here that is long enough\n```\n## Verification\n' + VERIFICATION + '\n## Risks\n' + RISKS)[0]).toMatch(/^Summary: section is missing/)
    expect(problems(`<!-- sdlc:pr v1 -->\n## Summary\n${SUMMARY}\n<!-- /sdlc:pr -->\n## Verification\n${VERIFICATION}\n## Risks\n${RISKS}`)[0]).toMatch(/^Summary: section is missing/)
  })
  it('ends a section at the next heading of the same or higher level but keeps sub-headings', () => {
    const body = `## Summary\n\n### Why\n\n${SUMMARY}\n\n## Verification\n\n${VERIFICATION}\n\n## Risks\n\n${RISKS}\n`
    expect(checkBody(body).ok).toBe(true)
    expect(parseSections(body).summary).toContain('### Why')
    expect(parseSections(body).summary).not.toContain('Verification')
  })
  it('an unclosed managed marker (adoption templates) hides only the marker', () => {
    expect(checkBody(`<!-- sdlc:pr v1 -->\n${goodSections}`).ok).toBe(true)
  })
  it('does not let one section borrow another heading text', () => {
    expect(problems(`## Summary\n## Verification\n${VERIFICATION}\n## Risks\n${RISKS}`)[0]).toMatch(/^Summary: section is empty/)
  })
})

describe('setSection', () => {
  it('replaces content under an existing heading, keeps others, appends when missing', () => {
    const filled = setSection('## Summary\n\n## Verification\n\n## Risks and follow-up\n', 'summary', SUMMARY)
    expect(filled).toBe(`## Summary\n\n${SUMMARY}\n\n## Verification\n\n## Risks and follow-up\n`)
    expect(setSection('intro\n', 'risks', RISKS)).toBe(`intro\n\n## Risks\n\n${RISKS}\n`)
    const full = setSection(setSection(setSection(pr52, 'summary', SUMMARY), 'verification', VERIFICATION), 'risks', RISKS)
    expect(checkBody(full)).toEqual({ ok: true, problems: [] })
    expect(full).toContain('### SDLC')
  })
  it('keeps CRLF', () => {
    expect(setSection('## Summary\r\n\r\n## Risks\r\n', 'summary', SUMMARY)).not.toMatch(/[^\r]\n/)
  })
})
