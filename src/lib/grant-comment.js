// Grant comment format. COSMETIC ONLY: the visible text is derived from the verified
// entries/exp the caller passes in, and the only thing anything may trust from a comment is
// the signed grant line, which `sdlc / grant-valid` verifies itself. Never parse the visible
// text for decisions.
//
// New format (the hidden line is an HTML comment on its own line: GitHub renders it as
// nothing, keeps it byte-for-byte in the API `body`, and it is one regex to parse):
//
//   Grant from James (passkey) for JamesMillerBlog/agent-tools#7 @ aaaaaaa, expires Sun 20 Dec 2026 13:00 UTC
//
//   <!-- sdlc-grant-v2 eyJ... -->
//
// Old format (raw line starting with `sdlc-grant-v2 `) is still extracted.
import { GRANT_PREFIX } from './grant.js';

const LINE_RE = new RegExp(`^${GRANT_PREFIX} [A-Za-z0-9_-]+$`);
const HIDDEN_RE = new RegExp(`^<!-- (${GRANT_PREFIX} [A-Za-z0-9_-]+) -->$`);
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SHA_RE = /^[a-f0-9]{40}$/;
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatExpiry(exp) {
  const ms = Date.parse(exp);
  if (!Number.isFinite(ms)) throw new TypeError('exp is not a valid timestamp');
  const d = new Date(ms);
  const p = n => String(n).padStart(2, '0');
  return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())} UTC`;
}

function describeEntry(e) {
  if (!e || !REPO_RE.test(e.repo) || !Number.isSafeInteger(e.pr) || e.pr < 1 || !SHA_RE.test(e.sha)) {
    throw new TypeError('entry must be a verified {repo, pr, sha}');
  }
  return `${e.repo}#${e.pr} @ ${e.sha.slice(0, 7)}`;
}

// grantLine: the signed `sdlc-grant-v2 <b64url>` line. entries/exp: the VERIFIED values from it.
export function formatGrantComment(grantLine, entries, exp) {
  if (typeof grantLine !== 'string' || !LINE_RE.test(grantLine)) throw new TypeError('grantLine must be a single sdlc-grant-v2 line');
  if (!Array.isArray(entries) || entries.length === 0) throw new TypeError('entries required');
  const when = formatExpiry(exp);
  const lines = entries.map(describeEntry);
  const head = lines.length === 1
    ? `Grant from James (passkey) for ${lines[0]}, expires ${when}`
    : `Grant from James (passkey) for ${lines.length} PRs, expires ${when}:\n${lines.map(l => `- ${l}`).join('\n')}`;
  return `${head}\n\n<!-- ${grantLine} -->`;
}

// Signed-line candidates in body order, both formats, at most `max`. Candidates are
// UNTRUSTED: the caller must verify each one.
export function extractGrantLines(body, max = Infinity) {
  if (typeof body !== 'string') return [];
  const out = [];
  for (const raw of body.split('\n')) {
    if (out.length >= max) break;
    const line = raw.replace(/\r$/, '');
    const hidden = HIDDEN_RE.exec(line.trim());
    if (hidden) out.push(hidden[1]);
    else if (line.startsWith(`${GRANT_PREFIX} `)) out.push(line);
  }
  return out;
}

export function extractGrantLine(body) {
  return extractGrantLines(body, 1)[0] ?? null;
}
