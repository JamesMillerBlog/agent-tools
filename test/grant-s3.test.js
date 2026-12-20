// S3.1 contract: passkey grant format and verifier. Acceptance criteria from the S3 plan, section 4.
import { describe, it, expect } from 'vitest';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync, createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifyGrant, verify, buildChallenge, parseGrantLine, encodeGrant, MAX_INPUT_BYTES, ALLOWED_REPOS } from '../src/lib/grant.js';
import { makeAuthenticator, b64u } from './fixtures/soft-authenticator.js';

const NOW = new Date('2026-12-20T12:00:00Z');
const EXP = '2026-12-21T11:00:00Z'; // 23h ahead
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);
const TOOLS = 'JamesMillerBlog/agent-tools';
const BLOG = 'JamesMillerBlog/blog';
// canonical: sort by repo, then pr
const ENTRIES = [{ repo: TOOLS, pr: 7, sha: A }, { repo: TOOLS, pr: 9, sha: B }, { repo: BLOG, pr: 3, sha: C }]
  .sort((x, y) => (x.repo < y.repo ? -1 : x.repo > y.repo ? 1 : x.pr - y.pr));
const auth = makeAuthenticator();
const query = { repo: TOOLS, pr: 7, head: A };
const run = (line, over = {}) => verify(line, 'credential' in over ? over.credential : auth.credential, { ...query, now: NOW, ...over.q });
const reasonOf = r => (r.valid ? 'VALID' : r.reason);
const signed = (over = {}) => auth.assert({ entries: ENTRIES, exp: EXP, ...over });
const good = () => signed();
const line = (over) => encodeGrant(signed(over));
const flipBit = (b64, byte) => { const buf = Buffer.from(b64, 'base64url'); buf[byte] ^= 1; return b64u(buf); };
const sortE = e => [...e].sort((x, y) => (x.repo < y.repo ? -1 : x.repo > y.repo ? 1 : x.pr - y.pr));

describe('AC1 valid batch assertion', () => {
  it.each(ENTRIES)('valid for each entry %j', e => {
    const r = run(line(), { q: { repo: e.repo, pr: e.pr, head: e.sha } });
    expect(r.valid).toBe(true);
    expect(r.grant.entries).toEqual(ENTRIES);
  });
  it('single entry batch is valid', () => {
    const one = [{ repo: TOOLS, pr: 7, sha: A }];
    expect(run(line({ entries: one })).valid).toBe(true);
  });
  it('10 entries valid', () => {
    const ten = sortE(Array.from({ length: 10 }, (_, i) => ({ repo: TOOLS, pr: i + 1, sha: A })));
    expect(run(line({ entries: ten }), { q: { pr: 10 } }).valid).toBe(true);
  });
  it('ignores signature counter', () => expect(run(line({ counter: 99 })).valid).toBe(true));
  it('verifyGrant object form agrees with verify', () => {
    expect(verifyGrant({ input: line(), credential: auth.credential, expected: { repo: TOOLS, pr: 7, sha: A }, now: NOW }).valid).toBe(true);
  });
  it('buildChallenge matches the spec string', () => {
    const want = createHash('sha256').update(Buffer.from(`sdlc-grant-v2\n${EXP}\n` + ENTRIES.map(e => `${e.repo}#${e.pr}@${e.sha}`).join('\n'), 'utf8')).digest('base64url');
    expect(buildChallenge(ENTRIES, EXP)).toBe(want);
  });
  it('encodeGrant/parseGrantLine round-trip; line has v2 prefix', () => {
    const l = line();
    expect(l.startsWith('sdlc-grant-v2 ')).toBe(true);
    expect(parseGrantLine(l).ok).toBe(true);
    expect(encodeGrant(parseGrantLine(l).grant)).toBe(l);
  });
  it('a v1 line is rejected', () => expect(reasonOf(run(`sdlc-grant-v1 ${b64u(JSON.stringify(good()))}`))).toBe('malformed'));
});

