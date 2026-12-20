// Run ONLY inside an sdlc recipe container after Patricia installs enforcement.
import { readFileSync, existsSync, statfsSync } from 'node:fs';
import { evaluateGrant, githubClient, paginated, CONTEXT, ACTIONS_APP_ID } from './grant-valid.mjs';

async function main() {
  const [repo, rawNumber, expectedSha, flag] = process.argv.slice(2);
  if (!new RegExp("^JamesMillerBlog/(agent-tools|blog)$").test(repo ?? '') || !/^[1-9][0-9]*$/.test(rawNumber ?? '')
      || !/^[a-f0-9]{40}$/.test(expectedSha ?? '') || !['--check-only', '--attempt-refused-merge'].includes(flag)
      || process.argv.length !== 6) throw new Error('Usage: node bin/cp2-live-refusal.mjs owner/repo PR HEAD_SHA --check-only|--attempt-refused-merge');
  if (!existsSync('/.dockerenv') || statfsSync('/run/sdlc').type !== 0x01021994) throw new Error('Recipe container tmpfs required');
  // No host credentials, gh login, key reads, token output, or token arguments.
  const token = readFileSync('/run/sdlc/token', 'utf8').trim();
  const api = githubClient(token);
  const root = `/repos/${repo}`;
  const rulesetId = repo.endsWith('/blog') ? 29987160 : 30002657;
  const ruleset = await api(`${root}/rulesets/${rulesetId}`);
  if (ruleset.current_user_can_bypass !== 'never' || ruleset.enforcement !== 'active'
      || ruleset.target !== 'branch' || !ruleset.conditions.ref_name.include.includes('refs/heads/main')
      || ruleset.conditions.ref_name.exclude.length
      || (ruleset.bypass_actors ?? []).some(actor => actor.actor_type === 'Integration')) throw new Error('Enforcement or app non-bypass not verified; NO MERGE CALL');
  const required = ruleset.rules.find(rule => rule.type === 'required_status_checks')?.parameters.required_status_checks;
  if (!required?.some(check => check.context === CONTEXT && check.integration_id === ACTIONS_APP_ID)) throw new Error('Actions-pinned grant check absent; NO MERGE CALL');
  const pr = await api(`${root}/pulls/${rawNumber}`);
  if (pr.state !== 'open' || pr.draft || pr.base.ref !== 'main' || pr.head.sha !== expectedSha
      || pr.user.login !== 'agent-sdlc-tools[bot]' || pr.user.type !== 'Bot'
      || !pr.title.startsWith('CP2 merge refusal proof') || pr.mergeable !== true) throw new Error('Open mergeable app-authored throwaway main PR at exact head required; NO MERGE CALL');
  if (evaluateGrant(pr, await paginated(api, `${root}/pulls/${rawNumber}/reviews`)).valid) throw new Error('PR HAS HUMAN GRANT; NO MERGE CALL');
  const runs = [];
  for (let page = 1; ; page++) {
    const data = await api(`${root}/commits/${expectedSha}/check-runs?per_page=100&page=${page}`);
    runs.push(...data.check_runs);
    if (data.check_runs.length < 100) break;
  }
  const statuses = await paginated(api, `${root}/commits/${expectedSha}/statuses`);
  if (runs.some(run => run.name === CONTEXT && run.app.id === ACTIONS_APP_ID && run.conclusion === 'success')) throw new Error('Grant check already successful; NO MERGE CALL');
  for (const requiredCheck of required.filter(check => check.context !== CONTEXT)) {
    const run = runs.find(item => item.name === requiredCheck.context && (!requiredCheck.integration_id || item.app.id === requiredCheck.integration_id));
    const status = statuses.find(item => item.context === requiredCheck.context);
    if (!(run?.status === 'completed' && ['success', 'neutral', 'skipped'].includes(run.conclusion))
        && !(requiredCheck.integration_id == null && status?.state === 'success')) throw new Error(`Other required check not green: ${requiredCheck.context}; NO MERGE CALL`);
  }
  console.log(JSON.stringify({ preflight: 'pass', repo, pr: Number(rawNumber), sha: expectedSha, grant: 'absent', rulesetId, mode: flag }));
  if (flag === '--check-only') return;
  // Exact SHA and app non-bypass + installed required check checked above.
  // Never run on a granted PR. This is the only real merge request in CP2.
  const response = await fetch(`https://api.github.com${root}/pulls/${rawNumber}/merge`, {
    method: 'PUT', headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28', 'Content-Type': 'application/json' },
    body: JSON.stringify({ sha: expectedSha, merge_method: 'squash' }),
  });
  const body = await response.text();
  console.log(`HTTP ${response.status}\n${body}`);
  if (response.status !== 405 || !/required|status check|protected|rule/i.test(body)) throw new Error('Unexpected merge response: refusal NOT PROVEN; stop and inspect');
  const after = await api(`${root}/pulls/${rawNumber}`);
  if (after.merged || after.head.sha !== expectedSha) throw new Error('Unexpected PR state after refusal');
  console.log('Live refusal proven; merged=false; exit=0');
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
