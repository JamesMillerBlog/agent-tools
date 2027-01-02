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

describe('pr-sync-main regression fixes', () => {
  const TICKET = 'JAM-459';
  const BRANCH = 'sdlc/JAM-459/sync-main-fixes';
  const H2 = 'b'.repeat(40);

  function writeTestContract(dir, checkArgv = ['node', '-e', 'process.exit(0)']) {
    const file = join(dir, 'contract.md');
    const contract = {
      v: 1,
      'allowed-files': ['README.md'],
      requirements: [
        {
          id: 'REQ-FIX-1',
          claim: 'Regression check',
          check: checkArgv,
        },
      ],
    };
    writeFileSync(
      file,
      `Contract for ${TICKET}.\n\n## Proof contract\n\n\`\`\`json\n${JSON.stringify(contract, null, 2)}\n\`\`\`\n`,
    );
    return file;
  }

  function makeSyncDeps({ dir, contractPath, git, prBody = BODY, apiRequest, uploadProofs, runProof }) {
    const defaultApi = async (method, path, body) => {
      if (method === 'GET' && path.includes('/pulls/')) {
        return {
          state: 'open',
          draft: false,
          body: prBody,
          head: { sha: H1, ref: BRANCH, repo: { full_name: REPO } },
          base: { ref: 'main', repo: { full_name: REPO } },
        };
      }
      if (method === 'PATCH') return { ok: true, body };
      throw new Error(`unexpected ${method} ${path}`);
    };
    return {
      api: { request: apiRequest ?? defaultApi },
      repo: { owner: 'JamesMillerBlog', name: 'agent-tools', repo: REPO },
      options: { number: 901, contract: contractPath, base: 'main', lease: '', maxRetries: 1, dryRun: false },
      ctx: { cwd: dir, env: {}, json: true, stdout: () => {}, stderr: () => {} },
      runGit: git,
      readAttest: async () => {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      },
      privacy: async () => {},
      renderBody: (tpl, _t, _r, links, attest) => `${tpl}\n${attest}\n${links.join('\n')}`,
      uploadProofs: uploadProofs ?? (async () => []),
      validateTicketConventions: () => ({ ok: true }),
      attestationBlock: async () => '',
      buildAttestation: async (_r, h) => `<!-- sdlc:attestation repo=${REPO} head=${h} -->`,
      ...(runProof ? { runProof } : {}),
    };
  }

  it('defaultRunProof supplies --source to src/commands/proof.js without failing parseRun', async () => {
    const { runSyncMain } = await import('../src/lib/pr-sync-main.js');
    const dir = mkdtempSync(join(tmpdir(), 'sync-src-'));
    writeFileSync(join(dir, 'README.md'), 'hello\nworld\n');
    const contractPath = writeTestContract(dir, ['node', 'README.md']);
    let localHead = H1;
    let lastFetch = '';
    const git = async (args) => {
      if (args[0] === 'fetch') { lastFetch = args.at(-1); return ''; }
      if (args[0] === 'rev-parse') {
        if (args.at(-1) === 'FETCH_HEAD') return lastFetch === BRANCH ? H1 : 'c'.repeat(40);
        return localHead;
      }
      if (args[0] === 'status') return '';
      if (args[0] === 'for-each-ref') return '';
      if (args[0] === 'merge-base') throw new Error('not ancestor');
      if (args.includes('merge')) { localHead = H2; return ''; }
      if (args[0] === 'log') return `Merge main into ${BRANCH}\n\nTicket: ${TICKET}\n`;
      return '';
    };
    const res = await runSyncMain(makeSyncDeps({ dir, contractPath, git }));
    expect(res.exitCode).toBe(1);
    expect(res.data?.status).toBe('PROOF_FAILED');
    expect(res.errors.join(' ')).not.toMatch(/--source is required/);
  });

  it('refuses dirty working tree and unpublished local branch commits before resetting', async () => {
    const { runSyncMain } = await import('../src/lib/pr-sync-main.js');
    const dir = mkdtempSync(join(tmpdir(), 'sync-dirty-'));
    const remoteDir = join(dir, 'remote.git');
    const workDir = join(dir, 'work');
    const runRealGit = (args, cwd) => {
      const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
      return r.stdout;
    };
    runRealGit(['init', '--bare', '-b', 'main', remoteDir], dir);
    runRealGit(['clone', remoteDir, workDir], dir);
    runRealGit(['config', 'user.name', 'Test'], workDir);
    runRealGit(['config', 'user.email', 'test@example.com'], workDir);
    writeFileSync(join(workDir, 'README.md'), 'base\n');
    runRealGit(['add', 'README.md'], workDir);
    runRealGit(['commit', '-m', 'base'], workDir);
    runRealGit(['push', 'origin', 'main'], workDir);
    runRealGit(['checkout', '-b', BRANCH], workDir);
    writeFileSync(join(workDir, 'feature.txt'), 'v1\n');
    runRealGit(['add', 'feature.txt'], workDir);
    runRealGit(['commit', '-m', `feat\n\nTicket: ${TICKET}`], workDir);
    const remotePrHead = runRealGit(['rev-parse', 'HEAD'], workDir).trim();
    runRealGit(['push', 'origin', BRANCH], workDir);

    const contractPath = writeTestContract(dir);
    const realGit = async (args, ctx) => runRealGit(args, ctx.cwd);
    const api = async (method, path) => {
      if (method === 'GET' && path.includes('/pulls/')) {
        return {
          state: 'open',
          draft: false,
          body: BODY,
          head: { sha: remotePrHead, ref: BRANCH, repo: { full_name: REPO } },
          base: { ref: 'main', repo: { full_name: REPO } },
        };
      }
      return { ok: true };
    };

    // Dirty tracked file must be refused and preserved
    writeFileSync(join(workDir, 'README.md'), 'uncommitted edit\n');
    const dirtyRes = await runSyncMain(makeSyncDeps({ dir: workDir, contractPath, git: realGit, apiRequest: api }));
    expect(dirtyRes.exitCode).toBe(1);
    expect(dirtyRes.data?.status).toBe('DIRTY_WORKTREE');
    expect(dirtyRes.errors.join(' ')).toMatch(/uncommitted tracked changes/i);
    expect(readFileSync(join(workDir, 'README.md'), 'utf8')).toBe('uncommitted edit\n');

    // Commit the change locally (unpublished ahead commit) -> must be refused and preserved
    runRealGit(['add', 'README.md'], workDir);
    runRealGit(['commit', '-m', 'local unpublished'], workDir);
    const localAheadSha = runRealGit(['rev-parse', 'HEAD'], workDir).trim();
    const aheadRes = await runSyncMain(makeSyncDeps({ dir: workDir, contractPath, git: realGit, apiRequest: api }));
    expect(aheadRes.exitCode).toBe(1);
    expect(aheadRes.data?.status).toBe('LOCAL_AHEAD');
    expect(aheadRes.errors.join(' ')).toMatch(/unpublished commits/i);
    expect(runRealGit(['rev-parse', 'HEAD'], workDir).trim()).toBe(localAheadSha);
  });

  it('resumes interrupted proof upload and PATCH before returning UP_TO_DATE', async () => {
    const { runSyncMain } = await import('../src/lib/pr-sync-main.js');
    const dir = mkdtempSync(join(tmpdir(), 'sync-resume-'));
    const contractPath = writeTestContract(dir);
    let remoteHead = H1;
    let uploadAttempts = 0;
    let patchAttempts = 0;
    let lastFetch = '';
    const git = async (args) => {
      if (args[0] === 'fetch') { lastFetch = args.at(-1); return ''; }
      if (args[0] === 'rev-parse') {
        if (args.at(-1) === 'FETCH_HEAD') return lastFetch === BRANCH ? remoteHead : 'c'.repeat(40);
        return remoteHead;
      }
      if (args[0] === 'status') return '';
      if (args[0] === 'for-each-ref') return '';
      if (args[0] === 'merge-base') {
        if (remoteHead === H1) throw new Error('not ancestor');
        return '';
      }
      if (args.includes('merge')) { remoteHead = H2; return ''; }
      if (args[0] === 'push') return '';
      if (args[0] === 'log') return `Merge main into ${BRANCH}\n\nTicket: ${TICKET}\n`;
      return '';
    };
    const prNumber = 999881;
    const validPrBody =
      `## Summary\nSyncs PR branch with main for ${TICKET}.\n\n` +
      `## Verification\nRan npx vitest run test/merge-pr.test.js; exited 0.\n\n` +
      `## Risks\nBounded retry and non-force push only.\n\nTicket: [${TICKET}]\n`;
    const apiRequest = async (method, path) => {
      if (method === 'GET' && path.includes('/pulls/')) {
        return {
          state: 'open',
          draft: false,
          body: validPrBody,
          head: { sha: remoteHead, ref: BRANCH, repo: { full_name: REPO } },
          base: { ref: 'main', repo: { full_name: REPO } },
        };
      }
      if (method === 'PATCH') {
        patchAttempts++;
        if (patchAttempts === 1) throw new Error('transient patch failure');
        return { ok: true };
      }
      throw new Error(`unexpected ${method} ${path}`);
    };
    const uploadProofs = async () => {
      uploadAttempts++;
      if (uploadAttempts === 1) throw new Error('transient upload failure');
      return ['https://example.invalid/proof-1.txt'];
    };
    const makeOpts = () => ({
      ...makeSyncDeps({ dir, contractPath, git, prBody: validPrBody, apiRequest, uploadProofs, runProof: async () => ({ ok: true, path: null }) }),
      options: { number: prNumber, contract: contractPath, base: 'main', lease: '', maxRetries: 1, dryRun: false },
    });

    // 1. Push succeeds, uploadProofs fails
    await expect(runSyncMain(makeOpts())).rejects.toThrow('transient upload failure');
    expect(remoteHead).toBe(H2);
    expect(uploadAttempts).toBe(1);
    expect(patchAttempts).toBe(0);

    // 2. Retry resumes uploadProofs (succeeds), PATCH fails once (links persisted)
    await expect(runSyncMain(makeOpts())).rejects.toThrow('transient patch failure');
    expect(uploadAttempts).toBe(2);
    expect(patchAttempts).toBe(1);

    // 3. Retry skips re-upload and completes PATCH
    const resumed = await runSyncMain(makeOpts());
    expect(resumed.exitCode).toBe(0);
    expect(resumed.data?.status).toBe('UPDATED');
    expect(resumed.data?.resumed).toBe(true);
    expect(uploadAttempts).toBe(2);
    expect(patchAttempts).toBe(2);

    // 4. Subsequent run with no pending state returns UP_TO_DATE
    const noop = await runSyncMain(makeOpts());
    expect(noop.exitCode).toBe(0);
    expect(noop.data?.status).toBe('UP_TO_DATE');
    expect(uploadAttempts).toBe(2);
    expect(patchAttempts).toBe(2);
  });

  it('includes --contract <path> in sync-main recovery messages and gives manual conflict guidance', async () => {
    const { checkBranchUpToDate } = await import('../bin/merge-pr.mjs');
    const { checkUpToDateWithBase } = await import('../bin/grant-request.mjs');

    const conflict = await checkBranchUpToDate({
      gh: async () => ({ code: 0, stdout: '{}', stderr: '' }),
      repo: REPO,
      pr: { number: 210, baseRefName: 'main', mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' },
      head: H1,
    });
    expect(conflict.ok).toBe(false);
    expect(conflict.why).not.toMatch(/sync-main/);
    expect(conflict.why).toMatch(/resolve conflicts manually/i);
    expect(conflict.why).toMatch(/fresh proofs/i);

    const behind = await checkBranchUpToDate({
      gh: async () => ({ code: 0, stdout: '{}', stderr: '' }),
      repo: REPO,
      pr: { number: 210, baseRefName: 'main', mergeStateStatus: 'BEHIND' },
      head: H1,
    });
    expect(behind.why).toContain('sdlc pr sync-main 210 --contract <path>');

    const cmpErr = await checkBranchUpToDate({
      gh: async () => ({ code: 1, stdout: '', stderr: 'boom' }),
      repo: REPO,
      pr: { number: 210, baseRefName: 'main', mergeStateStatus: 'CLEAN' },
      head: H1,
    });
    expect(cmpErr.why).toContain('sdlc pr sync-main 210 --contract <path>');

    const behindBy = await checkBranchUpToDate({
      gh: async () => ({ code: 0, stdout: JSON.stringify({ behind_by: 2 }), stderr: '' }),
      repo: REPO,
      pr: { number: 210, baseRefName: 'main', mergeStateStatus: 'CLEAN' },
      head: H1,
    });
    expect(behindBy.why).toContain('sdlc pr sync-main 210 --contract <path>');

    await expect(
      checkUpToDateWithBase(async () => ({}), REPO, 210, { base: { ref: 'main' }, mergeable_state: 'behind' }, H1),
    ).rejects.toThrow('sdlc pr sync-main 210 --contract <path>');

    await expect(
      checkUpToDateWithBase(async () => { throw new Error('502'); }, REPO, 210, { base: { ref: 'main' }, mergeable_state: 'clean' }, H1),
    ).rejects.toThrow('sdlc pr sync-main 210 --contract <path>');

    await expect(
      checkUpToDateWithBase(async () => ({}), REPO, 210, { base: { ref: 'main' }, mergeable_state: 'clean' }, H1),
    ).rejects.toThrow('sdlc pr sync-main 210 --contract <path>');

    await expect(
      checkUpToDateWithBase(async () => ({ behind_by: 3 }), REPO, 210, { base: { ref: 'main' }, mergeable_state: 'clean' }, H1),
    ).rejects.toThrow('sdlc pr sync-main 210 --contract <path>');
  });

  it('preserves concurrent tracked edits when a proof fails instead of running reset --hard', async () => {
    const { runSyncMain } = await import('../src/lib/pr-sync-main.js');
    const dir = mkdtempSync(join(tmpdir(), 'sync-preserve-edit-'));
    const remoteDir = join(dir, 'remote.git');
    const workDir = join(dir, 'work');
    const runRealGit = (args, cwd) => {
      const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
      return r.stdout;
    };
    runRealGit(['init', '--bare', '-b', 'main', remoteDir], dir);
    runRealGit(['clone', remoteDir, workDir], dir);
    runRealGit(['config', 'user.name', 'Test'], workDir);
    runRealGit(['config', 'user.email', 'test@example.com'], workDir);
    writeFileSync(join(workDir, 'README.md'), 'base\n');
    runRealGit(['add', 'README.md'], workDir);
    runRealGit(['commit', '-m', 'base'], workDir);
    runRealGit(['push', 'origin', 'main'], workDir);

    runRealGit(['checkout', '-b', BRANCH], workDir);
    writeFileSync(join(workDir, 'feature.txt'), 'v1\n');
    runRealGit(['add', 'feature.txt'], workDir);
    runRealGit(['commit', '-m', `feat\n\nTicket: ${TICKET}`], workDir);
    const remotePrHead = runRealGit(['rev-parse', 'HEAD'], workDir).trim();
    runRealGit(['push', 'origin', BRANCH], workDir);

    // Advance main so sync-main must create a merge commit
    runRealGit(['checkout', 'main'], workDir);
    writeFileSync(join(workDir, 'main-only.txt'), 'm1\n');
    runRealGit(['add', 'main-only.txt'], workDir);
    runRealGit(['commit', '-m', 'advance main'], workDir);
    runRealGit(['push', 'origin', 'main'], workDir);
    runRealGit(['checkout', BRANCH], workDir);

    const contractPath = writeTestContract(dir);
    const gitCalls = [];
    const realGit = async (args, ctx) => {
      gitCalls.push(args);
      return runRealGit(args, ctx.cwd);
    };
    const api = async (method, path) => {
      if (method === 'GET' && path.includes('/pulls/')) {
        return {
          state: 'open',
          draft: false,
          body: BODY,
          head: { sha: remotePrHead, ref: BRANCH, repo: { full_name: REPO } },
          base: { ref: 'main', repo: { full_name: REPO } },
        };
      }
      return { ok: true };
    };

    const res = await runSyncMain(makeSyncDeps({
      dir: workDir,
      contractPath,
      git: realGit,
      apiRequest: api,
      runProof: async () => {
        // Simulate concurrent tracked edit during proof run
        writeFileSync(join(workDir, 'README.md'), 'concurrent edit\n');
        return { ok: false, message: 'boom' };
      },
    }));

    expect(res.exitCode).toBe(1);
    expect(res.data?.status).toBe('PROOF_FAILED');
    expect(res.errors.join(' ')).toMatch(/preserve local changes/i);
    expect(readFileSync(join(workDir, 'README.md'), 'utf8')).toBe('concurrent edit\n');
    expect(gitCalls.some((c) => c[0] === 'reset' && c[1] === '--hard')).toBe(false);
  });

  it('checks pre-push ancestry against newHead and refuses push if HEAD moved during fetch', async () => {
    const { runSyncMain } = await import('../src/lib/pr-sync-main.js');
    const dir = mkdtempSync(join(tmpdir(), 'sync-prepush-head-'));
    const contractPath = writeTestContract(dir);
    const MAIN_1 = '1'.repeat(40);
    const MAIN_2 = '2'.repeat(40);
    const OTHER_HEAD = '9'.repeat(40);
    let localHead = H1;
    let lastFetch = '';
    let mainFetchCount = 0;
    let pushCount = 0;
    const ancestryTargets = [];
    const git = async (args) => {
      if (args[0] === 'fetch') {
        lastFetch = args.at(-1);
        if (lastFetch === 'main') {
          mainFetchCount++;
          // Simulate concurrent actor merging advanced main into local HEAD during pre-push fetch
          if (mainFetchCount === 2) localHead = OTHER_HEAD;
        }
        return '';
      }
      if (args[0] === 'rev-parse') {
        if (args.at(-1) === 'FETCH_HEAD') {
          return lastFetch === BRANCH ? H1 : (mainFetchCount >= 2 ? MAIN_2 : MAIN_1);
        }
        return localHead;
      }
      if (args[0] === 'status') return '';
      if (args[0] === 'for-each-ref') return '';
      if (args[0] === 'merge-base') {
        const target = args.at(-1);
        ancestryTargets.push(target);
        if (target === OTHER_HEAD) return '';
        throw new Error('not ancestor');
      }
      if (args.includes('merge')) { localHead = H2; return ''; }
      if (args[0] === 'push') { pushCount++; return ''; }
      if (args[0] === 'log') return `Merge main into ${BRANCH}\n\nTicket: ${TICKET}\n`;
      return '';
    };

    const res = await runSyncMain(makeSyncDeps({
      dir,
      contractPath,
      git,
      runProof: async () => ({ ok: true, path: null }),
    }));

    expect(res.exitCode).toBe(1);
    expect(res.data?.status).toBe('HEAD_DRIFT');
    expect(pushCount).toBe(0);
    expect(ancestryTargets).not.toContain(OTHER_HEAD);
  });

  it('preserves untracked file matching removed path when proof fails', async () => {
    const { runSyncMain } = await import('../src/lib/pr-sync-main.js');
    const dir = mkdtempSync(join(tmpdir(), 'sync-untracked-'));
    const remoteDir = join(dir, 'remote.git');
    const workDir = join(dir, 'work');
    const runRealGit = (args, cwd) => {
      const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
      return r.stdout;
    };
    runRealGit(['init', '--bare', '-b', 'main', remoteDir], dir);
    runRealGit(['clone', remoteDir, workDir], dir);
    runRealGit(['config', 'user.name', 'Test'], workDir);
    runRealGit(['config', 'user.email', 'test@example.com'], workDir);
    writeFileSync(join(workDir, 'removed.txt'), 'original\n');
    runRealGit(['add', 'removed.txt'], workDir);
    runRealGit(['commit', '-m', 'base'], workDir);
    runRealGit(['push', 'origin', 'main'], workDir);
    runRealGit(['checkout', '-b', BRANCH], workDir);
    writeFileSync(join(workDir, 'feature.txt'), 'feat\n');
    runRealGit(['add', 'feature.txt'], workDir);
    runRealGit(['commit', '-m', `feat\n\nTicket: ${TICKET}`], workDir);
    const remotePrHead = runRealGit(['rev-parse', 'HEAD'], workDir).trim();
    runRealGit(['push', 'origin', BRANCH], workDir);
    runRealGit(['checkout', 'main'], workDir);
    runRealGit(['rm', 'removed.txt'], workDir);
    runRealGit(['commit', '-m', 'remove file'], workDir);
    runRealGit(['push', 'origin', 'main'], workDir);
    runRealGit(['checkout', BRANCH], workDir);

    const contractPath = writeTestContract(dir);
    const realGit = async (args, ctx) => runRealGit(args, ctx.cwd);
    const api = async (method, path) => {
      if (method === 'GET' && path.includes('/pulls/')) {
        return {
          state: 'open',
          draft: false,
          body: BODY,
          head: { sha: remotePrHead, ref: BRANCH, repo: { full_name: REPO } },
          base: { ref: 'main', repo: { full_name: REPO } },
        };
      }
      return { ok: true };
    };

    const res = await runSyncMain(makeSyncDeps({
      dir: workDir,
      contractPath,
      git: realGit,
      apiRequest: api,
      runProof: async () => {
        writeFileSync(join(workDir, 'removed.txt'), 'user untracked data\n');
        return { ok: false, message: 'boom' };
      },
    }));

    expect(res.exitCode).toBe(1);
    expect(res.data?.status).toBe('PROOF_FAILED');
    expect(readFileSync(join(workDir, 'removed.txt'), 'utf8')).toBe('user untracked data\n');
    expect(res.errors.join(' ')).toMatch(/left checkout at/);
  });

  it('refuses retry reset if a tracked file is edited during retry fetch', async () => {
    const { runSyncMain } = await import('../src/lib/pr-sync-main.js');
    const dir = mkdtempSync(join(tmpdir(), 'sync-retry-dirty-'));
    const remoteDir = join(dir, 'remote.git');
    const workDir = join(dir, 'work');
    const otherDir = join(dir, 'other');
    const runRealGit = (args, cwd) => {
      const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
      return r.stdout;
    };
    runRealGit(['init', '--bare', '-b', 'main', remoteDir], dir);
    runRealGit(['clone', remoteDir, workDir], dir);
    runRealGit(['config', 'user.name', 'Test'], workDir);
    runRealGit(['config', 'user.email', 'test@example.com'], workDir);
    writeFileSync(join(workDir, 'tracked.txt'), 'v1\n');
    runRealGit(['add', 'tracked.txt'], workDir);
    runRealGit(['commit', '-m', 'base'], workDir);
    runRealGit(['push', 'origin', 'main'], workDir);
    runRealGit(['checkout', '-b', BRANCH], workDir);
    writeFileSync(join(workDir, 'feature.txt'), 'feat\n');
    runRealGit(['add', 'feature.txt'], workDir);
    runRealGit(['commit', '-m', `feat\n\nTicket: ${TICKET}`], workDir);
    const remotePrHead = runRealGit(['rev-parse', 'HEAD'], workDir).trim();
    runRealGit(['push', 'origin', BRANCH], workDir);

    runRealGit(['clone', remoteDir, otherDir], dir);
    runRealGit(['config', 'user.name', 'Other'], otherDir);
    runRealGit(['config', 'user.email', 'other@example.com'], otherDir);
    writeFileSync(join(otherDir, 'main1.txt'), 'm1\n');
    runRealGit(['add', 'main1.txt'], otherDir);
    runRealGit(['commit', '-m', 'main1'], otherDir);
    runRealGit(['push', 'origin', 'main'], otherDir);

    const contractPath = writeTestContract(dir);
    let mainFetchCount = 0;
    const git = async (args, ctx) => {
      if (args[0] === 'fetch' && args.at(-1) === 'main') {
        mainFetchCount++;
        if (mainFetchCount === 3) {
          writeFileSync(join(workDir, 'tracked.txt'), 'user edit during retry fetch\n');
        }
      }
      return runRealGit(args, ctx.cwd);
    };
    const api = async (method, path) => {
      if (method === 'GET' && path.includes('/pulls/')) {
        return {
          state: 'open',
          draft: false,
          body: BODY,
          head: { sha: remotePrHead, ref: BRANCH, repo: { full_name: REPO } },
          base: { ref: 'main', repo: { full_name: REPO } },
        };
      }
      return { ok: true };
    };

    const res = await runSyncMain({
      ...makeSyncDeps({
        dir: workDir,
        contractPath,
        git,
        apiRequest: api,
        runProof: async () => {
          if (mainFetchCount === 1) {
            writeFileSync(join(otherDir, 'main2.txt'), 'm2\n');
            runRealGit(['add', 'main2.txt'], otherDir);
            runRealGit(['commit', '-m', 'main2'], otherDir);
            runRealGit(['push', 'origin', 'main'], otherDir);
          }
          return { ok: true, path: null };
        },
      }),
      options: { number: 901, contract: contractPath, base: 'main', lease: '', maxRetries: 1, dryRun: true },
    });

    expect(res.exitCode).toBe(1);
    expect(res.data?.status).toBe('DIRTY_WORKTREE');
    expect(readFileSync(join(workDir, 'tracked.txt'), 'utf8')).toBe('user edit during retry fetch\n');
  });

  it('restores command merge when pre-push fetch throws so next run succeeds', async () => {
    const { runSyncMain } = await import('../src/lib/pr-sync-main.js');
    const dir = mkdtempSync(join(tmpdir(), 'sync-fetch-throw-'));
    const remoteDir = join(dir, 'remote.git');
    const workDir = join(dir, 'work');
    const runRealGit = (args, cwd) => {
      const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
      return r.stdout;
    };
    runRealGit(['init', '--bare', '-b', 'main', remoteDir], dir);
    runRealGit(['clone', remoteDir, workDir], dir);
    runRealGit(['config', 'user.name', 'Test'], workDir);
    runRealGit(['config', 'user.email', 'test@example.com'], workDir);
    writeFileSync(join(workDir, 'README.md'), 'base\n');
    runRealGit(['add', 'README.md'], workDir);
    runRealGit(['commit', '-m', 'base'], workDir);
    runRealGit(['push', 'origin', 'main'], workDir);
    runRealGit(['checkout', '-b', BRANCH], workDir);
    writeFileSync(join(workDir, 'feature.txt'), 'feat\n');
    runRealGit(['add', 'feature.txt'], workDir);
    runRealGit(['commit', '-m', `feat\n\nTicket: ${TICKET}`], workDir);
    const remotePrHead = runRealGit(['rev-parse', 'HEAD'], workDir).trim();
    runRealGit(['push', 'origin', BRANCH], workDir);
    runRealGit(['checkout', 'main'], workDir);
    writeFileSync(join(workDir, 'README.md'), 'base2\n');
    runRealGit(['add', 'README.md'], workDir);
    runRealGit(['commit', '-m', 'base2'], workDir);
    runRealGit(['push', 'origin', 'main'], workDir);
    runRealGit(['checkout', BRANCH], workDir);

    const contractPath = writeTestContract(dir);
    let mainFetchCount = 0;
    const git = async (args, ctx) => {
      if (args[0] === 'fetch' && args.at(-1) === 'main') {
        mainFetchCount++;
        if (mainFetchCount === 2) throw new Error('transient network failure');
      }
      return runRealGit(args, ctx.cwd);
    };
    const api = async (method, path) => {
      if (method === 'GET' && path.includes('/pulls/')) {
        return {
          state: 'open',
          draft: false,
          body: BODY,
          head: { sha: remotePrHead, ref: BRANCH, repo: { full_name: REPO } },
          base: { ref: 'main', repo: { full_name: REPO } },
        };
      }
      return { ok: true };
    };

    await expect(runSyncMain({
      ...makeSyncDeps({
        dir: workDir,
        contractPath,
        git,
        apiRequest: api,
        runProof: async () => ({ ok: true, path: null }),
      }),
      options: { number: 901, contract: contractPath, base: 'main', lease: '', maxRetries: 1, dryRun: true },
    })).rejects.toThrow(/transient network failure/);

    expect(runRealGit(['rev-parse', 'HEAD'], workDir).trim()).toBe(remotePrHead);

    const second = await runSyncMain({
      ...makeSyncDeps({
        dir: workDir,
        contractPath,
        git: async (args, ctx) => runRealGit(args, ctx.cwd),
        apiRequest: api,
        runProof: async () => ({ ok: true, path: null }),
      }),
      options: { number: 901, contract: contractPath, base: 'main', lease: '', maxRetries: 1, dryRun: true },
    });
    expect(second.exitCode).toBe(0);
    expect(second.data?.status).toBe('DRY_RUN');
  });
});
