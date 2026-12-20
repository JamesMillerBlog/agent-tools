import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';
import { ACTIONS_APP_ID, CONTEXT } from './grant-valid.mjs';

export const TARGETS = [['agent-tools', 30002657], ['blog', 29987160]];
export function payload(rule) {
  return Object.fromEntries(['name', 'target', 'enforcement', 'bypass_actors', 'conditions', 'rules']
    .filter(key => rule[key] !== undefined).map(key => [key, structuredClone(rule[key])]));
}
// Read-only app GET may omit bypass_actors. Compare captured fields, but always
// carry the admin-visible live bypass list unchanged into the actual PUT.
export function snapshotMatches(live, expected) {
  const value = payload(live);
  if (expected.bypass_actors === undefined) delete value.bypass_actors;
  return isDeepStrictEqual(value, payload(expected));
}
export function tighten(rule) {
  const next = payload(rule);
  if (next.enforcement !== 'active' || next.target !== 'branch'
      || !next.conditions?.ref_name?.include?.includes('refs/heads/main')
      || next.conditions.ref_name.exclude.length) throw new Error('Active main ruleset required');
  if ((next.bypass_actors ?? []).some(actor => actor.actor_type === 'Integration')) throw new Error('Integration bypass requires human review');
  const checks = next.rules.filter(item => item.type === 'required_status_checks');
  if (checks.length !== 1) throw new Error('Exactly one status-check rule required');
  const list = checks[0].parameters.required_status_checks;
  const existing = list.filter(check => check.context === CONTEXT);
  if (existing.length) {
    if (existing.length !== 1 || existing[0].integration_id !== ACTIONS_APP_ID) throw new Error('Existing grant check has unexpected source');
    return next;
  }
  list.push({ context: CONTEXT, integration_id: ACTIONS_APP_ID });
  return next;
}
function gh(args, input) {
  const result = spawnSync('gh', args, { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
  if (result.status !== 0) throw new Error(`gh failed (exit ${result.status}); stderr withheld`);
  return JSON.parse(result.stdout);
}
export async function apply(args) {
  if (args.length > 1 || (args[0] && args[0] !== '--apply')) throw new Error('Usage: node bin/cp2-apply-rulesets.mjs [--apply]');
  const plans = [];
  // Validate both snapshots before making either write. Never silently overwrite drift.
  for (const [repo, id] of TARGETS) {
    const path = `repos/JamesMillerBlog/${repo}/rulesets/${id}`;
    const live = gh(['api', path]);
    const before = JSON.parse(await readFile(new URL(`../patches/cp2/${repo}.ruleset.before.json`, import.meta.url)));
    const after = tighten(live);
    if (!snapshotMatches(live, before) && !snapshotMatches(live, tighten(before))) throw new Error(`${repo}: live ruleset drift; regenerate and review, no writes made`);
    plans.push({ repo, path, live: payload(live), after });
  }
  for (const plan of plans) {
    console.log(JSON.stringify({ repo: plan.repo, before: plan.live, after: plan.after }, null, 2));
    if (args[0] === '--apply' && !isDeepStrictEqual(plan.live, plan.after)) {
      // Recheck immediately before PUT; GitHub exposes no ruleset conditional update.
      if (!isDeepStrictEqual(payload(gh(['api', plan.path])), plan.live)) throw new Error('Ruleset changed before PUT; stop');
      gh(['api', '--method', 'PUT', plan.path, '--input', '-'], JSON.stringify(plan.after));
      if (!isDeepStrictEqual(payload(gh(['api', plan.path])), plan.after)) throw new Error('Ruleset read-back differs');
    }
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  apply(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
}
