#!/usr/bin/env node
// merge-pr.mjs <OWNER/REPO> <PR> [--timeout SEC (default 300, env MERGE_PR_TIMEOUT)] [--interval SEC (default 10)]
// Deterministic merge for the human merger. Uses the caller's gh login; never reads or prints a token.
// Merges ONLY when GraphQL says mergeStateStatus CLEAN, pinned to the head sha seen, AND live grant and contract-gate checks pass.
// Never admin/bypass/force. Exit 0 merged, 1 blocked or failed (reasons on stderr), 2 usage.
import { execFile } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleepMs } from 'node:timers/promises';
import { verifyGrant } from '../src/lib/grant.js';
import { createContainerMergeTransport, mergePullRequestViaGraphQL } from '../src/lib/container-merge.js';
import { readAppToken } from '../src/lib/github.js';
import { extractGrantLines } from '../src/lib/grant-comment.js';
import { classifyEnrollment, CONTRACT_GATE_ENROLLED_CHECK, resolveTrustedTicket } from '../src/lib/contract-binding.js';
import { approvedContractForTicket } from '../src/lib/contract-grant.js';
import { evaluateContractAsGrant, hasRestrictedContractApproval, parseContractGateAnnotations, verifyContractGateCheckRunProvenance } from '../src/lib/contract-as-grant.js';
import { extractRestrictedGrantLines, findChangedRestrictedFiles, verifyRestrictedGrant, MAX_GRANT_LINES_PER_COMMENT } from '../src/lib/restricted-grant.js';
import {
  orderCommentsWithPriority,
  ACTIONS_APP_ID,
  MAX_CHECK_RUN_PAGES,
  MAX_PER_AUTHOR_ATTEMPTS,
  MAX_FILE_PAGES,
  MAX_PR_FILES,
} from './grant-valid.mjs';

export const CONTEXT = 'sdlc / grant-valid';
export const WORKFLOW = 'grant-valid.yml';
export const MAX_COMMENT_PAGES = 20;
export const MAX_REVIEW_THREAD_PAGES = 10;
export const MAX_VERIFY_ATTEMPTS = 500;
const USAGE = 'usage: merge-pr.sh <OWNER/REPO> <PR> [--timeout SEC] [--interval SEC]';
const GREEN = new Set(['SUCCESS', 'SKIPPED', 'NEUTRAL']);
const FORBIDDEN = /(^|[\s=_-])(admin|bypass|force)/i;

const QUERY = `query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){
id number state isDraft body mergeable mergeStateStatus changedFiles headRefOid headRefName baseRefName baseRefOid mergeCommit{oid}
author{login __typename} headRepository{nameWithOwner} baseRepository{nameWithOwner}
reviewThreads(first:100){pageInfo{hasNextPage endCursor} nodes{isResolved isOutdated}}
commits(last:1){nodes{commit{oid statusCheckRollup{contexts(first:100){nodes{
__typename
... on CheckRun{name status conclusion startedAt completedAt isRequired(pullRequestNumber:$number) checkSuite{app{databaseId}}}
... on StatusContext{context state createdAt isRequired(pullRequestNumber:$number)}}}}}}}}}}`;

const REVIEW_THREADS_PAGE_QUERY = `query($owner:String!,$name:String!,$number:Int!,$cursor:String!){repository(owner:$owner,name:$name){pullRequest(number:$number){
reviewThreads(first:100,after:$cursor){pageInfo{hasNextPage endCursor} nodes{isResolved isOutdated}}}}}`;

export function realGh(env = process.env) {
  return args => new Promise(resolve => execFile('gh', args, { env, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) =>
    resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })));
}

export function guarded(gh) {
  return async args => {
    for (const a of args) if (FORBIDDEN.test(a)) throw new Error('refused: gh argument looks like admin/bypass/force');
    return gh(args);
  };
}

export function parseArgs(argv, env = process.env) {
  const pos = []; let timeout = Number(env.MERGE_PR_TIMEOUT ?? 300); let interval = 10;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--timeout' || a === '--interval') {
      const v = Number(argv[++i]);
      if (!Number.isFinite(v) || v < 0) return { error: `${a} needs a non-negative number` };
      if (a === '--timeout') timeout = v; else interval = v;
    } else if (a.startsWith('-')) return { error: `unknown option ${a}` };
    else pos.push(a);
  }
  if (pos.length !== 2 || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(pos[0]) || !/^[1-9]\d*$/.test(pos[1])) return { error: 'need <OWNER/REPO> <PR>' };
  if (!Number.isFinite(timeout) || timeout < 0) return { error: 'MERGE_PR_TIMEOUT must be a non-negative number' };
  return { repo: pos[0], pr: Number(pos[1]), timeout, interval };
}

const SECTIONS = ['summary', 'verification', 'risks'];
export function bodyProblems(body) {
  const text = String(body ?? '').replace(/<!--[\s\S]*?-->/g, '');
  const found = new Map(); let cur = null;
  for (const line of text.split('\n')) {
    const h = /^#{1,4}\s+(.+?)\s*$/.exec(line);
    if (h) { const key = SECTIONS.find(s => h[1].toLowerCase().startsWith(s)); cur = key ?? null; if (key && !found.has(key)) found.set(key, ''); continue; }
    if (cur) found.set(cur, `${found.get(cur)}${line}\n`);
  }
  return SECTIONS.filter(s => {
    const t = (found.get(s) ?? '').replace(/\s+/g, ' ').trim();
    return t.length < 8 || /^(tbd|todo|n\/a|none|-+)\.?$/i.test(t);
  }).map(s => `PR body lacks a real ${s[0].toUpperCase()}${s.slice(1)} section`);
}

