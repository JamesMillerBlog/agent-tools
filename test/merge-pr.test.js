// merge-pr: mocked gh (recorded argv, GraphQL fixtures). vitest.
import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync, chmodSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { main, bodyProblems, parseArgs, guarded } from '../bin/merge-pr.mjs';
import { encodeGrant } from '../src/lib/grant.js';
import { makeAuthenticator } from './fixtures/soft-authenticator.js';

const REPO = 'JamesMillerBlog/agent-tools';
const H1 = 'a'.repeat(40);
const H2 = 'b'.repeat(40);
const BODY = '## Summary\nAdds the merge script.\n\n## Verification\nTests pass, exit 0.\n\n## Risks\nNo bypass path exists.\n';
const NOW = Date.parse('2026-12-20T12:00:00Z');
const auth = makeAuthenticator({ rpId: 'grants.example', origin: 'https://grants.example', credentialId: 'cred-1' });
const grantLine = (sha = H1, pr = 7) => encodeGrant(auth.assert({ entries: [{ repo: REPO, pr, sha }], exp: '2026-12-20T14:00:00Z' }));

const check = (name, conclusion = 'SUCCESS', over = {}) => ({ __typename: 'CheckRun', name, status: 'COMPLETED', conclusion, completedAt: '2026-12-20T11:55:00Z', isRequired: true, checkSuite: { app: { databaseId: 15368 } }, ...over });
const gql = ({ number = 7, state = 'CLEAN', head = H1, body = BODY, checks, prState = 'OPEN', draft = false } = {}) => ({ data: { repository: { pullRequest: {
  number, state: prState, isDraft: draft, body, mergeable: 'MERGEABLE', mergeStateStatus: state, headRefOid: head, baseRefName: 'main', baseRefOid: 'c'.repeat(40),
  mergeCommit: prState === 'MERGED' ? { oid: 'd'.repeat(40) } : null,
  reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
  commits: { nodes: [{ commit: { oid: head, statusCheckRollup: { contexts: { nodes: checks ?? [check('test'), check('sdlc / grant-valid')] } } } }] } } } } });
const run = (id, status = 'completed', conclusion = 'success', t = '2026-12-20T11:55:00Z') => ({ id, status, conclusion, completed_at: status === 'completed' ? t : null });

// Scripted gh. `prs`: successive GraphQL responses (last repeats). `runs`: successive check-run lists (last repeats).
function fakeGh({ prs, runs = [[run(1)]], comments = [], credential = auth.credential, mergeOk = true, wfAfter = [{ databaseId: 5, status: 'completed', conclusion: 'success' }] }) {
  const calls = []; let gi = 0; let ri = 0; let dispatched = false;
  const gh = async args => {
    calls.push(args);
    const j = args.join(' ');
    expect(j).not.toMatch(/admin|bypass|force/i);
    const ok = o => ({ code: 0, stdout: typeof o === 'string' ? o : JSON.stringify(o), stderr: '' });
    if (args[0] === 'api' && args[1] === 'graphql') { const r = prs[Math.min(gi++, prs.length - 1)]; return ok(r); }
    if (j.includes('/check-runs?')) return ok({ check_runs: runs[Math.min(ri++, runs.length - 1)] });
    if (j.includes('grant-credential.json')) return ok(credential);
    if (j.includes('.sdlc/protected-paths')) return ok('.github/workflows/**\n.sdlc/**\nbin/grant-valid.mjs\n');
    if (j.includes('/pulls/') && j.includes('/files')) return ok([]);
    if (j.includes('/compare/')) return ok({ status: 'ahead', behind_by: 0 });
    if (j.includes('/issues/') && j.includes('/comments')) return ok(comments);
    if (j.includes('/rules/branches/main')) return ok([{ type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'test' }, { context: 'sdlc / grant-valid' }] } }]);
    if (j.includes('/commits?sha=main')) return ok([{}, {}]);
    if (j.includes('rule-suites')) return ok([]);
    if (args[0] === 'run' && args[1] === 'list') return ok(dispatched ? [{ databaseId: 4, status: 'completed', conclusion: 'success' }, ...wfAfter] : [{ databaseId: 4, status: 'completed', conclusion: 'success' }]);
    if (args[0] === 'workflow') { dispatched = true; return ok(''); }
    if (args[0] === 'pr' && args[1] === 'merge') return mergeOk ? ok('') : { code: 1, stdout: '', stderr: 'merge blocked' };
    return { code: 1, stdout: '', stderr: `unmocked: ${j}` };
  };
  return { gh, calls };
}
async function go(argv, f, extra = {}) {
  const out = []; const err = [];
  const code = await main(argv, { gh: f.gh, out: s => out.push(s), err: s => err.push(s), now: () => NOW, sleep: async () => { extra.tick?.(); NOW_SHIFT.v += 10_000; }, ...extra });
  return { code, out: out.join('\n'), err: err.join('\n') };
}
const NOW_SHIFT = { v: 0 };
const merged = (f) => f.calls.filter(c => c[0] === 'pr' && c[1] === 'merge');
const dispatches = f => f.calls.filter(c => c[0] === 'workflow');
const MERGED = gql({ prState: 'MERGED' });

