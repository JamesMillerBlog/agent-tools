import { describe, it, expect } from 'vitest';
import { formatGrantComment, extractGrantLine, extractGrantLines, formatExpiry } from '../src/lib/grant-comment.js';

const LINE = 'sdlc-grant-v2 eyJhIjoiYi0tYyJ9-_--x-';
const TOOLS = 'JamesMillerBlog/agent-tools';
const A = 'a'.repeat(40);
const EXP = '2026-12-21T11:00:00Z';

describe('formatGrantComment', () => {
  it('single entry: one readable line plus the hidden signed line', () => {
    expect(formatGrantComment(LINE, [{ repo: TOOLS, pr: 7, sha: A }], EXP)).toBe(
      `Grant from James (passkey) for ${TOOLS}#7 @ aaaaaaa, expires Mon 21 Dec 2026 11:00 UTC\n\n<!-- ${LINE} -->`);
  });
  it('batch: count plus one short line per entry', () => {
    const body = formatGrantComment(LINE, [{ repo: TOOLS, pr: 7, sha: A }, { repo: TOOLS, pr: 9, sha: 'b'.repeat(40) }], EXP);
    expect(body).toBe(`Grant from James (passkey) for 2 PRs, expires Mon 21 Dec 2026 11:00 UTC:\n- ${TOOLS}#7 @ aaaaaaa\n- ${TOOLS}#9 @ bbbbbbb\n\n<!-- ${LINE} -->`);
  });
  it('round-trips through extractGrantLine, incl. base64url "-" and "_" runs', () => {
    expect(extractGrantLine(formatGrantComment(LINE, [{ repo: TOOLS, pr: 7, sha: A }], EXP))).toBe(LINE);
  });
  it('the hidden form is the only place the signed line appears, and can not close the comment early', () => {
    const body = formatGrantComment(LINE, [{ repo: TOOLS, pr: 7, sha: A }], EXP);
    expect(body.split('\n').filter(l => l.includes('sdlc-grant-v2'))).toEqual([`<!-- ${LINE} -->`]);
    expect(body.indexOf('-->')).toBe(body.length - 3);
  });
  it('refuses non-verified-shaped inputs rather than echoing them', () => {
    const ok = [{ repo: TOOLS, pr: 7, sha: A }];
    expect(() => formatGrantComment(`${LINE} --> <script>`, ok, EXP)).toThrow();
    expect(() => formatGrantComment(`${LINE}\nextra`, ok, EXP)).toThrow();
    expect(() => formatGrantComment(LINE, [{ repo: 'x\ny', pr: 7, sha: A }], EXP)).toThrow();
    expect(() => formatGrantComment(LINE, [{ repo: TOOLS, pr: '7', sha: A }], EXP)).toThrow();
    expect(() => formatGrantComment(LINE, [{ repo: TOOLS, pr: 7, sha: 'zz' }], EXP)).toThrow();
    expect(() => formatGrantComment(LINE, [], EXP)).toThrow();
    expect(() => formatGrantComment(LINE, ok, 'tomorrow-ish')).toThrow();
  });
  it('formatExpiry is UTC and zero padded', () => expect(formatExpiry('2026-01-05T03:04:59Z')).toBe('Mon 5 Jan 2026 03:04 UTC'));
});

describe('extractGrantLine', () => {
  it('reads the old raw format', () => expect(extractGrantLine(LINE)).toBe(LINE));
  it('reads old format inside a comment with other text and CRLF', () => {
    expect(extractGrantLine(`note\r\n${LINE}\r\nmore`)).toBe(LINE);
  });
  it('reads the new hidden form, tolerating CRLF', () => {
    expect(extractGrantLine(`Grant from James\r\n\r\n<!-- ${LINE} -->\r\n`)).toBe(LINE);
  });
  it('ignores non-matching shapes', () => {
    for (const body of ['', null, undefined, 42, `<!-- ${LINE} --> trailing`, `x <!-- ${LINE} -->`, `<!-- ${LINE}\n-->`, '<!-- sdlc-grant-v2 -->', `<!--${LINE}-->`]) {
      expect(extractGrantLine(body)).toBe(null);
    }
  });
  it('extractGrantLines keeps body order and honours max', () => {
    const body = `<!-- sdlc-grant-v2 aaa -->\nsdlc-grant-v2 bbb\n<!-- sdlc-grant-v2 ccc -->`;
    expect(extractGrantLines(body)).toEqual(['sdlc-grant-v2 aaa', 'sdlc-grant-v2 bbb', 'sdlc-grant-v2 ccc']);
    expect(extractGrantLines(body, 2)).toEqual(['sdlc-grant-v2 aaa', 'sdlc-grant-v2 bbb']);
  });
});
