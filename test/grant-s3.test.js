// S3.1 contract: passkey grant format and verifier. Acceptance criteria from the S3 plan, section 4.
import { describe, it, expect } from 'vitest';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifyGrant, buildChallenge, parseGrantLine, MAX_INPUT_BYTES } from '../src/lib/grant.js';
import { makeAuthenticator, encodeGrant, b64u, challengeFor } from './fixtures/soft-authenticator.js';

const NOW = new Date('2026-12-20T12:00:00Z');
const EXP = '2026-12-21T11:00:00Z'; // 23h ahead
const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const REPO = 'JamesMillerBlog/agent-tools';
const base = { repo: REPO, pr: 7, sha: SHA_A, exp: EXP };
const auth = makeAuthenticator();
const expected = { repo: REPO, pr: 7, sha: SHA_A };
const run = (line, over = {}) => verifyGrant({ input: line, credential: auth.credential, expected, now: NOW, ...over });
const reasonOf = r => (r.valid ? 'VALID' : r.reason);
const good = () => auth.assert(base);
const flipBit = (b64, byte) => { const buf = Buffer.from(b64, 'base64url'); buf[byte] ^= 1; return b64u(buf); };

describe('AC1 valid assertion', () => {
  it('is valid', () => {
    const r = run(encodeGrant(good()));
    expect(r.valid).toBe(true);
    expect(r.grant.sha).toBe(SHA_A);
  });
  it('ignores signature counter', () => expect(run(encodeGrant(auth.assert({ ...base, counter: 99 }))).valid).toBe(true));
  it('buildChallenge matches the spec string', () => expect(buildChallenge(base)).toBe(challengeFor(base)));
  it('parseGrantLine round-trips', () => expect(parseGrantLine(encodeGrant(good())).ok).toBe(true));
});