export function summarize(pr) {
  const nodes = pr?.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts?.nodes ?? [];
  const byName = new Map();
  for (const n of nodes) {
    const c = n.__typename === 'CheckRun'
      ? { name: n.name, state: n.status === 'COMPLETED' ? String(n.conclusion) : String(n.status), done: n.status === 'COMPLETED', at: n.completedAt ?? n.startedAt ?? '', required: !!n.isRequired, app: n.checkSuite?.app?.databaseId ?? null }
      : { name: n.context, state: String(n.state), done: !['PENDING', 'EXPECTED'].includes(n.state), at: n.createdAt ?? '', required: !!n.isRequired, app: null };
    const prev = byName.get(c.name);
    if (!prev || c.at >= prev.at) byName.set(c.name, { ...c, required: c.required || !!prev?.required });
  }
  return [...byName.values()].map(c => ({ ...c, green: c.done && GREEN.has(c.state) }));
}

export function blockingReasons(pr, checks, requiredContexts = []) {
  const out = [`mergeStateStatus ${pr.mergeStateStatus}, mergeable ${pr.mergeable}`];
  const seen = new Set();
  for (const c of checks.filter(x => x.required)) { seen.add(c.name); out.push(`required check ${c.name}: ${c.green ? 'success' : c.state.toLowerCase()}${c.app ? ` (app ${c.app})` : ''}${c.at ? ` at ${c.at}` : ''}`); }
  for (const name of requiredContexts) if (!seen.has(name)) out.push(`required check ${name}: missing (never reported on this head)`);
  return out;
}

// A native GitHub Actions job CheckRun carries a GitHub-generated job html_url
// (/actions/runs/<runId>/job/<jobId>) and a GitHub-generated UUID external_id. A spoofed
// POST /check-runs run has neither: its html_url is /runs/<checkRunId> and its external_id
// is attacker-chosen, so accepting exactly these two shapes stays fail-closed (JAM-394).
const NATIVE_JOB_URL_RE = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/actions\/runs\/\d+\/job\/\d+$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function isNativeActionsJobRun(run) {
  return typeof run?.html_url === 'string' && NATIVE_JOB_URL_RE.test(run.html_url)
    && typeof run?.external_id === 'string' && UUID_RE.test(run.external_id);
}

export function hasCompetingGrantRuns(runs, prNumber, head) {
  const expectedExternalId = `grant-valid:${prNumber}:${head}`;
  const actionsRuns = runs.filter(r => r.app?.id === ACTIONS_APP_ID && r.name === CONTEXT);
  for (const r of actionsRuns) {
    if (r.external_id !== expectedExternalId && !isNativeActionsJobRun(r)) {
      return `competing ${CONTEXT} run ${r.id} has unexpected external_id ${r.external_id ?? 'missing'}`;
    }
  }
  return null;
}

async function readCredentialAndComments(gh, repo, pr) {
  const cred = await gh(['api', `repos/${repo}/contents/rules/grant-credential.json?ref=main`, '-H', 'Accept: application/vnd.github.raw+json']);
  if (cred.code !== 0) return { ok: false, why: 'cannot read rules/grant-credential.json from main' };
  let credential; try { credential = JSON.parse(cred.stdout); } catch { return { ok: false, why: 'rules/grant-credential.json on main is not valid JSON' }; }
  const comments = [];
  for (let page = 1; page <= MAX_COMMENT_PAGES; page++) {
    const r = await gh(['api', `repos/${repo}/issues/${pr}/comments?per_page=100&page=${page}`]);
    if (r.code !== 0) return { ok: false, why: 'cannot read PR comments' };
    let items; try { items = JSON.parse(r.stdout); } catch { return { ok: false, why: 'PR comments response is not JSON' }; }
    if (!Array.isArray(items)) return { ok: false, why: 'PR comments response is not a list' };
    comments.push(...items); if (items.length < 100) break;
  }
  return { ok: true, credential, comments };
}

export async function verifiedGrantExists({ gh, repo, pr, head, now }) {
  const data = await readCredentialAndComments(gh, repo, pr);
  if (!data.ok) return data;
  const { credential, comments } = data;
  let attempts = 0;
  let sawExpired = false;
  const authorCounts = new Map();
  for (const [isRelay, bucket] of orderCommentsWithPriority(comments)) {
    for (const c of bucket) {
      const authorKey = String(c.user?.id ?? c.user?.login ?? 'unknown');
      for (const line of extractGrantLines(c.body.slice(0, 32768), 5)) {
        if (!isRelay) {
          const used = authorCounts.get(authorKey) ?? 0;
          if (used >= MAX_PER_AUTHOR_ATTEMPTS) continue;
          authorCounts.set(authorKey, used + 1);
        }
        if (attempts++ >= MAX_VERIFY_ATTEMPTS) return { ok: false, why: 'grant verification limit reached' };
        let r; try { r = verifyGrant({ input: line, credential, expected: { repo, pr, sha: head }, now }); } catch { r = { valid: false }; }
        if (r.valid) return { ok: true, commentId: c.id, credential, comments };
        if (r.reason === 'expired') sawExpired = true;
      }
    }
  }
  return { ok: false, why: sawExpired ? 'grant has expired for the current head' : 'no verified grant for the current head' };
}

function toEnrollmentPr(pr) {
  return {
    head: {
      ref: pr.headRefName ?? '',
      repo: { full_name: pr.headRepository?.nameWithOwner ?? '' },
    },
    base: {
      repo: { full_name: pr.baseRepository?.nameWithOwner ?? '' },
    },
    user: pr.author ? { login: pr.author.login, type: pr.author.__typename } : undefined,
  };
}

async function listCheckRunsGh(gh, repo, head, checkName) {
  const runs = [];
  for (let page = 1; page <= MAX_CHECK_RUN_PAGES; page++) {
    const r = await gh(['api', `repos/${repo}/commits/${head}/check-runs?check_name=${encodeURIComponent(checkName)}&filter=all&per_page=100&page=${page}`]);
    if (r.code !== 0) return { ok: false, why: `cannot read ${checkName} check runs` };
    let batch; try { batch = JSON.parse(r.stdout)?.check_runs ?? []; } catch { return { ok: false, why: 'check-runs response is not JSON' }; }
    if (!Array.isArray(batch)) return { ok: false, why: 'check-runs response is not a list' };
    runs.push(...batch);
    if (batch.length < 100) return { ok: true, runs };
    if (page === MAX_CHECK_RUN_PAGES) return { ok: false, why: `${checkName} check-runs pagination exceeded limit` };
  }
  return { ok: true, runs };
}