describe('merge-pr', () => {
  it('CLEAN merges squash, pinned to head sha, no bypass flags, logs freshness', async () => {
    const f = fakeGh({ prs: [gql(), MERGED], comments: [{ id: 1, body: `<!-- ${grantLine()} -->` }] });
    const r = await go([REPO, '7'], f);
    expect(r.code).toBe(0);
    expect(merged(f)).toEqual([['pr', 'merge', '7', '-R', REPO, '--squash', '--match-head-commit', H1]]);
    expect(r.out).toContain(`merged ${REPO}#7 @ ${H1.slice(0, 7)}`);
    expect(r.err).toMatch(/freshness: last grant-valid success 2026-12-20T11:55:00Z \(300s ago\); main commits since then: 2/);
    expect(dispatches(f)).toHaveLength(0);
  });

  it('BLOCKED, grant-valid absent from rollup, verified grant: one dispatch then merges when fresh CLEAN', async () => {
    const f = fakeGh({
      prs: [gql({ state: 'BLOCKED', checks: [check('test')] }), gql({ state: 'BLOCKED', checks: [check('test')] }), gql({ state: 'CLEAN' }), MERGED],
      runs: [[]],
      comments: [{ id: 1, body: `Grant from James\n\n<!-- ${grantLine()} -->` }],
    });
    const r = await go([REPO, '7'], f, { now: () => NOW + NOW_SHIFT.v });
    expect(r.err).toContain('dispatched grant-valid.yml');
    expect(r.code).toBe(0);
    expect(dispatches(f)).toEqual([['workflow', 'run', 'grant-valid.yml', '-R', REPO, '--ref', 'main']]);
    expect(merged(f)).toHaveLength(1);
    expect(f.calls.indexOf(dispatches(f)[0])).toBeLessThan(f.calls.indexOf(merged(f)[0]));
  });

  it('stale-but-green grant-valid (49/52 shape): dispatch completes with no new check run, CLEAN, merges', async () => {
    const f = fakeGh({ prs: [gql({ state: 'BLOCKED' }), gql({ state: 'CLEAN' }), MERGED], runs: [[run(1)]], comments: [{ id: 1, body: `<!-- ${grantLine()} -->` }] });
    const r = await go([REPO, '7'], f, { now: () => NOW + NOW_SHIFT.v });
    expect(r.code).toBe(0);
    expect(dispatches(f)).toHaveLength(1);
    expect(merged(f)).toHaveLength(1);
  });

  it('BLOCKED while a refresh run is in progress at start: exits 1 immediately (no wait)', async () => {
    const f = fakeGh({ prs: [gql({ state: 'BLOCKED' })], runs: [[run(1, 'in_progress', null)]], comments: [{ id: 1, body: `<!-- ${grantLine()} -->` }] });
    const r = await go([REPO, '7'], f, { now: () => NOW + NOW_SHIFT.v });
    expect(r.code).toBe(1);
    expect(dispatches(f)).toHaveLength(0);
  });

  it('required context missing from the rollup: no dispatch, exit 1', async () => {
    const f = fakeGh({ prs: [gql({ state: 'BLOCKED', checks: [check('sdlc / grant-valid')] })], comments: [{ id: 1, body: `<!-- ${grantLine()} -->` }] });
    const r = await go([REPO, '7'], f);
    expect(r.code).toBe(1);
    expect(dispatches(f)).toHaveLength(0);
    expect(r.err).toContain('required context test is not green');
    expect(r.err).toContain('required check test: missing');
  });

  it('BLOCKED without a verified grant: no dispatch, non-zero, reasons', async () => {
    const f = fakeGh({ prs: [gql({ state: 'BLOCKED' })], comments: [{ id: 1, body: `<!-- ${grantLine(H2)} -->` }] });
    const r = await go([REPO, '7'], f);
    expect(r.code).toBe(1);
    expect(dispatches(f)).toHaveLength(0);
    expect(r.err).toMatch(/grant: no verified grant for the current head/);
    expect(r.err).toMatch(/mergeStateStatus BLOCKED/);
    expect(merged(f)).toHaveLength(0);
  });

  it('another required check failing: reasons listed, no dispatch, no merge', async () => {
    const f = fakeGh({ prs: [gql({ state: 'BLOCKED', checks: [check('test', 'FAILURE'), check('sdlc / grant-valid')] })], comments: [{ id: 1, body: `<!-- ${grantLine()} -->` }] });
    const r = await go([REPO, '7'], f);
    expect(r.code).toBe(1);
    expect(r.err).toContain('required check test: failure');
    expect(dispatches(f)).toHaveLength(0);
  });

  it('BLOCKED persists after dispatch: non-zero exit with reasons, never merges', async () => {
    const f = fakeGh({ prs: [gql({ state: 'BLOCKED' })], wfAfter: [{ databaseId: 5, status: 'in_progress', conclusion: null }], comments: [{ id: 1, body: `<!-- ${grantLine()} -->` }] });
    const r = await go([REPO, '7'], f, { now: () => NOW + NOW_SHIFT.v });
    expect(r.code).toBe(1);
    expect(dispatches(f)).toHaveLength(1);
    expect(r.err).toMatch(/BLOCKED: mergeStateStatus BLOCKED/);
    expect(merged(f)).toHaveLength(0);
  });

  it('head changes while waiting: abort, no merge', async () => {
    const f = fakeGh({ prs: [gql({ state: 'BLOCKED' }), gql({ state: 'BLOCKED' }), gql({ state: 'CLEAN', head: H2 })], comments: [{ id: 1, body: `<!-- ${grantLine()} -->` }], });
    const r = await go([REPO, '7'], f, { now: () => NOW + NOW_SHIFT.v });
    expect(r.code).toBe(1);
    expect(r.err).toContain('head changed');
    expect(merged(f)).toHaveLength(0);
  });

  it('exits 1 immediately while a grant-valid run is not completed, even when CLEAN', async () => {
    const f = fakeGh({ prs: [gql()], runs: [[run(1, 'in_progress', null)]] });
    const r = await go([REPO, '7'], f, { now: () => NOW + NOW_SHIFT.v });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/Waiting for grant|in_progress/i);
    expect(dispatches(f)).toHaveLength(0);
  });

  it('guard refuses admin/bypass/force argv before gh is spawned; real runs never contain them', async () => {
    let spawned = 0;
    const g = guarded(async () => { spawned++; return { code: 0, stdout: '', stderr: '' }; });
    for (const bad of [['pr', 'merge', '1', '--admin'], ['api', '-f', 'bypass_mode=always'], ['pr', 'merge', '--force']]) await expect(g(bad)).rejects.toThrow(/refused/);
    expect(spawned).toBe(0);
    await g(['pr', 'merge', '1', '--squash']);
    expect(spawned).toBe(1);
    const f = fakeGh({ prs: [gql(), MERGED], comments: [{ id: 1, body: `<!-- ${grantLine()} -->` }] });
    await go([REPO, '7'], f); // fakeGh asserts on every argv
    expect(merged(f)).toHaveLength(1);
  });

  it('empty or missing body sections block before any merge', async () => {
    for (const body of ['## Summary\n\n## Verification\n\n## Risks and follow-up\n', '## Summary\nSomething real here.\n', '', '<!-- x -->\n## Summary\nTBD\n## Verification\nTBD\n## Risks\nTBD']) {
      const f = fakeGh({ prs: [gql({ body })] });
      const r = await go([REPO, '7'], f);
      expect(r.code).toBe(1);
      expect(r.err).toMatch(/lacks a real/);
      expect(merged(f)).toHaveLength(0);
      expect(f.calls.filter(c => c[0] === 'workflow')).toHaveLength(0);
    }
    expect(bodyProblems(BODY)).toEqual([]);
  });

  it('draft, closed PR and GitHub merge refusal all exit 1', async () => {
    expect((await go([REPO, '7'], fakeGh({ prs: [gql({ draft: true })] }))).code).toBe(1);
    expect((await go([REPO, '7'], fakeGh({ prs: [gql({ prState: 'CLOSED' })] }))).code).toBe(1);
    expect((await go([REPO, '7'], fakeGh({ prs: [gql()], mergeOk: false }))).code).toBe(1);
  });

  it('usage errors exit 2', async () => {
    expect((await go(['nope', '7'], fakeGh({ prs: [] }))).code).toBe(2);
    expect((await go([REPO, '7', '--admin'], fakeGh({ prs: [] }))).code).toBe(2);
    expect(parseArgs([REPO, '7', '--timeout', '30', '--interval', '2'], {})).toMatchObject({ timeout: 30, interval: 2 });
  });

  it('wired through bin/merge-pr.sh with a fake gh on PATH (CLEAN)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mp-'));
    const log = join(dir, 'argv.log');
    writeFileSync(join(dir, 'resp.json'), JSON.stringify(gql()));
    writeFileSync(join(dir, 'merged.json'), JSON.stringify(MERGED));
    const freshLine = encodeGrant(auth.assert({ entries: [{ repo: REPO, pr: 7, sha: H1 }], exp: new Date(Date.now() + 3600_000).toISOString() }));
    writeFileSync(join(dir, 'cred.json'), JSON.stringify(auth.credential));
    writeFileSync(join(dir, 'comments.json'), JSON.stringify([{ id: 1, body: `<!-- ${freshLine} -->` }]));
    writeFileSync(join(dir, 'gh'), `#!/bin/sh
echo "$*" >> "${log}"
case "$1 $2" in
  "api graphql") if grep -q "pr merge" "${log}"; then cat "${dir}/merged.json"; else cat "${dir}/resp.json"; fi;;
  "pr merge") ;;
  "api repos/"*grant-credential.json*) cat "${dir}/cred.json";;
  "api repos/"*/comments*) cat "${dir}/comments.json";;
  "api repos/"*/compare/*) echo '{"status":"ahead","behind_by":0}';;
  "api repos/"*/check-runs*) echo '{"check_runs":[]}';;
  "api repos/"*.sdlc/protected-paths*) printf '%s\n' '.github/workflows/**' '.sdlc/**' 'bin/grant-valid.mjs';;
  *) echo '[]';;
esac
`);
    chmodSync(join(dir, 'gh'), 0o755);
    const r = spawnSync(resolve('bin/merge-pr.sh'), [REPO, '7'], { env: { ...process.env, PATH: `${dir}:${process.env.PATH}` }, encoding: 'utf8' });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('merged');
    expect(readFileSync(log, 'utf8')).toMatch(/pr merge 7 -R JamesMillerBlog\/agent-tools --squash --match-head-commit a{40}/);
  });
});