describe('AC2 distinct invalid reasons', () => {
  const other = makeAuthenticator({ credentialId: 'cred-1' }); // different key, same credential id
  const cases = {
    wrong_sha: () => encodeGrant(auth.assert({ ...base, sha: SHA_B })),
    wrong_pr: () => encodeGrant(auth.assert({ ...base, pr: 8 })),
    wrong_repo: () => encodeGrant(auth.assert({ ...base, repo: 'JamesMillerBlog/blog' })),
    expired: () => encodeGrant(auth.assert({ ...base, exp: '2026-12-20T11:59:59Z' })),
    exp_too_far: () => encodeGrant(auth.assert({ ...base, exp: '2026-12-21T12:00:01Z' })),
    bad_origin: () => encodeGrant(auth.assert({ ...base, clientOrigin: 'https://evil.example' })),
    bad_rpid_hash: () => encodeGrant(auth.assert({ ...base, rpIdHash: Buffer.alloc(32, 1) })),
    user_not_present: () => encodeGrant(auth.assert({ ...base, flags: 0x04 })),
    user_not_verified: () => encodeGrant(auth.assert({ ...base, flags: 0x01 })),
    bad_type: () => encodeGrant(auth.assert({ ...base, type: 'webauthn.create' })),
    cross_origin: () => encodeGrant(auth.assert({ ...base, crossOrigin: true })),
    challenge_mismatch: () => encodeGrant(auth.assert({ ...base, challenge: b64u('x'.repeat(32)) })),
    bad_signature_sig_bit: () => { const g = good(); g.signature = flipBit(g.signature, 10); return encodeGrant(g); },
    bad_signature_authdata_bit: () => { const g = good(); g.authenticatorData = flipBit(g.authenticatorData, 34); return encodeGrant(g); },
    bad_signature_clientdata_bit: () => { const g = good(); g.clientDataJSON = flipBit(g.clientDataJSON, 3); return encodeGrant(g); },
    bad_signature_other_key: () => encodeGrant(other.assert(base)),
    wrong_credential_id: () => encodeGrant(auth.assert({ ...base, credId: 'cred-2' })),
    malformed_base64: () => 'sdlc-grant-v1 !!!not*base64!!!',
    malformed_json: () => `sdlc-grant-v1 ${b64u('{not json')}`,
    malformed_prefix: () => `sdlc-grant-v2 ${b64u(JSON.stringify(good()))}`,
    malformed_fields: () => encodeGrant({ ...good(), signature: 5 }),
    malformed_inner_base64: () => encodeGrant({ ...good(), signature: '***' }),
    input_too_large: () => `sdlc-grant-v1 ${'A'.repeat(MAX_INPUT_BYTES + 1)}`,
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
    const r = run(cases[name]());
    expect(r.valid).toBe(false);
    expect(r.reason).toBe(expectReason[name]);
    expect(typeof r.detail).toBe('string');
  });
  it('distinct-reason set has no accidental collapse for the named conditions', () => {
    const named = ['wrong_sha', 'wrong_pr', 'wrong_repo', 'expired', 'exp_too_far', 'bad_origin', 'bad_rpid_hash',
      'user_not_present', 'user_not_verified', 'bad_type', 'cross_origin', 'challenge_mismatch', 'wrong_credential_id', 'input_too_large'];
    expect(new Set(named.map(n => expectReason[n])).size).toBe(named.length);
  });
  it('unknown key: credential without a public key', () => {
    expect(reasonOf(run(encodeGrant(good()), { credential: { ...auth.credential, publicKeyJwk: undefined } }))).toBe('unknown_key');
    expect(reasonOf(run(encodeGrant(good()), { credential: null }))).toBe('unknown_key');
  });
  it('non-ES256 key rejected', () => {
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ format: 'jwk' });
    const p384 = generateKeyPairSync('ec', { namedCurve: 'P-384' }).publicKey.export({ format: 'jwk' });
    for (const jwk of [rsa, p384, { ...auth.credential.publicKeyJwk, alg: 'RS256' }]) {
      expect(reasonOf(run(encodeGrant(good()), { credential: { ...auth.credential, publicKeyJwk: jwk } }))).toBe('unsupported_key');
    }
  });
  it('rejects oversize before parsing (no JSON parse attempted)', () => {
    const orig = JSON.parse; let called = false;
    JSON.parse = (...a) => { called = true; return orig(...a); };
    try { expect(run('x'.repeat(MAX_INPUT_BYTES + 1)).reason).toBe('input_too_large'); } finally { JSON.parse = orig; }
    expect(called).toBe(false);
  });
  it('rejects exp that is not an ISO timestamp', () => {
    expect(run(encodeGrant(auth.assert({ ...base, exp: 'tomorrow' }))).valid).toBe(false);
  });
});

describe('AC3 push after grant', () => {
  it('grant for sha A invalid when PR head is sha B', () => {
    const line = encodeGrant(auth.assert({ ...base, sha: SHA_A }));
    expect(run(line).valid).toBe(true);
    expect(reasonOf(run(line, { expected: { ...expected, sha: SHA_B } }))).toBe('sha_mismatch');
  });
});

describe('AC4 replay', () => {
  const line = encodeGrant(good());
  it('PR 1 grant against PR 2', () => {
    const l = encodeGrant(auth.assert({ ...base, pr: 1 }));
    expect(run(l, { expected: { ...expected, pr: 1 } }).valid).toBe(true);
    expect(run(l, { expected: { ...expected, pr: 2 } }).valid).toBe(false);
  });
  it('agent-tools grant against blog', () => {
    expect(run(line, { expected: { ...expected, repo: 'JamesMillerBlog/blog' } }).valid).toBe(false);
  });
  it('tampered claim fields cannot retarget a grant (signature binds them)', () => {
    const g = good(); g.pr = 8;
    expect(run(encodeGrant(g), { expected: { ...expected, pr: 8 } }).valid).toBe(false);
    const h = good(); h.repo = 'JamesMillerBlog/blog';
    expect(run(encodeGrant(h), { expected: { ...expected, repo: 'JamesMillerBlog/blog' } }).valid).toBe(false);
    const s = good(); s.sha = SHA_B;
    expect(run(encodeGrant(s), { expected: { ...expected, sha: SHA_B } }).valid).toBe(false);
    const e = good(); e.exp = '2026-12-21T11:30:00Z';
    expect(run(encodeGrant(e)).valid).toBe(false);
  });
});