describe('AC2 distinct invalid reasons', () => {
  const other = makeAuthenticator({ credentialId: 'cred-1' }); // different key, same credential id
  const cases = {
    wrong_sha: () => [line(), { q: { head: B } }],
    wrong_pr: () => [line(), { q: { pr: 8 } }],
    wrong_repo: () => [line(), { q: { repo: 'JamesMillerBlog/other' } }],
    expired: () => [line({ exp: '2026-12-20T11:59:59Z' })],
    exp_too_far: () => [line({ exp: '2026-12-21T12:00:01Z' })],
    bad_origin: () => [line({ clientOrigin: 'https://evil.example' })],
    bad_rpid_hash: () => [line({ rpIdHash: Buffer.alloc(32, 1) })],
    user_not_present: () => [line({ flags: 0x04 })],
    user_not_verified: () => [line({ flags: 0x01 })],
    bad_type: () => [line({ type: 'webauthn.create' })],
    cross_origin: () => [line({ crossOrigin: true })],
    challenge_mismatch: () => [line({ challenge: b64u('x'.repeat(32)) })],
    bad_signature_sig_bit: () => { const g = good(); g.signature = flipBit(g.signature, 10); return [encodeGrant(g)]; },
    bad_signature_authdata_bit: () => { const g = good(); g.authenticatorData = flipBit(g.authenticatorData, 34); return [encodeGrant(g)]; },
    bad_signature_clientdata_bit: () => { const g = good(); g.clientDataJSON = flipBit(g.clientDataJSON, 3); return [encodeGrant(g)]; },
    bad_signature_other_key: () => [encodeGrant(other.assert({ entries: ENTRIES, exp: EXP }))],
    wrong_credential_id: () => [line({ credId: 'cred-2' })],
    malformed_base64: () => ['sdlc-grant-v2 !!!not*base64!!!'],
    malformed_json: () => [`sdlc-grant-v2 ${b64u('{not json')}`],
    malformed_prefix: () => [`sdlc-grant-v3 ${b64u(JSON.stringify(good()))}`],
    malformed_fields: () => [encodeGrant({ ...good(), signature: 5 })],
    malformed_inner_base64: () => [encodeGrant({ ...good(), signature: '***' })],
    input_too_large: () => [`sdlc-grant-v2 ${'A'.repeat(MAX_INPUT_BYTES + 1)}`],
  };
  const expectReason = {
    wrong_sha: 'sha_mismatch', wrong_pr: 'pr_mismatch', wrong_repo: 'repo_mismatch', expired: 'expired',
    exp_too_far: 'exp_too_far', bad_origin: 'origin_mismatch', bad_rpid_hash: 'rpid_hash_mismatch',
    user_not_present: 'user_not_present', user_not_verified: 'user_not_verified', bad_type: 'bad_type',
    cross_origin: 'cross_origin', challenge_mismatch: 'challenge_mismatch',
    bad_signature_sig_bit: 'bad_signature', bad_signature_authdata_bit: 'bad_signature',
    bad_signature_clientdata_bit: 'bad_signature', bad_signature_other_key: 'bad_signature',
    wrong_credential_id: 'credential_id_mismatch', malformed_base64: 'malformed', malformed_json: 'malformed',
    malformed_prefix: 'malformed', malformed_fields: 'malformed', malformed_inner_base64: 'malformed',
    input_too_large: 'input_too_large',
  };
  it.each(Object.keys(cases))('%s', name => {
    const [l, over] = cases[name]();
    const r = run(l, over);
    expect(r.valid).toBe(false);
    expect(r.reason).toBe(expectReason[name]);
    expect(typeof r.detail).toBe('string');
  });
  it('named conditions map to distinct reasons', () => {
    const named = ['wrong_sha', 'wrong_pr', 'wrong_repo', 'expired', 'exp_too_far', 'bad_origin', 'bad_rpid_hash',
      'user_not_present', 'user_not_verified', 'bad_type', 'cross_origin', 'challenge_mismatch', 'wrong_credential_id', 'input_too_large'];
    expect(new Set(named.map(n => expectReason[n])).size).toBe(named.length);
  });
  it('unknown key: credential without a public key', () => {
    expect(reasonOf(run(line(), { credential: { ...auth.credential, publicKeyJwk: undefined } }))).toBe('unknown_key');
    expect(reasonOf(run(line(), { credential: null }))).toBe('unknown_key');
  });
  it('non-ES256 key rejected', () => {
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ format: 'jwk' });
    const p384 = generateKeyPairSync('ec', { namedCurve: 'P-384' }).publicKey.export({ format: 'jwk' });
    for (const jwk of [rsa, p384, { ...auth.credential.publicKeyJwk, alg: 'RS256' }]) {
      expect(reasonOf(run(line(), { credential: { ...auth.credential, publicKeyJwk: jwk } }))).toBe('unsupported_key');
    }
  });
  it('rejects oversize before parsing (no JSON parse attempted)', () => {
    const orig = JSON.parse; let called = false;
    JSON.parse = (...a) => { called = true; return orig(...a); };
    try { expect(run('x'.repeat(MAX_INPUT_BYTES + 1)).reason).toBe('input_too_large'); } finally { JSON.parse = orig; }
    expect(called).toBe(false);
  });
  it('rejects exp that is not an ISO timestamp', () => {
    expect(run(line({ exp: 'tomorrow' })).valid).toBe(false);
  });
});