export async function checkContractGateEnrolledForMerge({ gh, repo, pr, head }) {
  if (!classifyEnrollment(toEnrollmentPr(pr)).enrolled) return { ok: true, enrolled: false };
  const res = await listCheckRunsGh(gh, repo, head, CONTRACT_GATE_ENROLLED_CHECK);
  if (!res.ok) return res;
  const newest = res.runs.filter(x => x.name === CONTRACT_GATE_ENROLLED_CHECK && x.app?.id === ACTIONS_APP_ID).sort((a, b) => (b.id ?? 0) - (a.id ?? 0))[0] ?? null;
  if (!newest) return { ok: false, why: `missing ${CONTRACT_GATE_ENROLLED_CHECK} check run from Actions app for current head` };
  if (newest.status !== 'completed' || newest.conclusion !== 'success') {
    const state = newest.status === 'completed' ? newest.conclusion : newest.status;
    return { ok: false, why: `newest ${CONTRACT_GATE_ENROLLED_CHECK} run is ${state}, not success` };
  }
  return { ok: true, enrolled: true, runId: newest.id, checkRun: newest };
}


// JAM-428: locked files changed on this head require a verified
// sdlc-restricted-grant-v1 bound to the exact changed locked files and their head
// blob SHAs, on top of the normal merge grant (verifiedGrantExists /
// verifiedContractGrantExists). The protected list and the passkey credential are
// read from main; a fork PR is refused outright. Fails closed on anything unreadable.
// `now` is a clock (function) or a fixed timestamp; a function is evaluated after the
// protected-paths, file and comment reads so the expiry check cannot use a stale
// timestamp captured before them.
export async function verifiedRestrictedGrantExists({ gh, repo, pr, head, now = Date.now }) {
  if (!Number.isSafeInteger(pr?.number) || pr.number < 1) {
    return { ok: false, code: 'pr_number', why: 'PR number missing or invalid' };
  }
  const ppRes = await gh(['api', `repos/${repo}/contents/.sdlc/protected-paths?ref=main`, '-H', 'Accept: application/vnd.github.raw+json']);
  if (ppRes.code !== 0) return { ok: false, code: 'protected_paths_unreadable', why: 'cannot read .sdlc/protected-paths from main; failing closed' };
  const globs = ppRes.stdout.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#'));
  // An empty or comment-only list means the read is not trustworthy: fail closed,
  // exactly like loadProtectedPatterns in grant-valid.mjs and parseProtectedPaths in ci.js.
  if (!globs.length) return { ok: false, code: 'protected_paths_unreadable', why: '.sdlc/protected-paths on main is empty; failing closed' };

  const credRes = await gh(['api', `repos/${repo}/contents/rules/grant-credential.json?ref=main`, '-H', 'Accept: application/vnd.github.raw+json']);
  if (credRes.code !== 0) return { ok: false, code: 'credential_unavailable', why: 'cannot read rules/grant-credential.json from main' };
  let credential;
  try { credential = JSON.parse(credRes.stdout); } catch { return { ok: false, code: 'credential_unavailable', why: 'rules/grant-credential.json on main is not valid JSON' }; }

  const files = [];
  let filesTruncated = false;
  for (let page = 1; page <= MAX_FILE_PAGES; page++) {
    const r = await gh(['api', `repos/${repo}/pulls/${pr.number}/files?per_page=100&page=${page}`]);
    if (r.code !== 0) return { ok: false, code: 'files_unreadable', why: 'cannot read PR files' };
    let items;
    try { items = JSON.parse(r.stdout); } catch { return { ok: false, code: 'files_unreadable', why: 'PR files response is not JSON' }; }
    if (!Array.isArray(items)) return { ok: false, code: 'files_unreadable', why: 'PR files response is not a list' };
    files.push(...items);
    if (items.length < 100) break;
    if (page === MAX_FILE_PAGES) filesTruncated = true;
  }
  if (filesTruncated
    || (Number.isInteger(pr.changedFiles) && (pr.changedFiles > files.length || pr.changedFiles >= MAX_PR_FILES))) {
    return { ok: false, code: 'files_truncated', why: `PR changed-file list truncated or exceeds the ${MAX_PR_FILES}-file cap; failing closed` };
  }

  const restricted = findChangedRestrictedFiles(files, globs);
  if (!restricted.length) return { ok: true, code: 'restricted_none', restricted };
  // Fork PRs (and deleted forks, whose head repository is null) are never eligible
  // for a restricted-files grant. Checked only once locked files actually changed,
  // so fork PRs without locked-file changes keep their normal merge path.
  const headRepo = pr.headRepository?.nameWithOwner;
  const baseRepo = pr.baseRepository?.nameWithOwner;
  if (!headRepo || !baseRepo || headRepo !== baseRepo) {
    return { ok: false, code: 'fork_pr', why: 'fork PR (or deleted fork) is not eligible for a restricted-files grant', restricted };
  }

  const comments = [];
  for (let page = 1; page <= MAX_COMMENT_PAGES; page++) {
    const r = await gh(['api', `repos/${repo}/issues/${pr.number}/comments?per_page=100&page=${page}`]);
    if (r.code !== 0) return { ok: false, code: 'comments_unreadable', why: 'cannot read PR comments' };
    let items;
    try { items = JSON.parse(r.stdout); } catch { return { ok: false, code: 'comments_unreadable', why: 'PR comments response is not JSON' }; }
    if (!Array.isArray(items)) return { ok: false, code: 'comments_unreadable', why: 'PR comments response is not a list' };
    comments.push(...items);
    if (items.length < 100) break;
    if (page === MAX_COMMENT_PAGES) return { ok: false, code: 'comment_limit', why: 'PR comment scan reached the read limit; failing closed' };
  }

  let attempts = 0;
  for (const [, bucket] of orderCommentsWithPriority(comments)) {
    for (const c of bucket) {
      for (const line of extractRestrictedGrantLines(String(c?.body ?? '').slice(0, 32768), MAX_GRANT_LINES_PER_COMMENT)) {
        if (attempts++ >= MAX_VERIFY_ATTEMPTS) return { ok: false, code: 'verification_limit', why: 'restricted-grant verification limit reached' };
        let r;
        try { r = verifyRestrictedGrant({ input: line, credential, expected: { repo, pr: pr.number, head, files: restricted }, now: typeof now === 'function' ? now() : now }); }
        catch { r = { valid: false }; }
        if (r.valid) return { ok: true, code: 'valid', commentId: c.id, restricted };
      }
    }
  }
  const cgGrant = await verifiedContractGrantExists({
    gh,
    repo,
    pr,
    head,
    now: typeof now === 'function' ? now() : now,
  });
  if (
    cgGrant.ok === true &&
    cgGrant.restrictedAuthorized === true &&
    Array.isArray(cgGrant.restrictedFiles) &&
    restricted.every((r) => cgGrant.restrictedFiles.includes(r.path))
  ) {
    return { ok: true, code: 'valid', authorizedBy: 'contract', hash: cgGrant.hash, restricted };
  }
  return {
    ok: false,
    code: 'restricted_grant_missing',
    why: `locked files changed without a verified sdlc-restricted-grant-v1 for head ${String(head ?? '').slice(0, 7)}`,
    restricted,
  };
}

