// @ts-check
// PR body section rules shared by `sdlc ci gate` and `sdlc pr open`, so the CLI
// refuses exactly what the gate rejects. Pure functions; no I/O.

export const MANAGED_START = '<!-- sdlc:pr v1 -->'
export const MANAGED_END = '<!-- /sdlc:pr -->'

/** @typedef {'summary' | 'verification' | 'risks'} SectionKey */
/** @type {Record<SectionKey, string>} */
export const SECTION_TITLES = { summary: 'Summary', verification: 'Verification', risks: 'Risks' }
/** Heading text that selects each section (case-insensitive prefix, so "Risks and follow-up" counts). */
const HEADING = /^(summary|verification|risks)\b/i
export const MIN_CHARS = { summary: 20, verification: 20, risks: 12 }
const MIN_RISK_REASON_WORDS = 3

/** Prompt text a template may carry; leaving it unedited counts as empty. */
export const TEMPLATE_PROMPTS = [
  'what changed and why',
  'describe the change',
  'describe change',
  'describe the change and why it is needed',
  'how it was verified',
  'how was this verified',
  'how was this tested',
  'commands run with exit codes or proof files',
  'risks and follow-up',
  'risks or none with a reason',
  'list risks',
  'list any risks or follow-ups',
  'what could go wrong',
]

const PLACEHOLDERS = new Set([
  'tbd', 'tba', 'todo', 'to do', 'n/a', 'na', 'n.a.', 'none', 'nil', 'null', 'no', 'wip', 'xxx', 'x', 'placeholder',
  'fill in', 'fill me in', 'to be filled', 'to be filled in', 'to be added', 'to be completed', 'coming soon', 'see above', 'see title', 'see commits',
])

/** @param {string} text */
function stripComments(text) {
  return text.replace(/<!--[\s\S]*?-->/g, '').replace(/<!--[\s\S]*$/, '')
}

/** Shared prose check for review replies; no PR-section length or command requirements.
 * @param {string} raw
 */
export function isPlaceholderBody(raw) {
  const text = stripComments(raw).trim()
  if (!text || blank(text) || PLACEHOLDERS.has(plain(text))) return true
  const lines = text.split('\n').map(plain).filter(Boolean)
  return lines.every(line => TEMPLATE_PROMPTS.includes(line) || PLACEHOLDERS.has(line))
}

/** Normalised comparison form: lower-case, no list markers, emphasis or trailing punctuation.
 * @param {string} text */
function plain(text) {
  return text.toLowerCase().replace(/[*_`>#]/g, ' ').replace(/^\s*(?:[-+*]|\d+[.)])\s+/gm, ' ').replace(/\s+/g, ' ').trim().replace(/[\s.:;!?…-]+$/, '').trim()
}

/** True when nothing meaningful is left once punctuation and bullets are dropped.
 * @param {string} text */
function blank(text) {
  return !text.replace(/[\s\-*+_.…:;|>#`~=\\/[\]()!?0-9]+/g, '').length
}

/**
 * Split a body into named sections. The managed `sdlc:pr` block is removed first.
 * A section ends at the next heading of the same or higher level.
 * @param {string} body
 * @returns {Partial<Record<SectionKey, string>>} raw (comment-bearing) section text by key; first match wins
 */
export function parseSections(body) {
  let text = String(body ?? '').replace(/\r\n?/g, '\n')
  const start = text.indexOf(MANAGED_START)
  if (start !== -1) {
    const end = text.indexOf(MANAGED_END, start)
    // Unclosed marker (old adoption templates): only the marker itself is managed.
    text = text.slice(0, start) + text.slice(end === -1 ? start + MANAGED_START.length : end + MANAGED_END.length)
  }
  // Headings inside comments or fenced code must not split sections.
  const lines = text.split('\n')
  /** @type {{key: SectionKey, level: number, from: number}[]} */
  const found = []
  /** @type {number[]} */
  const headingLines = []
  /** @type {number[]} */
  const headingLevels = []
  let fence = false
  let comment = false
  for (const [index, line] of lines.entries()) {
    if (!comment && /^\s*(```|~~~)/.test(line)) { fence = !fence; continue }
    if (fence) continue
    const opens = line.lastIndexOf('<!--')
    const closes = line.lastIndexOf('-->')
    const wasComment = comment
    if (opens > closes) comment = true
    else if (closes > opens) comment = false
    if (wasComment) continue
    const match = /^ {0,3}(#{1,6})[ \t]+(.*?)[ \t]*#*[ \t]*$/.exec(line)
    if (!match) continue
    headingLines.push(index)
    headingLevels.push(match[1].length)
    const key = HEADING.exec(match[2].replace(/[*_`]/g, '').trim())?.[1].toLowerCase()
    if (key && !found.some(item => item.key === key)) found.push({ key: /** @type {SectionKey} */ (key), level: match[1].length, from: index })
  }
  /** @type {Partial<Record<SectionKey, string>>} */
  const sections = {}
  for (const item of found) {
    let to = lines.length
    for (const [n, line] of headingLines.entries()) if (line > item.from && headingLevels[n] <= item.level) { to = line; break }
    sections[item.key] = lines.slice(item.from + 1, to).join('\n')
  }
  return sections
}

