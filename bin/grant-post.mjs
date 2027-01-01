#!/usr/bin/env node
// grant-post.mjs <grant-file>
// Posts the exact grant line as a comment on each entry's PR AS THE sdlc APP, from a recipe container
// (one per repo; token minted there, never on the host). Never uses host gh credentials, never posts as a person.
// Re-verifies the line against rules/grant-credential.json (main) and the CURRENT heads first; refuses if a head changed.
// Exit 0 posted everywhere, 1 refused or failed, 2 usage.
import { readFileSync, statSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MAX_INPUT_BYTES, parseGrantLine } from '../src/lib/grant.js';
import { checkGrantForRequest } from '../src/lib/grant-flow.js';
import { fetchHead, fetchCredential } from './grant-request.mjs';
import { authenticatedReadApi } from '../src/lib/github-read-auth.js';
import { withContainer, STAGE_DIR } from './lib/container.mjs';

export async function main(argv, deps = {}) {
  const out = deps.stdout ?? (s => process.stdout.write(`${s}\n`));
  const err = deps.stderr ?? (s => process.stderr.write(`${s}\n`));
  if (argv.length !== 1 || argv[0].startsWith('--')) { err('usage: grant-post.mjs <grant-file>'); return 2; }
  let line;
  try {
    if (statSync(argv[0]).size > MAX_INPUT_BYTES) throw new Error('grant file is larger than 8 KB');
    line = readFileSync(argv[0], 'utf8').trim();
  } catch (e) { err(`grant-post: cannot read grant file: ${e.message}`); return 2; }
  const parsed = parseGrantLine(line);
  if (!parsed.ok) { err(`grant-post: invalid grant file: ${parsed.reason}: ${parsed.detail}`); return 1; }
  const { exp, entries } = parsed.grant;

  const api = deps.api ?? authenticatedReadApi({ repo: entries[0]?.repo, env: deps.env ?? process.env, mintToken: deps.mintToken, fetchImpl: deps.fetchImpl });
  const now = deps.now ?? (() => Date.now());
  const heads = new Map(); const credentials = new Map();
  try {
    for (const e of entries) heads.set(`${e.repo}#${e.pr}`, await fetchHead(api, e.repo, e.pr));
    for (const repo of new Set(entries.map(e => e.repo))) credentials.set(repo, await fetchCredential(api, repo));
  } catch (e) { err(`grant-post: ${e.message}`); return 1; }
  const check = checkGrantForRequest({ line, request: { entries, exp }, heads, credentials, now: now() });
  if (!check.ok) { err(`grant-post: refusing: ${check.reason}`); return 1; }

  const container = deps.withContainer ?? withContainer;
  let failed = false;
  for (const repo of [...new Set(entries.map(e => e.repo))]) {
    const prs = entries.filter(e => e.repo === repo).map(e => e.pr);
    try {
      await container(repo, async ({ inside, stage }) => {
        await stage(['bin/lib/grant-post-remote.mjs']);
        const r = await inside(['node', `${STAGE_DIR}/bin/lib/grant-post-remote.mjs`], JSON.stringify({ repo, prs, body: line }));
        for (const l of r.stdout.split('\n').filter(Boolean)) {
          let j; try { j = JSON.parse(l); } catch { continue; }
          if (j.pr && j.ok) out(`posted ${repo}#${j.pr} as the app`);
          else if (j.pr) {
            failed = true;
            err(`grant-post: ${repo}#${j.pr} not posted (HTTP ${j.status})${j.acceptedPermissions ? `; the app needs one of these permissions: ${j.acceptedPermissions}` : ''}`);
          } else { failed = true; err(`grant-post: ${repo}: ${j.error ?? 'failed'}`); }
        }
        if (r.code !== 0 && r.code !== 1) { failed = true; err(`grant-post: ${repo}: container script exit ${r.code}`); }
      }, deps.containerDeps);
    } catch (e) { failed = true; err(`grant-post: ${repo}: ${e.message}`); }
  }
  return failed ? 1 : 0;
}

if (process.argv[1] && realpathSync.native(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
