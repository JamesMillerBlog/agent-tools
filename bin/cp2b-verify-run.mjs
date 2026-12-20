// Run ONLY inside an sdlc recipe container, AFTER the CP2b patches have landed.
// Opens a throwaway app PR, waits for the grant-valid workflow run it triggers
// (workflow_run after "sdlc"), and asserts: run completed, conclusion success
// (never startup_failure), and the Actions-pinned "sdlc / grant-valid" check was
// published on the head SHA. It never merges, never grants, and cleans up.
import { readFileSync, existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { githubClient, CONTEXT, ACTIONS_APP_ID } from './grant-valid.mjs';

const WORKFLOW = 'grant-valid.yml';

export async function verify(api, repo, { now = () => Date.now(), sleep = ms => new Promise(r => setTimeout(r, ms)), timeoutMs = 15 * 60_000, pollMs = 15_000, log = () => {} } = {}) {
  const root = `/repos/${repo}`;
  const stamp = now();
  const branch = `cp2b-verify-${stamp}`;
  const main = await api(`${root}/git/ref/heads/main`);
  await api(`${root}/git/refs`, 'POST', { ref: `refs/heads/${branch}`, sha: main.object.sha });
  let number;
  try {
    await api(`${root}/contents/docs/${branch}.md`, 'PUT', { message: 'docs: CP2b verify throwaway', branch,
      content: Buffer.from('CP2b workflow verification throwaway. Never merge.\n').toString('base64') });
    const pr = await api(`${root}/pulls`, 'POST', { title: 'CP2b verify run (throwaway, do not merge)', head: branch, base: 'main',
      body: 'Throwaway app PR proving the grant-valid workflow starts. No grant. Closed automatically.' });
    number = pr.number;
    const sha = pr.head.sha;
    log(`opened PR ${number} at ${sha}`);
    const deadline = now() + timeoutMs;
    let run;
    let check;
    for (;;) {
      const runs = await api(`${root}/actions/workflows/${WORKFLOW}/runs?head_sha=${sha}&per_page=20`);
      const mine = (runs.workflow_runs ?? []).filter(item => item.head_sha === sha && item.event !== 'workflow_dispatch');
      run = mine.find(item => item.status === 'completed') ?? mine[0];
      if (run?.status === 'completed') {
        if (run.conclusion === 'startup_failure') return { ok: false, reason: 'workflow run ended startup_failure', run: run.id, event: run.event };
        const checks = await api(`${root}/commits/${sha}/check-runs?per_page=100`);
        check = checks.check_runs.find(item => item.name === CONTEXT && item.app?.id === ACTIONS_APP_ID);
        if (run.conclusion === 'success' && check?.status === 'completed') break;
        if (run.conclusion !== 'success') return { ok: false, reason: `workflow run conclusion ${run.conclusion}`, run: run.id, event: run.event };
      }
      if (now() >= deadline) return { ok: false, reason: run ? 'timed out waiting for the check run' : 'timed out: no pull-request-triggered workflow run appeared', run: run?.id };
      await sleep(pollMs);
    }
    // No grant exists, so the check must be reported and must be a failure.
    if (check.conclusion !== 'failure') return { ok: false, reason: `ungranted PR check conclusion ${check.conclusion}; expected failure`, run: run.id };
    return { ok: true, pr: number, sha, run: run.id, event: run.event, runConclusion: run.conclusion, check: { name: check.name, conclusion: check.conclusion } };
  } finally {
    if (number) await api(`${root}/pulls/${number}`, 'PATCH', { state: 'closed' }).catch(() => {});
    await api(`${root}/git/refs/heads/${branch}`, 'DELETE').catch(() => {});
  }
}

async function main() {
  const [repo, extra] = process.argv.slice(2);
  if (!/^JamesMillerBlog\/(agent-tools|blog)$/.test(repo ?? '') || extra !== undefined) throw new Error('Usage: node bin/cp2b-verify-run.mjs owner/repo');
  if (!existsSync('/.dockerenv')) throw new Error('Recipe container required');
  // No host credentials, gh login, token output, or token arguments.
  const api = githubClient(readFileSync('/run/sdlc/token', 'utf8').trim());
  const result = await verify(api, repo, { log: line => console.error(line) });
  console.log(JSON.stringify({ repo, ...result }));
  if (!result.ok) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 2; });
}