/** @param {string} text @returns {number} */
const words = text => (text.match(/[\p{L}\p{N}][\p{L}\p{N}'’/_.-]*/gu) ?? []).length

/** Does text name a command or a proof file?
 * @param {string} text */
function namesCommandOrProof(text) {
  return /`[^`\n]{2,}`/.test(text)
    || /^\s*(```|~~~)/m.test(text)
    || /\b(?:npm|pnpm|yarn|node|npx|vitest|sdlc|gh|git|docker|make|pytest|bash|sh|curl|python3?)\s+[\w./-]/i.test(text)
    || /\b[\w./-]+\.(?:md|txt|log|json)\b/i.test(text)
    || /https?:\/\/\S*proof/i.test(text)
    || /\bexit(?:ed)?(?: code| status)?s?\s*[:=]?\s*\d|\bexit codes?\b|\b(?:attached |the )?proof (?:file|artifact)s?\b/i.test(text)
}

/**
 * Validate one section's raw text.
 * @param {SectionKey} key
 * @param {string | undefined} raw
 * @returns {string | null} problem, or null when acceptable
 */
export function sectionProblem(key, raw) {
  const title = SECTION_TITLES[key]
  if (raw === undefined) return `${title}: section is missing; add a "## ${title}" heading with real text`
  const hadComment = /<!--/.test(raw)
  const text = stripComments(raw).trim()
  if (!text) return `${title}: section is empty${hadComment ? ' (only an HTML comment)' : ''}; write real text`
  if (blank(text)) return `${title}: section is only punctuation or bullets; write real text`
  const flat = text.replace(/\s+/g, ' ')
  if (key === 'risks') {
    const none = /^\W*(?:none|no risks?|nothing|n\/a|na|nil)\b\W*(.*)$/i.exec(flat)
    if (none) {
      const reason = none[1].trim()
      if (blank(reason) || PLACEHOLDERS.has(plain(reason)) || words(reason) < MIN_RISK_REASON_WORDS) {
        return `${title}: "None" needs a reason of at least ${MIN_RISK_REASON_WORDS} words, e.g. "None: docs only change"`
      }
      return null
    }
  }
  if (PLACEHOLDERS.has(plain(text))) return `${title}: "${text.slice(0, 30)}" is a placeholder; write real text`
  const lineForms = text.split('\n').map(plain).filter(Boolean)
  if (lineForms.length && lineForms.every(line => TEMPLATE_PROMPTS.includes(line) || PLACEHOLDERS.has(line))) {
    return `${title}: template prompt text left unedited; replace it with real text`
  }
  if (key === 'risks') {
    if (flat.length < MIN_CHARS.risks || words(flat) < 2) return `${title}: too short (${flat.length} chars); name the risks, or write "None: <reason>"`
    return null
  }
  if (key === 'verification') {
    if (/^\W*(?:none|no|nothing|n\/a|na|not (?:run|tested|applicable))\b/i.test(flat) && !namesCommandOrProof(flat)) return `${title}: "None" is not verification; name the command you ran and its exit code`
    if (flat.length < MIN_CHARS.verification) return `${title}: too short (${flat.length} chars, need ${MIN_CHARS.verification}); name the command run and its exit code`
    if (!namesCommandOrProof(flat)) return `${title}: must name a command (e.g. \`npm test\`), an exit code or a proof file`
    return null
  }
  if (flat.length < MIN_CHARS.summary || words(flat) < 4) return `${title}: too short (${flat.length} chars, need ${MIN_CHARS.summary}); describe the change in real sentences`
  return null
}

/**
 * @param {unknown} body
 * @returns {{ok: boolean, problems: string[]}}
 */
export function checkBody(body) {
  const sections = parseSections(typeof body === 'string' ? body : '')
  /** @type {string[]} */
  const problems = []
  for (const key of /** @type {SectionKey[]} */ (['summary', 'verification', 'risks'])) {
    const problem = sectionProblem(key, sections[key])
    if (problem) problems.push(problem)
  }
  return { ok: !problems.length, problems }
}

/**
 * Replace the content of a section (heading kept) or append the section when absent.
 * @param {string} body @param {SectionKey} key @param {string} content
 */
export function setSection(body, key, content) {
  const eol = body.includes('\r\n') ? '\r\n' : '\n'
  const text = body.replace(/\r\n?/g, '\n')
  const managed = text.indexOf(MANAGED_START)
  const managedEnd = managed === -1 ? -1 : text.indexOf(MANAGED_END, managed)
  const lines = text.split('\n')
  let fence = false
  let comment = false
  let offset = 0
  /** @type {{index: number, level: number}[]} */
  const headings = []
  let target = -1
  for (const [index, line] of lines.entries()) {
    const at = offset
    offset += line.length + 1
    if (managed !== -1 && at >= managed && at < (managedEnd === -1 ? managed + MANAGED_START.length : managedEnd + MANAGED_END.length)) continue
    if (!comment && /^\s*(```|~~~)/.test(line)) { fence = !fence; continue }
    if (fence) continue
    const wasComment = comment
    const opens = line.lastIndexOf('<!--')
    const closes = line.lastIndexOf('-->')
    if (opens > closes) comment = true
    else if (closes > opens) comment = false
    if (wasComment) continue
    const match = /^ {0,3}(#{1,6})[ \t]+(.*?)[ \t]*#*[ \t]*$/.exec(line)
    if (!match) continue
    headings.push({ index, level: match[1].length })
    if (target === -1 && HEADING.exec(match[2].replace(/[*_`]/g, '').trim())?.[1].toLowerCase() === key) target = headings.length - 1
  }
  const clean = content.replace(/\r\n?/g, '\n').trim()
  let out
  if (target === -1) {
    out = `${text.replace(/\n*$/, '')}\n\n## ${SECTION_TITLES[key]}\n\n${clean}\n`
  } else {
    const from = headings[target].index
    const next = headings.slice(target + 1).find(item => item.level <= headings[target].level)
    out = [...lines.slice(0, from + 1), '', clean, '', ...(next ? lines.slice(next.index) : [])].join('\n')
    if (!next) out = out.replace(/\n*$/, '\n')
  }
  return eol === '\r\n' ? out.replace(/\n/g, '\r\n') : out
}