describe('AC5 injected clock', () => {
  const line = encodeGrant(good());
  it('valid before exp, expired after, with the same grant', () => {
    expect(run(line, { now: new Date('2026-12-20T12:00:00Z') }).valid).toBe(true);
    expect(run(line, { now: new Date('2026-12-21T10:59:59Z') }).valid).toBe(true);
    expect(reasonOf(run(line, { now: new Date('2026-12-21T11:00:01Z') }))).toBe('expired');
  });
  it('24h window moves with the injected clock', () => {
    expect(reasonOf(run(line, { now: new Date('2026-12-19T00:00:00Z') }))).toBe('exp_too_far');
  });
  it('does not use the wall clock', () => {
    const real = Date.now; Date.now = () => { throw new Error('wall clock read'); };
    try { expect(run(line).valid).toBe(true); } finally { Date.now = real; }
  });
  it('refuses to run without a clock', () => {
    expect(() => verifyGrant({ input: line, credential: auth.credential, expected })).toThrow();
  });
});

describe('AC6 no new dependency, node:crypto only', () => {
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

describe('AC7 CLI exit codes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'grant-cli-'));
  const credPath = join(dir, 'credential.json');
  writeFileSync(credPath, JSON.stringify(auth.credential));
  const cli = new URL('../bin/grant-verify.mjs', import.meta.url).pathname;
  const exec = args => spawnSync('node', [cli, ...args], { encoding: 'utf8' });
  const flags = ['--repo', REPO, '--pr', '7', '--head', SHA_A, '--now', NOW.toISOString()];
  const line = encodeGrant(good());
  it('exit 0 for valid line', () => { const r = exec([credPath, line, ...flags]); expect(r.status).toBe(0); });
  it('exit 0 for valid grant file', () => {
    const f = join(dir, 'grant.txt'); writeFileSync(f, `${line}\n`);
    expect(exec([credPath, f, ...flags]).status).toBe(0);
  });
  it('exit 1 with reason on stderr', () => {
    const r = exec([credPath, line, '--repo', REPO, '--pr', '7', '--head', SHA_B, '--now', NOW.toISOString()]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('sha_mismatch');
  });
  it('exit 1 for expired via --now', () => {
    const r = exec([credPath, line, '--repo', REPO, '--pr', '7', '--head', SHA_A, '--now', '2026-12-22T00:00:00Z']);
    expect(r.status).toBe(1); expect(r.stderr).toContain('expired');
  });
  it('exit 1 for oversize file', () => {
    const f = join(dir, 'big.txt'); writeFileSync(f, 'x'.repeat(MAX_INPUT_BYTES + 10));
    const r = exec([credPath, f, ...flags]); expect(r.status).toBe(1); expect(r.stderr).toContain('input_too_large');
  });
  it.each([
    [[]], [[credPath]], [[credPath, line]], [[credPath, line, '--repo', REPO, '--pr', 'x', '--head', SHA_A]],
    [[credPath, line, '--repo', REPO, '--pr', '7', '--head', SHA_A, '--now', 'garbage']],
    [[join(dir, 'missing.json'), line, ...flags]], [[credPath, line, ...flags, '--bogus']],
  ])('exit 2 usage error %#', args => { const r = exec(args); expect(r.status).toBe(2); expect(r.stderr.length).toBeGreaterThan(0); });
  it('cleanup', () => rmSync(dir, { recursive: true, force: true }));
});