export async function verifiedContractGrantExists({ gh, repo, pr, head, now = Date.now() }) {
  const entryWallMs = Date.now();
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  if (!Number.isSafeInteger(pr?.number) || pr.number < 1) {
    return { ok: false, optedIn: false, why: 'PR number missing or invalid' };
  }
  const restPr = {
    number: pr.number,
    state: 'open',
    changed_files: pr.changedFiles,
    body: pr.body,
    head: {
      ref: pr.headRefName ?? '',
      sha: head,
      repo: { full_name: pr.headRepository?.nameWithOwner ?? '' },
    },
    base: {
      ref: pr.baseRefName ?? 'main',
      repo: { full_name: pr.baseRepository?.nameWithOwner ?? '' },
    },
    user: pr.author ? { login: pr.author.login, type: pr.author.__typename } : undefined,
  };
  const enrollment = classifyEnrollment(restPr);
  if (!enrollment.enrolled || enrollment.isFork) {
    return { ok: false, optedIn: false, why: enrollment.isFork ? 'fork PR is not eligible for contract-as-grant' : 'PR is not enrolled' };
  }

  const commitRes = await gh(['api', `repos/${repo}/commits/${head}`]);
  if (commitRes.code !== 0) return { ok: false, optedIn: false, why: 'cannot read head commit message' };
  let headCommitMessage = '';
  try { headCommitMessage = JSON.parse(commitRes.stdout)?.commit?.message ?? ''; } catch { return { ok: false, optedIn: false, why: 'head commit response is not JSON' }; }
  const ticketRes = resolveTrustedTicket(restPr, { headCommitMessage });
  if (!ticketRes.ok) return { ok: false, optedIn: false, why: ticketRes.reason };
  const ticket = ticketRes.ticket;

  const credRes = await gh(['api', `repos/${repo}/contents/rules/grant-credential.json?ref=main`, '-H', 'Accept: application/vnd.github.raw+json']);
  if (credRes.code !== 0) return { ok: false, optedIn: false, why: 'cannot read rules/grant-credential.json from main' };
  let credential;
  try { credential = JSON.parse(credRes.stdout); } catch { return { ok: false, optedIn: false, why: 'grant-credential.json is not valid JSON' }; }

  const cfgRes = await gh(['api', `repos/${repo}/contents/rules/contract-grants.json?ref=main`, '-H', 'Accept: application/vnd.github.raw+json']);
  if (cfgRes.code !== 0) return { ok: false, optedIn: false, why: 'cannot read rules/contract-grants.json from main' };
  let cfg;
  try { cfg = JSON.parse(cfgRes.stdout); } catch { return { ok: false, optedIn: false, why: 'contract-grants.json is not valid JSON' }; }
  if (!Number.isSafeInteger(cfg?.ledgerIssue) || cfg.ledgerIssue < 1) {
    return { ok: false, optedIn: false, why: 'contract-grants.json ledgerIssue invalid' };
  }

  const ledgerComments = [];
  let ledgerTruncated = false;
  for (let page = 1; page <= MAX_COMMENT_PAGES; page++) {
    const r = await gh(['api', `repos/${repo}/issues/${cfg.ledgerIssue}/comments?per_page=100&page=${page}`]);
    if (r.code !== 0) return { ok: false, optedIn: true, code: 'contract_ledger_read_failed', why: 'cannot read contract ledger comments' };
    let items;
    try { items = JSON.parse(r.stdout); } catch { return { ok: false, optedIn: true, code: 'contract_ledger_invalid_json', why: 'contract ledger response is not JSON' }; }
    if (!Array.isArray(items)) return { ok: false, optedIn: true, code: 'contract_ledger_invalid', why: 'contract ledger response is not a list' };
    ledgerComments.push(...items);
    if (items.length < 100) break;
    if (page === MAX_COMMENT_PAGES) {
      const next = await gh(['api', `repos/${repo}/issues/${cfg.ledgerIssue}/comments?per_page=100&page=${MAX_COMMENT_PAGES + 1}`]);
      if (next.code !== 0) {
        ledgerTruncated = true;
        break;
      }
      let nextItems;
      try { nextItems = JSON.parse(next.stdout); } catch { ledgerTruncated = true; break; }
      if (!Array.isArray(nextItems) || nextItems.length > 0) ledgerTruncated = true;
    }
  }
  if (ledgerTruncated) {
    return {
      ok: false,
      optedIn: true,
      code: 'contract_ledger_truncated',
      why: `contract ledger comments reached the ${MAX_COMMENT_PAGES * 100}-comment read limit; failing closed`,
    };
  }

  const anyOpted = approvedContractForTicket(
    ledgerComments,
    credential,
    { repo, ticket, requireMergeGrant: true, requireApprovePlans: false },
    nowMs,
  );

  const cg = await checkContractGateEnrolledForMerge({ gh, repo, pr, head });
  if (!cg.ok) return { ok: false, optedIn: Boolean(anyOpted), why: cg.why };

  const provenance = await verifyContractGateCheckRunProvenance({
    repo,
    head,
    checkRun: cg.checkRun,
    prNumber: pr.number,
    fetchJson: async (apiPath) => {
      const ghPath = apiPath.startsWith('/') ? apiPath.slice(1) : apiPath;
      const r = await gh(['api', ghPath]);
      if (r.code !== 0) throw new Error(`gh api failed (${r.code}) for ${ghPath}`);
      return JSON.parse(r.stdout);
    },
  });
  if (!provenance.ok) {
    return {
      ok: false,
      optedIn: Boolean(anyOpted),
      code: provenance.code,
      why: provenance.reason,
    };
  }

  const annotations = [];
  for (let page = 1; page <= 5; page++) {
    const r = await gh(['api', `repos/${repo}/check-runs/${cg.runId}/annotations?per_page=100&page=${page}`]);
    if (r.code !== 0) return { ok: false, optedIn: Boolean(anyOpted), why: 'cannot read contract-gate-enrolled annotations' };
    let items;
    try { items = JSON.parse(r.stdout); } catch { return { ok: false, optedIn: Boolean(anyOpted), why: 'annotations response is not JSON' }; }
    if (!Array.isArray(items)) return { ok: false, optedIn: Boolean(anyOpted), why: 'annotations response is not a list' };
    annotations.push(...items);
    if (items.length < 100) break;
  }

  const parsedOut = parseContractGateAnnotations(annotations, { repo, ticket, head });
  if (!parsedOut.ok) return { ok: false, optedIn: Boolean(anyOpted), why: parsedOut.reason, code: parsedOut.code };

  // Strictly bind lookup to gate-validated contract hash (CWE-863).
  const hasRestricted = Array.isArray(parsedOut.contract?.['restricted-files'])
    && parsedOut.contract['restricted-files'].length > 0;
  const approval = approvedContractForTicket(
    ledgerComments,
    credential,
    { repo, ticket, hash: parsedOut.hash, requireMergeGrant: true, requireApprovePlans: hasRestricted },
    nowMs,
  );
  if (!approval || approval.mergeGrant !== true) {
    return { ok: false, optedIn: false, why: 'no opted-in contract merge grant matches gate-validated contract hash' };
  }

  const files = [];
  for (let page = 1; page <= MAX_FILE_PAGES; page++) {
    const r = await gh(['api', `repos/${repo}/pulls/${pr.number}/files?per_page=100&page=${page}`]);
    if (r.code !== 0) return { ok: false, optedIn: true, why: 'cannot read PR files' };
    let items;
    try { items = JSON.parse(r.stdout); } catch { return { ok: false, optedIn: true, why: 'PR files response is not JSON' }; }
    if (!Array.isArray(items)) return { ok: false, optedIn: true, why: 'PR files response is not a list' };
    files.push(...items);
    if (items.length < 100) break;
  }
  const filesTruncated = files.length >= MAX_PR_FILES
    || (Number.isInteger(pr.changedFiles) && (pr.changedFiles > files.length || pr.changedFiles >= MAX_PR_FILES));

  let lockedPatterns;
  const ppRes = await gh(['api', `repos/${repo}/contents/.sdlc/protected-paths?ref=main`, '-H', 'Accept: application/vnd.github.raw+json']);
  if (ppRes.code === 0) {
    lockedPatterns = ppRes.stdout.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#'));
  }

  const readFileAtHead = async (filePath) => {
    const encoded = filePath.split('/').map(encodeURIComponent).join('/');
    const r = await gh(['api', `repos/${repo}/contents/${encoded}?ref=${head}`]);
    if (r.code !== 0) return null;
    try {
      const f = JSON.parse(r.stdout);
      if (f?.encoding !== 'base64' || typeof f.content !== 'string') return null;
      return Buffer.from(f.content, 'base64');
    } catch {
      return null;
    }
  };

  const evalRes = await evaluateContractAsGrant({
    pr: restPr,
    headCommitMessage,
    repo,
    head,
    files,
    filesTruncated,
    contract: parsedOut.contract,
    approval,
    ...(lockedPatterns?.length ? { lockedPatterns } : {}),
    contractGateResult: cg,
    readFileAtHead,
    restrictedGrantVerified: hasRestricted && hasRestrictedContractApproval(approval),
    now: nowMs,
  });
  const postEvalNowMs = nowMs + Math.max(0, Date.now() - entryWallMs);
  if (evalRes.valid && evalRes.grantExp && Date.parse(evalRes.grantExp) <= postEvalNowMs) {
    return {
      ok: false,
      optedIn: true,
      code: 'expired',
      why: `Contract merge grant expired at ${evalRes.grantExp}. Approve again on the grant page.`,
      grantExp: evalRes.grantExp,
    };
  }
  return evalRes.valid
    ? { ok: true, optedIn: true, ...evalRes }
    : { ok: false, optedIn: true, why: evalRes.reason, code: evalRes.code };
}