describe('AC3 batch entries', () => {
  it('entry whose head changed is invalid; another entry with its own head stays valid', () => {
    const l = line();
    expect(reasonOf(run(l, { q: { repo: TOOLS, pr: 7, head: 'd'.repeat(40) } }))).toBe('sha_mismatch');
    expect(run(l, { q: { repo: TOOLS, pr: 9, head: B } }).valid).toBe(true);
    expect(run(l, { q: { repo: BLOG, pr: 3, head: C } }).valid).toBe(true);
  });
  it('PR not in the list is invalid', () => expect(reasonOf(run(line(), { q: { pr: 8 } }))).toBe('pr_mismatch'));
  it('replay of entry A grant for unlisted PR B is invalid', () => {
    const one = [{ repo: TOOLS, pr: 7, sha: A }];
    expect(run(line({ entries: one }), { q: { pr: 9, head: B } }).valid).toBe(false);
  });
  it('entry in the other repo that was not signed is invalid', () => {
    const l = line({ entries: [{ repo: TOOLS, pr: 7, sha: A }] });
    expect(reasonOf(run(l, { q: { repo: BLOG, pr: 7, head: A } }))).toBe('repo_mismatch');
  });
  it('same pr number in the other repo is a different entry', () => {
    const l = line({ entries: sortE([{ repo: TOOLS, pr: 7, sha: A }, { repo: BLOG, pr: 7, sha: B }]) });
    expect(run(l, { q: { repo: BLOG, pr: 7, head: B } }).valid).toBe(true);
    expect(reasonOf(run(l, { q: { repo: BLOG, pr: 7, head: A } }))).toBe('sha_mismatch');
  });
  describe('modified list keeps the old signature -> invalid', () => {
    const mutate = fn => { const g = good(); g.entries = fn(g.entries.map(e => ({ ...e }))); return encodeGrant(g); };
    it.each(Object.entries({
      drop: es => es.slice(0, 2),
      add: es => sortE([...es, { repo: TOOLS, pr: 20, sha: A }]),
      swap_sha: es => { es[0].sha = 'e'.repeat(40); return es; },
      sha_one_bit: es => { es[0].sha = es[0].sha.slice(0, 39) + 'b'; return es; },
      swap_pr: es => { es[2].pr = 8; return es; },
    }))('%s', (_n, fn) => {
      const e = ENTRIES;
      const g = mutate(fn); const p = parseGrantLine(g);
      expect(p.ok).toBe(true); // structurally fine, only the signed list differs
      const entry = p.grant.entries[0];
      const r = run(g, { q: { repo: entry.repo, pr: entry.pr, head: entry.sha } });
      expect(r.valid).toBe(false);
      expect(r.reason).toBe('challenge_mismatch');
      expect(e.length).toBe(3);
    });
    it('reorder is rejected as unsorted', () => {
      const g = good(); g.entries = [g.entries[1], g.entries[0], g.entries[2]];
      expect(reasonOf(run(encodeGrant(g)))).toBe('unsorted_entries');
    });
  });
  it('11 entries invalid', () => {
    const eleven = sortE(Array.from({ length: 11 }, (_, i) => ({ repo: TOOLS, pr: i + 1, sha: A })));
    expect(reasonOf(run(line({ entries: eleven })))).toBe('too_many_entries');
  });
  it('zero entries invalid', () => expect(reasonOf(run(line({ entries: [] })))).toBe('malformed'));
  it('duplicate entries invalid (even with different sha)', () => {
    expect(reasonOf(run(line({ entries: [ENTRIES[0], ENTRIES[0]] })))).toBe('duplicate_entries');
    expect(reasonOf(run(line({ entries: [{ repo: TOOLS, pr: 7, sha: A }, { repo: TOOLS, pr: 7, sha: B }] })))).toBe('duplicate_entries');
  });
  it('unsorted entries invalid (signed that way)', () => {
    expect(reasonOf(run(line({ entries: [ENTRIES[1], ENTRIES[0], ENTRIES[2]] })))).toBe('unsorted_entries');
    expect(reasonOf(run(line({ entries: [{ repo: TOOLS, pr: 9, sha: A }, { repo: TOOLS, pr: 7, sha: B }] })))).toBe('unsorted_entries');
  });
  it('pr 10 sorts after pr 9 (numeric, not lexical)', () => {
    const es = [{ repo: TOOLS, pr: 9, sha: A }, { repo: TOOLS, pr: 10, sha: B }];
    expect(run(line({ entries: es }), { q: { pr: 10, head: B } }).valid).toBe(true);
  });
  it.each([
    ['unlisted repo', [{ repo: 'evil/repo', pr: 1, sha: A }]],
    ['short sha', [{ repo: TOOLS, pr: 1, sha: 'abc123' }]],
    ['non-hex sha', [{ repo: TOOLS, pr: 1, sha: 'z'.repeat(40) }]],
    ['uppercase sha', [{ repo: TOOLS, pr: 1, sha: 'A'.repeat(40) }]],
    ['pr zero', [{ repo: TOOLS, pr: 0, sha: A }]],
    ['pr string', [{ repo: TOOLS, pr: '1', sha: A }]],
    ['not an object', ['x']],
  ])('bad entry: %s', (_n, es) => {
    expect(run(line({ entries: es, challenge: b64u('x'.repeat(32)) })).valid).toBe(false);
    expect(parseGrantLine(encodeGrant({ ...good(), entries: es })).ok).toBe(false);
  });
  it('allowed repos are exactly the two', () => expect([...ALLOWED_REPOS].sort()).toEqual([BLOG, TOOLS].sort()));
  it('entries not an array is malformed', () => expect(reasonOf(run(encodeGrant({ ...good(), entries: 'x' })))).toBe('malformed'));
});