export async function checkReviewThreads({ gh, owner, name, number, pr }) {
  let rt = pr?.reviewThreads;
  let unresolved = 0;
  const seenCursors = new Set();
  for (let page = 1; page <= MAX_REVIEW_THREAD_PAGES; page++) {
    if (!rt || typeof rt !== 'object' || !Array.isArray(rt.nodes)
      || !rt.pageInfo || typeof rt.pageInfo !== 'object' || typeof rt.pageInfo.hasNextPage !== 'boolean') {
      return { ok: false, why: 'review threads response is missing or unreadable' };
    }
    for (const n of rt.nodes) {
      if (!n || typeof n !== 'object' || n.isResolved !== true) unresolved++;
    }
    if (!rt.pageInfo.hasNextPage) {
      if (unresolved > 0) return { ok: false, why: `${unresolved} unresolved review thread(s)` };
      return { ok: true };
    }
    if (page === MAX_REVIEW_THREAD_PAGES) {
      return { ok: false, why: `review threads pagination truncated after ${MAX_REVIEW_THREAD_PAGES} pages` };
    }
    const cursor = rt.pageInfo.endCursor;
    if (typeof cursor !== 'string' || !cursor.length || seenCursors.has(cursor)) {
      return { ok: false, why: 'review threads pagination cursor missing or repeated' };
    }
    seenCursors.add(cursor);
    const r = await gh(['api', 'graphql', '-f', `query=${REVIEW_THREADS_PAGE_QUERY}`, '-f', `owner=${owner}`, '-f', `name=${name}`, '-F', `number=${number}`, '-f', `cursor=${cursor}`]);
    if (r.code !== 0) return { ok: false, why: `cannot read review threads page ${page + 1}` };
    try { rt = JSON.parse(r.stdout)?.data?.repository?.pullRequest?.reviewThreads; } catch { rt = null; }
  }
  return { ok: false, why: `review threads pagination truncated after ${MAX_REVIEW_THREAD_PAGES} pages` };
}

export async function checkBranchUpToDate({ gh, repo, pr, head }) {
  const baseRef = pr?.baseRefName || 'main';
  const prNumber = pr?.number ?? '<pr>';
  if (pr?.mergeable === 'CONFLICTING' || pr?.mergeStateStatus === 'DIRTY') {
    return { ok: false, why: `PR has merge conflicts with ${baseRef}; merge ${baseRef} and resolve conflicts manually in the workspace, publish the result with fresh proofs, and request a new grant` };
  }
  if (pr?.mergeStateStatus === 'BEHIND') {
    return { ok: false, why: `branch is behind ${baseRef}; run sdlc pr sync-main ${prNumber} --contract <path> and re-request a grant` };
  }
  const encodedBaseRef = encodeURIComponent(baseRef);
  const r = await gh(['api', `repos/${repo}/compare/${encodedBaseRef}...${head}`]);
  if (r.code !== 0) {
    return { ok: false, why: `cannot read compare ${baseRef}...${String(head).slice(0, 7)} to verify branch is up to date; run sdlc pr sync-main ${prNumber} --contract <path> if behind` };
  }
  let cmp;
  try { cmp = JSON.parse(r.stdout); } catch {
    return { ok: false, why: `compare ${baseRef}...${String(head).slice(0, 7)} response is not valid JSON` };
  }
  if (!cmp || typeof cmp.behind_by !== 'number' || !Number.isFinite(cmp.behind_by)) {
    return { ok: false, why: `compare ${baseRef}...${String(head).slice(0, 7)} response is missing behind_by` };
  }
  if (cmp.behind_by > 0) {
    return { ok: false, why: `branch is behind ${baseRef} by ${cmp.behind_by} commit(s); run sdlc pr sync-main ${prNumber} --contract <path> and re-request a grant` };
  }
  return { ok: true };
}