describe('AC4 push after grant', () => {
  it('grant for sha A invalid when PR head is sha B', () => {
    expect(run(line()).valid).toBe(true);
    expect(reasonOf(run(line(), { q: { head: B } }))).toBe('sha_mismatch');
  });
});

describe('AC5 replay', () => {
  it('PR 1 grant against PR 2', () => {
    const l = line({ entries: [{ repo: TOOLS, pr: 1, sha: A }] });
    expect(run(l, { q: { pr: 1 } }).valid).toBe(true);
    expect(run(l, { q: { pr: 2 } }).valid).toBe(false);
  });
  it('agent-tools grant against blog', () => {
    const l = line({ entries: [{ repo: TOOLS, pr: 7, sha: A }] });
    expect(run(l, { q: { repo: BLOG } }).valid).toBe(false);
  });
  it('tampered exp cannot extend a grant', () => {
    const g = good(); g.exp = '2026-12-21T11:30:00Z';
    expect(reasonOf(run(encodeGrant(g)))).toBe('challenge_mismatch');
  });
});

describe('AC6 injected clock', () => {
  const l = line();
  it('valid before exp, expired after, with the same grant', () => {
    expect(run(l, { q: { now: new Date('2026-12-20T12:00:00Z') } }).valid).toBe(true);
    expect(run(l, { q: { now: new Date('2026-12-21T10:59:59Z') } }).valid).toBe(true);
    expect(reasonOf(run(l, { q: { now: new Date('2026-12-21T11:00:01Z') } }))).toBe('expired');
  });
  it('24h window moves with the injected clock', () => {
    expect(reasonOf(run(l, { q: { now: new Date('2026-12-19T00:00:00Z') } }))).toBe('exp_too_far');
  });
  it('exactly 24h ahead is allowed', () => {
    expect(run(line({ exp: '2026-12-21T12:00:00Z' })).valid).toBe(true);
  });
  it('does not use the wall clock', () => {
    const real = Date.now; Date.now = () => { throw new Error('wall clock read'); };
    try { expect(run(l).valid).toBe(true); } finally { Date.now = real; }
  });
  it('refuses to run without a clock', () => {
    expect(() => verify(l, auth.credential, { ...query })).toThrow();
  });
});