export async function main(argv, deps = {}) {
  const out = deps.out ?? (s => process.stdout.write(`${s}\n`));
  const err = deps.err ?? (s => process.stderr.write(`${s}\n`));
  const log = s => err(`merge-pr: ${s}`);
  const env = deps.env ?? process.env;
  const args = parseArgs(argv, env);
  if (args.error) { err(`merge-pr: ${args.error}\n${USAGE}`); return 2; }
  const { repo, pr: number, timeout, interval } = args;
  const [owner, name] = repo.split('/');
  const containerMode = Boolean(deps.containerMode ?? (!deps.gh && existsSync('/run/sdlc/token')));
  const readToken = deps.readToken ?? readAppToken;
  const fetchImpl = deps.fetchImpl;
  const gh = guarded(deps.gh ?? (containerMode ? createContainerMergeTransport({ readToken, fetchImpl }) : realGh(env)));
  const now = deps.now ?? (() => Date.now());
  const sleep = deps.sleep ?? (s => sleepMs(s * 1000));

  async function read() {
    const r = await gh(['api', 'graphql', '-f', `query=${QUERY}`, '-f', `owner=${owner}`, '-f', `name=${name}`, '-F', `number=${number}`]);
    if (r.code !== 0) throw new Error(`cannot read PR state: ${r.stderr.trim().split('\n')[0] || `gh exit ${r.code}`}`);
    let pr; try { pr = JSON.parse(r.stdout)?.data?.repository?.pullRequest; } catch { pr = null; }
    if (!pr) throw new Error('PR state response is empty or not JSON');
    return pr;
  }
  async function required() {
    const r = await gh(['api', `repos/${repo}/rules/branches/main`]);
    try { return JSON.parse(r.stdout).filter(x => x.type === 'required_status_checks').flatMap(x => (x.parameters?.required_status_checks ?? []).map(c => c.context)); } catch { return []; }
  }
  async function grantRuns(head) {
    const res = await listCheckRunsGh(gh, repo, head, CONTEXT);
    if (!res.ok) throw new Error(res.why);
    return res.runs;
  }
  const lastSuccess = runs => runs.filter(x => x.status === 'completed' && x.conclusion === 'success' && x.completed_at).map(x => x.completed_at).sort().pop();
  async function logFreshness(head, runs) {
    const t = lastSuccess(runs);
    if (!t) { log('freshness: no completed grant-valid success on this head'); return; }
    const age = Math.round((now() - Date.parse(t)) / 1000);
    let moved = 'unknown';
    const c = await gh(['api', `repos/${repo}/commits?sha=main&since=${t}&per_page=100`]);
    try { moved = String(JSON.parse(c.stdout).length); } catch { /* best effort */ }
    log(`freshness: last grant-valid success ${t} (${age}s ago); main commits since then: ${moved}`);
  }
  async function ruleSuiteNote(expectedMergeSha = null) {
    if (!expectedMergeSha) {
      const r = await gh(['api', `repos/${repo}/rulesets/rule-suites?ref=refs%2Fheads%2Fmain&per_page=5`]);
      try {
        const s = JSON.parse(r.stdout)[0]; if (!s) return null;
        const d = await gh(['api', `repos/${repo}/rulesets/rule-suites/${s.id}`]);
        const detail = JSON.parse(d.stdout);
        return { result: detail.result, text: (detail.rule_evaluations ?? []).filter(e => e.result !== 'pass').map(e => `${e.rule_type}: ${e.result}${e.details ? ` - ${e.details}` : ''}`).join('; ') };
      } catch { return null; }
    }
    const maxAttempts = 5;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        const r = await gh(['api', `repos/${repo}/rulesets/rule-suites?ref=refs%2Fheads%2Fmain&per_page=10`]);
        const list = JSON.parse(r.stdout);
        const match = Array.isArray(list) ? list.find(s => s?.after_sha === expectedMergeSha) : null;
        if (match?.id) {
          const d = await gh(['api', `repos/${repo}/rulesets/rule-suites/${match.id}`]);
          const detail = JSON.parse(d.stdout);
          if (detail?.after_sha === expectedMergeSha) {
            return { result: detail.result, text: (detail.rule_evaluations ?? []).filter(e => e.result !== 'pass').map(e => `${e.rule_type}: ${e.result}${e.details ? ` - ${e.details}` : ''}`).join('; ') };
          }
        }
      } catch { /* retry until bounded attempts exhausted */ }
      if (attempt < maxAttempts - 1) await sleep(1);
    }
    return null;
  }
  async function blocked(pr, checks, extra = []) {
    for (const l of [...extra, ...blockingReasons(pr, checks, await required())]) err(`merge-pr: BLOCKED: ${l}`);
    const note = await ruleSuiteNote();
    if (note) err(`merge-pr: newest rule-suite evaluation on main: ${note.result}${note.text ? ` (${note.text})` : ''}`);
    return 1;
  }

  try {
    let pr = await read();
    const head = pr.headRefOid;
    log(`${repo}#${number} head ${head.slice(0, 7)} base ${String(pr.baseRefOid).slice(0, 7)} state ${pr.state} ${pr.mergeStateStatus}`);
    if (pr.state !== 'OPEN') { err(`merge-pr: BLOCKED: PR is ${pr.state}`); return 1; }
    if (pr.isDraft) { err('merge-pr: BLOCKED: PR is a draft'); return 1; }
    const problems = bodyProblems(pr.body);
    if (problems.length) { for (const p of problems) err(`merge-pr: BLOCKED: ${p}`); return 1; }
    if (containerMode && pr.headRepository?.nameWithOwner !== pr.baseRepository?.nameWithOwner) {
      err('merge-pr: BLOCKED: fork PR is not eligible for container merge');
      return 1;
    }
    const sessionBranch = env.SDLC_SESSION_PR_BRANCH;
    if (sessionBranch && pr.headRefName === sessionBranch) {
      err(`merge-pr: BLOCKED: refusing to self-merge session branch ${sessionBranch}`);
      return 1;
    }
    const rt0 = await checkReviewThreads({ gh, owner, name, number, pr });
    if (!rt0.ok) { err(`merge-pr: BLOCKED: ${rt0.why}`); return 1; }
    const upToDate0 = await checkBranchUpToDate({ gh, repo, pr, head });
    if (!upToDate0.ok) { err(`merge-pr: BLOCKED: ${upToDate0.why}`); return 1; }

    const doMerge = async cur => {
      if (cur.headRefOid !== head) { err('merge-pr: BLOCKED: head changed, aborting'); return 1; }
      const upToDateNow = await checkBranchUpToDate({ gh, repo, pr: cur, head });
      if (!upToDateNow.ok) return await blocked(cur, summarize(cur), [upToDateNow.why]);
      const runsNow = await grantRuns(head);
      const competing = hasCompetingGrantRuns(runsNow, number, head);
      if (competing) return await blocked(cur, summarize(cur), [competing]);
      let g = await verifiedGrantExists({ gh, repo, pr: number, head, now: new Date(now()) });
      if (!g.ok) {
        const cgGrant = await verifiedContractGrantExists({ gh, repo, pr: cur, head, now: now() });
        if (!cgGrant.ok) return await blocked(cur, summarize(cur), [`grant: ${cgGrant.optedIn ? cgGrant.why : g.why}`]);
        g = { ok: true, commentId: `contract:${cgGrant.hash.slice(0, 8)}` };
      }
      const rg = await verifiedRestrictedGrantExists({ gh, repo, pr: cur, head, now });
      if (!rg.ok) return await blocked(cur, summarize(cur), [`restricted-grant: ${rg.why}`]);
      const cg = await checkContractGateEnrolledForMerge({ gh, repo, pr: cur, head });
      if (!cg.ok) return await blocked(cur, summarize(cur), [`contract-gate: ${cg.why}`]);
      await logFreshness(head, runsNow);
      const rtNow = await checkReviewThreads({ gh, owner, name, number, pr: cur });
      if (!rtNow.ok) return await blocked(cur, summarize(cur), [`review threads: ${rtNow.why}`]);
      log(`base at merge ${String(cur.baseRefOid).slice(0, 7)} (read at start ${String(pr.baseRefOid).slice(0, 7)})`);
      let mergeCommitOid = null;
      if (containerMode) {
        if (cur.headRepository?.nameWithOwner !== cur.baseRepository?.nameWithOwner) {
          err('merge-pr: BLOCKED: fork PR is not eligible for container merge');
          return 1;
        }
        if (!cur.id) {
          err('merge-pr: BLOCKED: PR node id missing for GraphQL mergePullRequest');
          return 1;
        }
        try {
          const mergeResult = await mergePullRequestViaGraphQL({
            pullRequestId: cur.id,
            expectedHeadOid: head,
            mergeMethod: 'SQUASH',
            readToken,
            fetchImpl,
          });
          mergeCommitOid = mergeResult?.mergeCommitOid ?? null;
        } catch (mergeErr) {
          err(`merge-pr: merge refused by GitHub: ${mergeErr instanceof Error ? mergeErr.message : String(mergeErr)}`);
          return 1;
        }
      } else {
        const m = await gh(['pr', 'merge', String(number), '-R', repo, '--squash', '--match-head-commit', head]);
        if (m.code !== 0) { err(`merge-pr: merge refused by GitHub: ${m.stderr.trim().split('\n')[0] || `gh exit ${m.code}`}`); return 1; }
      }
      const after = await read();
      if (after.state !== 'MERGED') { err(`merge-pr: merge call returned but PR is ${after.state}`); return 1; }
      const expectedMergeSha = mergeCommitOid ?? after.mergeCommit?.oid ?? null;
      out(`merged ${repo}#${number} @ ${head.slice(0, 7)} -> ${expectedMergeSha ?? 'unknown'}`);
      const note = containerMode
        ? (expectedMergeSha ? await ruleSuiteNote(expectedMergeSha) : null)
        : await ruleSuiteNote();
      if (note) {
        out(`rule-suite: ${note.result}`);
        if (note.result === 'bypass') {
          err(`merge-pr: ERROR: GitHub recorded a rule bypass for the newest evaluation on main (${note.text})`);
          return 1;
        }
        if (containerMode && note.result !== 'pass') {
          err(`merge-pr: ERROR: post-merge rule-suite result is ${note.result} (expected pass)`);
          return 1;
        }
      } else if (containerMode) {
        err(`merge-pr: ERROR: no matching rule-suite evaluation found for merge commit ${expectedMergeSha ?? 'unknown'}`);
        return 1;
      }
      return 0;
    };

    // 1. Check competing runs and pending/waiting state immediately (never spin on Waiting for grant).
    let runs = await grantRuns(head);
    const competing = hasCompetingGrantRuns(runs, number, head);
    if (competing) return await blocked(pr, summarize(pr), [competing]);
    const pendingRun = runs.find(r => r.status !== 'completed');
    if (pendingRun) {
      const title = pendingRun.output?.title ?? '';
      return await blocked(pr, summarize(pr), [`${title || 'Waiting for grant'}: sdlc / grant-valid is ${pendingRun.status}`]);
    }

    // 2. CLEAN: re-verify grant and contract-gate inside doMerge before merging.
    if (pr.mergeStateStatus === 'CLEAN') return await doMerge(pr);

    // 3. Not CLEAN: recoverable only when grant-valid is the sole non-green required context and a grant verifies.
    const checks0 = summarize(pr);
    const names = new Set([...checks0.filter(c => c.required).map(c => c.name), ...await required()]);
    const others = [...names].filter(n => n !== CONTEXT && !checks0.some(c => c.name === n && c.green));
    if (containerMode) return await blocked(pr, checks0, others.map(n => `required context ${n} is not green on this head`));
    if (pr.mergeStateStatus !== 'BLOCKED' || others.length) return await blocked(pr, checks0, others.map(n => `required context ${n} is not green on this head`));
    let g = await verifiedGrantExists({ gh, repo, pr: number, head, now: new Date(now()) });
    if (!g.ok) {
      const cgGrant = await verifiedContractGrantExists({ gh, repo, pr, head, now: now() });
      if (!cgGrant.ok) return await blocked(pr, checks0, [`grant: ${cgGrant.optedIn ? cgGrant.why : g.why}`]);
      g = { ok: true, commentId: `contract:${cgGrant.hash.slice(0, 8)}` };
    }
    const rg = await verifiedRestrictedGrantExists({ gh, repo, pr, head, now });
    if (!rg.ok) return await blocked(pr, checks0, [`restricted-grant: ${rg.why}`]);
    await logFreshness(head, runs);
    const wfList = async () => {
      const r = await gh(['run', 'list', '-R', repo, '--workflow', WORKFLOW, '--event', 'workflow_dispatch', '--limit', '10', '--json', 'databaseId,status,conclusion']);
      try { return JSON.parse(r.stdout); } catch { return []; }
    };
    const sinceId = Math.max(0, ...(await wfList()).map(r => r.databaseId ?? 0));
    const d = await gh(['workflow', 'run', WORKFLOW, '-R', repo, '--ref', 'main']);
    if (d.code !== 0) return await blocked(pr, checks0, [`could not dispatch ${WORKFLOW}: ${d.stderr.trim().split('\n')[0]}`]);
    log(`dispatched ${WORKFLOW} (verified grant, comment ${g.commentId})`);

    const deadline = now() + timeout * 1000;
    for (;;) {
      await sleep(interval);
      pr = await read();
      if (pr.headRefOid !== head) { err('merge-pr: BLOCKED: head changed while waiting, aborting'); return 1; }
      if (pr.state !== 'OPEN') { err(`merge-pr: BLOCKED: PR is ${pr.state}`); return 1; }
      const fresh = (await wfList()).filter(r => (r.databaseId ?? 0) > sinceId);
      const done = fresh.filter(r => r.status === 'completed');
      const pending = (await grantRuns(head)).some(r => r.status !== 'completed');
      if (done.some(r => r.conclusion === 'success') && !pending && pr.mergeStateStatus === 'CLEAN') return await doMerge(pr);
      if (done.length && !done.some(r => r.conclusion === 'success')) { log('dispatched grant-valid run did not succeed'); break; }
      if (now() >= deadline) break;
    }
    return await blocked(pr, summarize(pr), [`not CLEAN after waiting ${timeout}s (grant-valid re-dispatched)`]);
  } catch (e) {
    err(`merge-pr: ${e.message}`);
    return 1;
  }
}

if (process.argv[1] && realpathSync.native(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