describe('AC7 no new dependency, node:crypto only', () => {
  it('package.json has no runtime dependencies', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    expect(pkg.dependencies).toBeUndefined();
  });
  it('grant lib imports only node:crypto', () => {
    const src = readFileSync(new URL('../src/lib/grant.js', import.meta.url), 'utf8');
    const imports = [...src.matchAll(/(?:from|import\()\s*['"]([^'"]+)['"]/g)].map(m => m[1]);
    expect(imports.every(i => i === 'node:crypto')).toBe(true);
  });
});

describe('AC8 CLI exit codes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'grant-cli-'));
  const credPath = join(dir, 'credential.json');
  writeFileSync(credPath, JSON.stringify(auth.credential));
  const cli = new URL('../bin/grant-verify.mjs', import.meta.url).pathname;
  const exec = args => spawnSync('node', [cli, ...args], { encoding: 'utf8' });
  const flags = ['--repo', TOOLS, '--pr', '7', '--head', A, '--now', NOW.toISOString()];
  const gl = encodeGrant(good());
  it('exit 0 for valid line', () => { const r = exec([credPath, gl, ...flags]); expect(r.status).toBe(0); });
  it('exit 0 for another entry of the batch with its own head', () => {
    expect(exec([credPath, gl, '--repo', TOOLS, '--pr', '9', '--head', B, '--now', NOW.toISOString()]).status).toBe(0);
    expect(exec([credPath, gl, '--repo', BLOG, '--pr', '3', '--head', C, '--now', NOW.toISOString()]).status).toBe(0);
  });
  it('exit 0 for valid grant file', () => {
    const f = join(dir, 'grant.txt'); writeFileSync(f, `${gl}\n`);
    expect(exec([credPath, f, ...flags]).status).toBe(0);
  });
  it('exit 1 with reason on stderr', () => {
    const r = exec([credPath, gl, '--repo', TOOLS, '--pr', '7', '--head', B, '--now', NOW.toISOString()]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('sha_mismatch');
  });
  it('exit 1 for expired via --now', () => {
    const r = exec([credPath, gl, '--repo', TOOLS, '--pr', '7', '--head', A, '--now', '2026-12-22T00:00:00Z']);
    expect(r.status).toBe(1); expect(r.stderr).toContain('expired');
  });
  it('exit 1 for oversize file', () => {
    const f = join(dir, 'big.txt'); writeFileSync(f, 'x'.repeat(MAX_INPUT_BYTES + 10));
    const r = exec([credPath, f, ...flags]); expect(r.status).toBe(1); expect(r.stderr).toContain('input_too_large');
  });
  it.each([
    [[]], [[credPath]], [[credPath, gl]], [[credPath, gl, '--repo', TOOLS, '--pr', 'x', '--head', A]],
    [[credPath, gl, '--repo', TOOLS, '--pr', '7', '--head', A, '--now', 'garbage']],
    [[join(dir, 'missing.json'), gl, ...flags]], [[credPath, gl, ...flags, '--bogus']],
  ])('exit 2 usage error %#', args => { const r = exec(args); expect(r.status).toBe(2); expect(r.stderr.length).toBeGreaterThan(0); });
  it('cleanup', () => rmSync(dir, { recursive: true, force: true }));
});
