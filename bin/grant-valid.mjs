import { pathToFileURL } from 'node:url';
import { verify as verifyPasskeyGrant, MAX_INPUT_BYTES } from '../src/lib/grant.js';
import { extractRestrictedGrantLines, findChangedRestrictedFiles, verifyRestrictedGrant, MAX_GRANT_LINES_PER_COMMENT } from '../src/lib/restricted-grant.js';
import { extractGrantLines } from '../src/lib/grant-comment.js';
import { classifyEnrollment, CONTRACT_GATE_ENROLLED_CHECK, resolveTrustedTicket } from '../src/lib/contract-binding.js';
import { approvedContractForTicket } from '../src/lib/contract-grant.js';
import { evaluateContractAsGrant, hasRestrictedContractApproval, parseContractGateAnnotations, verifyContractGateCheckRunProvenance } from '../src/lib/contract-as-grant.js';

export const CONTEXT = 'sdlc / grant-valid';
export const HUMAN = 'JamesMillerBlog';
export const ACTIONS_APP_ID = 15368;
export const RELAY_APP_ID = 6317207;
export const RELAY_BOT_LOGIN = 'sdlc-grant-relay[bot]';

// UTF-16 code-unit order (never localeCompare), matching Array.prototype.sort() and src/lib/grant.js.
export const compareUtf16 = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

export function orderCommentsWithPriority(comments) {
  const byIdDesc = (a, b) => (Number(b.id) || 0) - (Number(a.id) || 0);
  const validComments = [...comments].filter(c => typeof c?.body === 'string');
  return [
    [true, validComments.filter(isRelayComment).sort(byIdDesc)],
    [false, validComments.filter(c => !isRelayComment(c)).sort(byIdDesc)],
  ];
}

// A review is a GitHub-recorded human action, bound by GitHub to commit_id.
// Never accept issue comments, labels, actor names supplied by PR code, or dates.
export function evaluateGrant(pr, reviews) {
  const sha = pr.head?.sha;
  if (!/^[a-f0-9]{40}$/.test(sha ?? '')) return { valid: false, state: 'invalid', code: 'malformed', reason: 'Invalid PR head SHA' };
  if (pr.state !== 'open' || pr.base?.ref !== 'main') return { valid: false, state: 'invalid', code: 'pr_state', reason: 'Open PR targeting main required' };
  const human = reviews.filter(review => review.user?.login === HUMAN
    && review.user.type === 'User' && review.user.login !== pr.user?.login
    && !review.performed_via_github_app && review.commit_id === sha
    && review.submitted_at && Number.isSafeInteger(review.id));
  const latest = human.sort((a, b) => b.id - a.id)[0];
  if (!latest || !['APPROVED', 'COMMENTED'].includes(latest.state)
      || latest.body !== `sdlc-grant:${sha}`) {
    return { valid: false, state: 'pending', code: 'missing', reason: `Waiting for grant: No current-head human merge grant for ${sha.slice(0, 7)}.` };
  }
  return { valid: true, state: 'valid', code: 'valid', reason: `Human grant recorded in review ${latest.id}`, reviewId: latest.id };
}

export const CREDENTIAL_PATH = 'rules/grant-credential.json';
export const GRANT_MODES = Object.freeze(['either', 'passkey']);
export const MAX_COMMENT_PAGES = 20;
export const MAX_COMMENT_BODY = 4 * MAX_INPUT_BYTES;
export const MAX_LINES_PER_COMMENT = 5;
export const MAX_VERIFY_ATTEMPTS = 500;
export const MAX_PER_AUTHOR_ATTEMPTS = 10;

export function parseGrantMode(value) {
  const mode = value === undefined || value === '' ? 'either' : value;
  if (!GRANT_MODES.includes(mode)) throw new Error(`Invalid GRANT_MODE: expected ${GRANT_MODES.join('|')}`);
  return mode;
}

// Trusted credential: read from the DEFAULT BRANCH through the API, never from the PR checkout.
export async function loadCredential(api, repo) {
  const root = `/repos/${repo}`;
  let file;
  try {
    const info = await api(root);
    const branch = typeof info?.default_branch === 'string' && info.default_branch ? info.default_branch : 'main';
    file = await api(`${root}/contents/${CREDENTIAL_PATH}?ref=${encodeURIComponent(branch)}`);
  } catch (error) {
    if (/HTTP 404/.test(error.message)) return { reason: `passkey grants unavailable: ${CREDENTIAL_PATH} is missing on the default branch` };
    throw error;
  }
  try {
    if (file?.encoding !== 'base64' || typeof file.content !== 'string') throw new Error('bad encoding');
    const credential = JSON.parse(Buffer.from(file.content, 'base64').toString('utf8'));
    if (!credential || typeof credential !== 'object' || Array.isArray(credential)) throw new Error('not an object');
    return { credential };
  } catch {
    return { reason: `passkey grants unavailable: ${CREDENTIAL_PATH} on the default branch is not valid JSON` };
  }
}

const isRelayComment = c => c?.performed_via_github_app?.id === RELAY_APP_ID
  || (c?.user?.login === RELAY_BOT_LOGIN && c?.user?.type === 'Bot');

function extractFullStaleHead(line, repo, prNumber) {
  try {
    const sp = line.trim().indexOf(' ');
    if (sp < 0) return null;
    const obj = JSON.parse(Buffer.from(line.trim().slice(sp + 1), 'base64url').toString('utf8'));
    const entry = Array.isArray(obj?.entries) ? obj.entries.find(e => e?.repo === repo && Number(e?.pr) === Number(prNumber)) : null;
    return typeof entry?.sha === 'string' && /^[a-f0-9]{40}$/.test(entry.sha) ? entry.sha : null;
  } catch {
    return null;
  }
}

function extractExp(line) {
  try {
    const sp = line.trim().indexOf(' ');
    if (sp < 0) return null;
    const obj = JSON.parse(Buffer.from(line.trim().slice(sp + 1), 'base64url').toString('utf8'));
    return typeof obj?.exp === 'string' ? obj.exp : null;
  } catch {
    return null;
  }
}

// Comment author is NEVER authority: the WebAuthn signature is the only authority.
// Relay app identity is strictly a verification-order hint so junk floods cannot crowd out relayed grants.
export function evaluatePasskeyGrant(pr, comments, credential, repo, now, options = {}) {
  const head = pr.head?.sha;
  if (!/^[a-f0-9]{40}$/.test(head ?? '')) return { valid: false, state: 'invalid', code: 'malformed', reason: 'Invalid PR head SHA' };
  if (pr.state !== 'open' || pr.base?.ref !== 'main') return { valid: false, state: 'invalid', code: 'pr_state', reason: 'Open PR targeting main required' };
  const byIdDesc = (a, b) => (Number(b.id) || 0) - (Number(a.id) || 0);
  const validComments = [...comments].filter(c => typeof c?.body === 'string');
  const relayBucket = validComments.filter(isRelayComment).sort(byIdDesc);
  const otherBucket = validComments.filter(c => !isRelayComment(c)).sort(byIdDesc);

  let totalLines = 0;
  let attempts = 0;
  let skippedByCap = 0;
  const authorCounts = new Map();
  let expiredResult = null;
  let realError = null;
  let staleHead = null;

  for (const [isRelay, bucket] of [[true, relayBucket], [false, otherBucket]]) {
    for (const comment of bucket) {
      const lines = extractGrantLines(comment.body.slice(0, MAX_COMMENT_BODY), MAX_LINES_PER_COMMENT);
      if (!lines.length) continue;
      totalLines += lines.length;
      const authorKey = String(comment.user?.id ?? comment.user?.login ?? 'unknown');
      for (const line of lines) {
        if (!isRelay) {
          const used = authorCounts.get(authorKey) ?? 0;
          if (used >= MAX_PER_AUTHOR_ATTEMPTS) {
            skippedByCap++;
            continue;
          }
          authorCounts.set(authorKey, used + 1);
        }
        if (attempts++ >= MAX_VERIFY_ATTEMPTS) {
          if (expiredResult) return expiredResult;
          if (realError) return realError;
          return {
            valid: false,
            state: 'invalid',
            code: 'verification_limit',
            reason: 'Verification limit reached without finding a valid passkey grant',
            skippedByCap,
          };
        }
        let result;
        try { result = verifyPasskeyGrant(line, credential, { repo, pr: pr.number, head, now }); }
        catch { result = { valid: false, reason: 'malformed', detail: 'verification error' }; }
        if (result.valid) {
          const exp = result.grant?.exp ?? extractExp(line) ?? 'unknown';
          return {
            valid: true,
            state: 'valid',
            code: 'valid',
            reason: `Passkey grant verified from comment ${comment.id}, expires ${exp}.`,
            commentId: comment.id,
            commentCreatedAt: comment.created_at ?? null,
            grantExp: exp,
            skippedByCap,
          };
        }
        if (result.reason === 'sha_mismatch') {
          if (!staleHead) {
            const oldFull = extractFullStaleHead(line, repo, pr.number);
            if (oldFull) {
              try {
                if (verifyPasskeyGrant(line, credential, { repo, pr: pr.number, head: oldFull, now }).valid) {
                  staleHead = oldFull.slice(0, 7);
                }
              } catch { /* unsigned or invalid old-head line; ignore */ }
            }
          }
        } else if (result.reason === 'expired') {
          const exp = extractExp(line) ?? 'unknown';
          expiredResult ??= {
            valid: false,
            state: 'invalid',
            code: 'expired',
            reason: `Passkey grant expired at ${exp}. Approve again on the grant page.`,
            detail: result.detail,
            grantExp: exp,
            skippedByCap,
          };
        } else {
          realError ??= {
            valid: false,
            state: 'invalid',
            code: result.reason || 'malformed',
            reason: `Grant invalid (${result.reason || 'malformed'}): ${result.detail ?? 'verification failed'}`,
            detail: result.detail,
            skippedByCap,
          };
        }
      }
    }
  }

  if (options.commentsTruncated) {
    return {
      valid: false,
      state: 'pending',
      code: 'comment_limit',
      reason: 'Waiting for grant: comment scan limit reached without a valid grant.',
      skippedByCap,
    };
  }
  if (expiredResult) return expiredResult;
  if (realError) return realError;
  if (staleHead) {
    return {
      valid: false,
      state: 'pending',
      code: 'sha_mismatch',
      reason: `Waiting for grant: PR changed since grant for older head ${staleHead}.`,
      skippedByCap,
    };
  }
  if (totalLines === 0) {
    return {
      valid: false,
      state: 'pending',
      code: 'missing',
      reason: `No passkey grant found for head ${head.slice(0, 7)}. Approve on the grant page.`,
      skippedByCap,
    };
  }
  return {
    valid: false,
    state: 'pending',
    code: 'missing',
    reason: `No passkey grant found for head ${head.slice(0, 7)}. Approve on the grant page.`,
    skippedByCap,
  };
}

export function githubClient(token, request = fetch) {
  if (!token) throw new Error('GitHub token required');
  return async (path, method = 'GET', body) => {
    if (!path.startsWith('/repos/')) throw new Error('Unexpected API path');
    const response = await request(`https://api.github.com${path}`, {
      method, headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28', 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) throw new Error(`GitHub API ${method} failed: HTTP ${response.status}`);
    return response.status === 204 ? null : response.json();
  };
}

export async function paginated(api, path, maxPages = Infinity) {
  const result = [];
  for (let page = 1; page <= maxPages; page++) {
    const items = await api(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
    if (!Array.isArray(items)) throw new Error('Invalid paginated API response');
    result.push(...items);
    if (items.length < 100) return result;
  }
  return result;
}

export const MAX_CHECK_RUN_PAGES = 10;
export const MAX_FILE_PAGES = 30;
export const MAX_PR_FILES = 3000;
export const MAX_RESTRICTED_COMMENT_BODY = 4 * MAX_INPUT_BYTES;

// Restricted-files grant (JAM-428): a PR that changes locked files needs BOTH the
// normal merge grant (sdlc-grant-v2 / opted-in contract grant) AND a verified
// sdlc-restricted-grant-v1 bound to the exact changed locked files and their head
// blob SHAs. Comment author is NEVER authority: the WebAuthn signature is.
export function verifyRestrictedGrantForPr({ pr, repo, head, files, protectedGlobs, comments, credential, now = Date.now(), commentsTruncated = false } = {}) {
  if (!/^[a-f0-9]{40}$/.test(head ?? '')) return { ok: false, code: 'malformed', reason: 'Invalid PR head SHA' };
  if (pr?.state !== 'open' || pr?.base?.ref !== 'main') return { ok: false, code: 'pr_state', reason: 'Open PR targeting main required' };
  if (pr?.head?.repo?.full_name !== repo) {
    return { ok: false, code: 'fork_pr', reason: 'Fork PR (or deleted fork) is not eligible for a restricted-files grant' };
  }
  if (!Number.isSafeInteger(pr?.number) || pr.number < 1) return { ok: false, code: 'malformed', reason: 'Invalid PR number' };
  const restricted = findChangedRestrictedFiles(files, protectedGlobs);
  if (!restricted.length) return { ok: true, code: 'restricted_none', reason: 'No locked files changed', restricted };
  if (commentsTruncated) {
    return { ok: false, code: 'comment_limit', reason: 'Comment scan limit reached; restricted-files grant cannot be verified', restricted };
  }
  let attempts = 0;
  let lastReason = null;
  for (const [, bucket] of orderCommentsWithPriority(Array.isArray(comments) ? comments : [])) {
    for (const c of bucket) {
      for (const line of extractRestrictedGrantLines(String(c?.body ?? '').slice(0, MAX_RESTRICTED_COMMENT_BODY), MAX_GRANT_LINES_PER_COMMENT)) {
        if (attempts++ >= MAX_VERIFY_ATTEMPTS) {
          return { ok: false, code: 'verification_limit', reason: 'Restricted-grant verification limit reached without a valid grant', restricted };
        }
        let result;
        try { result = verifyRestrictedGrant({ input: line, credential, expected: { repo, pr: pr.number, head, files: restricted }, now }); }
        catch { result = { valid: false, reason: 'malformed' }; }
        if (result.valid) {
          return {
            ok: true,
            code: 'valid',
            reason: `Verified sdlc-restricted-grant-v1 for ${restricted.length} locked file(s) from comment ${c.id}`,
            commentId: c.id,
            restricted,
          };
        }
        lastReason ??= result.reason || 'malformed';
      }
    }
  }
  return {
    ok: false,
    code: lastReason ? 'restricted_grant_invalid' : 'restricted_grant_missing',
    reason: lastReason
      ? `Restricted-files grant invalid (${lastReason}) for ${restricted.length} locked file(s)`
      : `Locked files changed without a sdlc-restricted-grant-v1 for head ${head.slice(0, 7)}`,
    restricted,
  };
}

// `.sdlc/protected-paths` read from the DEFAULT BRANCH through the API, never from the
// PR checkout. Returns null when unreadable (callers fail closed).
export async function loadProtectedPatterns(api, root) {
  try {
    const info = await api(root);
    const branch = typeof info?.default_branch === 'string' && info.default_branch ? info.default_branch : 'main';
    const pp = await api(`${root}/contents/.sdlc/protected-paths?ref=${encodeURIComponent(branch)}`);
    if (pp?.encoding !== 'base64' || typeof pp.content !== 'string') return null;
    const globs = Buffer.from(pp.content, 'base64')
      .toString('utf8')
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(line => line && !line.startsWith('#'));
    return globs.length ? globs : null;
  } catch {
    return null;
  }
}

// Wired into checkPullRequest and the native grant jobs: whenever any locked file
// changes on this head, a verified sdlc-restricted-grant-v1 is REQUIRED on top of the
// normal merge grant. `files` and `comments` may be null: the PR file list and PR
// comments are fetched here (bounded, fail-closed on truncation). Exported so the
// native sdlc / grant-valid job and the recheck workflow can enforce the same gate.
// `now` is a clock (function) or a fixed timestamp; a function is evaluated AFTER the
// protected-paths, file and comment reads so the expiry check cannot use a stale
// timestamp captured before them.
export async function enforceRestrictedGrant(api, repo, root, pr, number, head, files, comments, credentialLoader, now = Date.now) {
  if (Array.isArray(files) && files.length === 0) return { ok: true, restricted: [] };
  const patterns = await loadProtectedPatterns(api, root);
  if (!patterns) {
    return { ok: false, code: 'protected_paths_unreadable', reason: 'cannot read .sdlc/protected-paths from the default branch; failing closed' };
  }
  if (!Array.isArray(files)) {
    files = await paginated(api, `${root}/pulls/${number}/files`, MAX_FILE_PAGES);
  }
  const filesTruncated = files.length >= MAX_PR_FILES
    || (Number.isInteger(pr?.changed_files) && (pr.changed_files > files.length || pr.changed_files >= MAX_PR_FILES));
  if (filesTruncated) {
    return { ok: false, code: 'files_truncated', reason: `PR changed-file list truncated or exceeds the ${MAX_PR_FILES}-file API cap; failing closed` };
  }
  const restricted = findChangedRestrictedFiles(files, patterns);
  if (!restricted.length) return { ok: true, restricted };
  let commentList = comments;
  if (!Array.isArray(commentList)) {
    commentList = await paginated(api, `${root}/issues/${number}/comments`, MAX_COMMENT_PAGES);
  }
  const commentsTruncated = commentList.length >= MAX_COMMENT_PAGES * 100;
  const loaded = await credentialLoader(api, repo);
  if (!loaded?.credential) {
    return { ok: false, code: 'credential_unavailable', reason: loaded?.reason ?? 'passkey credential unavailable' };
  }
  const verdict = verifyRestrictedGrantForPr({
    pr,
    repo,
    head,
    files,
    protectedGlobs: patterns,
    comments: commentList,
    credential: loaded.credential,
    now: typeof now === 'function' ? now() : now,
    commentsTruncated,
  });
  if (verdict.ok) return { ok: true, restricted: verdict.restricted };
  if (!['malformed', 'pr_state', 'fork_pr'].includes(verdict.code)) {
    const cgRes = await tryContractAsGrant(
      api,
      repo,
      root,
      pr,
      number,
      head,
      () => Promise.resolve(loaded),
      typeof now === 'function' ? now() : now,
    );
    if (
      cgRes.optedIn &&
      cgRes.valid &&
      cgRes.restrictedAuthorized === true &&
      Array.isArray(cgRes.restrictedFiles) &&
      restricted.every((r) => cgRes.restrictedFiles.includes(r.path))
    ) {
      return { ok: true, restricted, authorizedBy: 'contract', hash: cgRes.hash };
    }
  }
  return { ok: false, code: verdict.code, reason: verdict.reason };
}

export async function listCheckRuns(api, root, sha, checkName, maxPages = MAX_CHECK_RUN_PAGES) {
  const runs = [];
  let truncated = false;
  for (let page = 1; page <= maxPages; page++) {
    const qs = `check_name=${encodeURIComponent(checkName)}&filter=all&per_page=100&page=${page}`;
    const data = await api(`${root}/commits/${sha}/check-runs?${qs}`);
    const batch = Array.isArray(data?.check_runs) ? data.check_runs : [];
    runs.push(...batch);
    if (batch.length < 100) return { runs, truncated: false };
    if (page === maxPages) truncated = true;
  }
  return { runs, truncated };
}

export async function listGrantRuns(api, root, sha) {
  const { runs, truncated } = await listCheckRuns(api, root, sha, CONTEXT);
  const filtered = runs.filter(r => r.name === CONTEXT && r.app?.id === ACTIONS_APP_ID);
  return Object.assign(filtered, { truncated });
}

// Newest grant-valid run on this head written by the Actions integration, or null.
async function newestRun(api, root, sha) {
  const runs = await listGrantRuns(api, root, sha);
  return runs.sort((a, b) => (b.id ?? 0) - (a.id ?? 0))[0] ?? null;
}

export function findCompetingRuns(runs, expectedExternalId) {
  return runs.filter(r => r.external_id !== expectedExternalId);
}

// Legacy runs created in_progress by the old waiting design; only our own lineage is ever retired.
export function findLegacyInProgressRuns(runs, expectedExternalId) {
  return runs.filter(r => r.external_id === expectedExternalId && r.status !== 'completed');
}

export async function checkContractGateEnrolled(api, root, head) {
  const { runs: rawRuns, truncated } = await listCheckRuns(api, root, head, CONTRACT_GATE_ENROLLED_CHECK);
  if (truncated) {
    return { ok: false, reason: `${CONTRACT_GATE_ENROLLED_CHECK} check-runs pagination exceeded limit; failing closed` };
  }
  const runs = rawRuns.filter(r => r.name === CONTRACT_GATE_ENROLLED_CHECK && r.app?.id === ACTIONS_APP_ID);
  const newest = runs.sort((a, b) => (b.id ?? 0) - (a.id ?? 0))[0] ?? null;
  if (!newest) {
    return { ok: false, reason: `Missing ${CONTRACT_GATE_ENROLLED_CHECK} check run from Actions app for current head ${head.slice(0, 7)}` };
  }
  if (newest.status !== 'completed' || newest.conclusion !== 'success') {
    const state = newest.status === 'completed' ? newest.conclusion : newest.status;
    return { ok: false, reason: `Newest ${CONTRACT_GATE_ENROLLED_CHECK} run for ${head.slice(0, 7)} is ${state}, not success` };
  }
  return { ok: true, runId: newest.id, checkRun: newest };
}

const stripEvalId = s => String(s ?? '').replace(/\s*eval_id=\S+/g, '').trim();

function titleFor(result) {
  if (result.valid) return 'Human grant valid';
  if (result.state === 'pending') return 'Waiting for grant';
  if (result.code === 'expired') return 'Grant expired';
  if (result.code === 'revoked') return 'Grant revoked';
  if (result.code === 'competing_run') return 'Competing grant-valid check run';
  if (result.code === 'contract_gate_failed') return 'Contract gate required';
  return 'Human grant invalid';
}


export async function tryContractAsGrant(api, repo, root, pr, number, head, getCredential, nowMs = Date.now()) {
  const entryWallMs = Date.now();
  const enrollment = classifyEnrollment(pr);
  if (!enrollment.enrolled || enrollment.isFork) return { optedIn: false };
  let loaded;
  try {
    loaded = await getCredential();
  } catch {
    return { optedIn: false };
  }
  if (!loaded?.credential) return { optedIn: false };

  let headCommitMessage = '';
  try {
    const headCommit = await api(`${root}/commits/${head}`);
    headCommitMessage = headCommit?.commit?.message ?? '';
  } catch {
    return { optedIn: false };
  }
  const ticketRes = resolveTrustedTicket(pr, { headCommitMessage });
  if (!ticketRes.ok) return { optedIn: false };
  const ticket = ticketRes.ticket;

  let branch = 'main';
  try {
    const info = await api(root);
    if (typeof info?.default_branch === 'string' && info.default_branch) branch = info.default_branch;
  } catch { /* fallback to main */ }

  let ledgerIssue;
  try {
    const cfgFile = await api(`${root}/contents/rules/contract-grants.json?ref=${encodeURIComponent(branch)}`);
    if (cfgFile?.encoding !== 'base64' || typeof cfgFile.content !== 'string') return { optedIn: false };
    const cfg = JSON.parse(Buffer.from(cfgFile.content, 'base64').toString('utf8'));
    if (!Number.isSafeInteger(cfg?.ledgerIssue) || cfg.ledgerIssue < 1) return { optedIn: false };
    ledgerIssue = cfg.ledgerIssue;
  } catch {
    return { optedIn: false };
  }

  let ledgerComments;
  try {
    ledgerComments = await paginated(api, `${root}/issues/${ledgerIssue}/comments`, MAX_COMMENT_PAGES);
  } catch {
    return {
      optedIn: true,
      valid: false,
      state: 'invalid',
      code: 'contract_ledger_read_failed',
      reason: 'cannot read contract ledger comments',
    };
  }
  if (ledgerComments.length >= MAX_COMMENT_PAGES * 100) {
    let extra;
    try {
      extra = await api(`${root}/issues/${ledgerIssue}/comments?per_page=100&page=${MAX_COMMENT_PAGES + 1}`);
    } catch {
      return {
        optedIn: true,
        valid: false,
        state: 'invalid',
        code: 'contract_ledger_truncated',
        reason: `contract ledger comments reached the ${MAX_COMMENT_PAGES * 100}-comment read limit; failing closed`,
      };
    }
    if (!Array.isArray(extra) || extra.length > 0) {
      return {
        optedIn: true,
        valid: false,
        state: 'invalid',
        code: 'contract_ledger_truncated',
        reason: `contract ledger comments exceed the ${MAX_COMMENT_PAGES * 100}-comment read limit; failing closed`,
      };
    }
  }

  const anyOpted = approvedContractForTicket(
    ledgerComments,
    loaded.credential,
    { repo, ticket, requireMergeGrant: true, requireApprovePlans: false },
    nowMs,
  );

  const cg = await checkContractGateEnrolled(api, root, head);
  if (!cg.ok) {
    if (!anyOpted) return { optedIn: false };
    const reason = cg.reason ?? '';
    if (/^Missing | is (in_progress|queued|waiting|pending|requested), not success/i.test(reason)) {
      return { optedIn: true, valid: false, state: 'pending', code: 'contract_gate_pending', reason };
    }
    return { optedIn: true, valid: false, state: 'invalid', code: 'contract_gate_failed', reason };
  }

  const provenance = await verifyContractGateCheckRunProvenance({
    repo,
    head,
    checkRun: cg.checkRun,
    prNumber: number,
    fetchJson: (path) => api(path),
  });
  if (!provenance.ok) {
    if (!anyOpted) return { optedIn: false };
    return {
      optedIn: true,
      valid: false,
      state: 'invalid',
      code: provenance.code,
      reason: provenance.reason,
    };
  }

  let annotations;
  try {
    annotations = await paginated(api, `${root}/check-runs/${cg.runId}/annotations`, 5);
  } catch {
    if (!anyOpted) return { optedIn: false };
    return {
      optedIn: true,
      valid: false,
      state: 'invalid',
      code: 'contract_gate_output_missing',
      reason: 'could not read contract-gate-enrolled check run annotations',
    };
  }

  const parsedOut = parseContractGateAnnotations(annotations, { repo, ticket, head });
  if (!parsedOut.ok) {
    if (!anyOpted) return { optedIn: false };
    return {
      optedIn: true,
      valid: false,
      state: 'invalid',
      code: parsedOut.code,
      reason: parsedOut.reason,
    };
  }

  // Strictly bind lookup to the hash validated by contract-gate-enrolled (CWE-863).
  const hasRestricted = Array.isArray(parsedOut.contract?.['restricted-files'])
    && parsedOut.contract['restricted-files'].length > 0;
  const approval = approvedContractForTicket(
    ledgerComments,
    loaded.credential,
    { repo, ticket, hash: parsedOut.hash, requireMergeGrant: true, requireApprovePlans: hasRestricted },
    nowMs,
  );
  if (!approval || approval.mergeGrant !== true) return { optedIn: false };

  const files = await paginated(api, `${root}/pulls/${number}/files`, MAX_FILE_PAGES);
  const filesTruncated = files.length >= MAX_PR_FILES
    || (Number.isInteger(pr.changed_files) && (pr.changed_files > files.length || pr.changed_files >= MAX_PR_FILES));

  let lockedPatterns;
  try {
    const pp = await api(`${root}/contents/.sdlc/protected-paths?ref=${encodeURIComponent(branch)}`);
    if (pp?.encoding === 'base64' && typeof pp.content === 'string') {
      lockedPatterns = Buffer.from(pp.content, 'base64')
        .toString('utf8')
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(line => line && !line.startsWith('#'));
    }
  } catch { /* fallback to default LOCKED */ }

  const readFileAtHead = async (filePath) => {
    try {
      const encoded = filePath.split('/').map(encodeURIComponent).join('/');
      const f = await api(`${root}/contents/${encoded}?ref=${head}`);
      if (f?.encoding !== 'base64' || typeof f.content !== 'string') return null;
      return Buffer.from(f.content, 'base64');
    } catch {
      return null;
    }
  };

  const evalRes = await evaluateContractAsGrant({
    pr,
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
      optedIn: true,
      valid: false,
      state: 'invalid',
      code: 'expired',
      reason: `Contract merge grant expired at ${evalRes.grantExp}. Approve again on the grant page.`,
      grantExp: evalRes.grantExp,
    };
  }
  return { optedIn: true, ...evalRes };
}

export async function checkPullRequest(api, repo, number, { mode = 'either', now = () => Date.now(), credentialLoader = loadCredential, evalId = process.env.GITHUB_RUN_ID ?? 'local' } = {}) {
  if (!new RegExp('^JamesMillerBlog/(agent-tools|blog)$').test(repo) || !Number.isSafeInteger(number) || number < 1) {
    throw new Error('Unsupported repository or PR');
  }
  parseGrantMode(mode);
  const root = `/repos/${repo}`;
  const pr = await api(`${root}/pulls/${number}`);
  const head = pr.head?.sha;
  const externalId = `grant-valid:${number}:${head}`;
  const evalStartedIso = new Date(now()).toISOString();
  const evalTag = `eval_id=${evalId}:${evalStartedIso}`;

  const initialRuns = await listGrantRuns(api, root, head);
  const initialLatest = [...initialRuns].sort((a, b) => (b.id ?? 0) - (a.id ?? 0))[0] ?? null;

  const publish = async (result, { recheck = true } = {}) => {
    // Re-check expiry immediately before writing success (closes mid-evaluation expiry race).
    if (recheck && result.valid && result.grantExp && Date.parse(result.grantExp) <= now()) {
      result = {
        valid: false,
        state: 'invalid',
        code: 'expired',
        reason: `Passkey grant expired at ${result.grantExp}. Approve again on the grant page.`,
        grantExp: result.grantExp,
      };
    }

    // Pre-write run list fetch & race guard: one listGrantRuns call serves the stale-write
    // guard, the competing-producer re-check and legacy in_progress retirement below.
    const currentRuns = recheck ? await listGrantRuns(api, root, head) : initialRuns;
    const latest = [...currentRuns].sort((a, b) => (b.id ?? 0) - (a.id ?? 0))[0] ?? null;

    // Pre-write race guard: if the newest run ID changed at all during evaluation, abort stale write.
    if (recheck && initialLatest?.id !== latest?.id) {
      return { written: false, aborted: true, effectiveResult: result };
    }
    if (recheck && result.code !== 'competing_run' && (currentRuns.truncated || findCompetingRuns(currentRuns, externalId).length > 0)) {
      return { written: false, aborted: true, effectiveResult: result };
    }

    // Revocation promotion: pending while a passing run already exists on this head means
    // the grant comment was deleted or edited out after the success was posted.
    if (result.state === 'pending' && latest && latest.status === 'completed' && (latest.conclusion === 'success' || latest.conclusion === 'neutral')) {
      result = {
        valid: false,
        state: 'invalid',
        code: 'revoked',
        reason: `Grant revoked or no longer present for head ${String(head ?? '').slice(0, 7)}.`,
      };
    }

    const title = titleFor(result);
    const codePrefix = result.code && result.code !== 'valid' && result.code !== 'missing' ? `code=${result.code} ` : '';
    const summary = `${codePrefix}${result.reason} ${evalTag}`.trim();

    if (result.state === 'pending') {
      // Waiting: no-op. Never create an in_progress run (the required check stays missing,
      // which GitHub reports as waiting), and never retire a legacy in_progress run while
      // ungranted (a neutral conclusion would count as passing).
      return { written: false, id: latest?.id, effectiveResult: result };
    }

    if (result.valid) {
      const stranded = findLegacyInProgressRuns(currentRuns, externalId);
      if (latest && latest.status === 'completed' && latest.conclusion === 'success') {
        // Idempotent success: heal any unretired legacy in_progress runs without a duplicate POST.
        for (const s of stranded) {
          await api(`${root}/check-runs/${s.id}`, 'PATCH', {
            status: 'completed',
            conclusion: 'neutral',
            external_id: externalId,
            output: {
              title: 'Superseded',
              summary: `Superseded by fresh ${CONTEXT} run ${latest.id} ${evalTag}`.trim(),
            },
          });
        }
        return { written: false, id: latest.id, effectiveResult: result };
      }
      // Fail-closed ordering: FIRST POST the fresh completed/success run, and only then
      // retire stranded legacy in_progress runs as completed/neutral (never PATCH to success).
      const created = await api(`${root}/check-runs`, 'POST', {
        name: CONTEXT,
        head_sha: head,
        status: 'completed',
        conclusion: 'success',
        external_id: externalId,
        output: { title, summary },
      });
      for (const s of stranded) {
        await api(`${root}/check-runs/${s.id}`, 'PATCH', {
          status: 'completed',
          conclusion: 'neutral',
          external_id: externalId,
          output: {
            title: 'Superseded',
            summary: `Superseded by fresh ${CONTEXT} run ${created?.id ?? 'new'} ${evalTag}`.trim(),
          },
        });
      }
      const written = { written: true, method: 'POST', id: created?.id, effectiveResult: result };
      // Read-after-write verification (best-effort when fake API returns no stored runs).
      if (recheck && written.id) {
        const after = await newestRun(api, root, head);
        if (after && after.id !== written.id && after.status === 'completed' && after.conclusion === 'failure') {
          return { written: false, aborted: true, effectiveResult: result };
        }
      }
      return written;
    }

    // Invalid: always a fresh POST completed/failure; never PATCH success to failure and
    // never PATCH a legacy in_progress run (no premature neutral while failing closed).
    if (latest && latest.status === 'completed' && latest.conclusion === 'failure' && stripEvalId(latest.output?.summary) === stripEvalId(summary)) {
      return { written: false, id: latest.id, effectiveResult: result };
    }
    const created = await api(`${root}/check-runs`, 'POST', {
      name: CONTEXT,
      head_sha: head,
      status: 'completed',
      conclusion: 'failure',
      external_id: externalId,
      output: { title, summary },
    });
    return { written: true, method: 'POST', id: created?.id, effectiveResult: result };
  };

  let result;
  // Transient API errors must propagate without publishing a check run:
  // ungranted PRs stay pending, existing runs are untouched, and the sweep
  // exits non-zero so the job visibly fails and is retried.
  const competing = findCompetingRuns(initialRuns, externalId);
  if (initialRuns.truncated || competing.length > 0) {
    result = {
      valid: false,
      state: 'invalid',
      code: 'competing_run',
      reason: initialRuns.truncated
        ? `${CONTEXT} check-runs pagination exceeded limit; failing closed`
        : `Competing ${CONTEXT} check run detected with unexpected external_id: ${competing[0].external_id ?? 'missing'}`,
    };
  } else {
    result = { valid: false, state: 'pending', code: 'missing', reason: `No passkey grant found for head ${String(head ?? '').slice(0, 7)}.` };
    if (mode === 'either') {
      const reviews = await paginated(api, `${root}/pulls/${number}/reviews`);
      result = evaluateGrant(pr, reviews);
    }
    let comments = null;
    let loaded = null;
    if (!result.valid) {
      loaded = await credentialLoader(api, repo);
      if (!loaded.credential) {
        result = { valid: false, state: 'invalid', code: 'credential_unavailable', reason: loaded.reason };
      } else {
        comments = await paginated(api, `${root}/issues/${number}/comments`, MAX_COMMENT_PAGES);
        const commentsTruncated = comments.length >= MAX_COMMENT_PAGES * 100;
        result = evaluatePasskeyGrant(pr, comments, loaded.credential, repo, now(), { commentsTruncated });
        if (!result.valid) {
          const cgRes = await tryContractAsGrant(
            api,
            repo,
            root,
            pr,
            number,
            head,
            () => Promise.resolve(loaded),
            now(),
          );
          if (cgRes.optedIn) {
            result = cgRes;
          }
        }
      }
    }
    let restricted = null;
    if (result.valid) {
      // Fail-closed 3000-file truncation check.
      const files = await paginated(api, `${root}/pulls/${number}/files`, MAX_FILE_PAGES);
      const filesTruncated = files.length >= MAX_PR_FILES
        || (Number.isInteger(pr.changed_files) && (pr.changed_files > files.length || pr.changed_files >= MAX_PR_FILES));
      if (filesTruncated) {
        result = {
          valid: false,
          state: 'invalid',
          code: 'files_truncated',
          reason: 'PR changed-file list truncated or exceeds 3000-file API cap; failing closed',
        };
      } else {
        // JAM-428: whenever any locked file changes on this head, a verified
        // sdlc-restricted-grant-v1 is REQUIRED on top of the normal merge grant.
        restricted = await enforceRestrictedGrant(api, repo, root, pr, number, head, files, comments, credentialLoader, now);
      }
    }
    if (result.valid) {
      // Enrolled PR contract-gate enforcement (REQ-GVC-1) pinned to Actions app 15368.
      // JAM-428: a verified sdlc-restricted-grant-v1 covering the exact changed locked
      // files is James's own passkey approval of those files, so it supersedes this one
      // redundant standalone gate here. The native grant job in self-gate.yml and the
      // merge path (checkContractGateEnrolledForMerge) keep enforcing
      // contract-gate-enrolled for every enrolled PR, locked files or not.
      const enrollment = classifyEnrollment(pr);
      const restrictedVerified = restricted?.ok === true
        && (restricted.restricted?.length ?? 0) > 0
        && restricted.authorizedBy !== 'contract';
      if (enrollment.enrolled && !restrictedVerified) {
        const cg = await checkContractGateEnrolled(api, root, head);
        if (!cg.ok) {
          result = { valid: false, state: 'invalid', code: 'contract_gate_failed', reason: cg.reason };
        }
      }
    }
    if (result.valid && restricted && !restricted.ok) {
      result = { valid: false, state: 'invalid', code: restricted.code, reason: restricted.reason };
    }
    // Check runs attach to a SHA, not a PR: fail closed if multiple open PRs share this head.
    const open = await paginated(api, `${root}/pulls?state=open`);
    if (open.filter(item => item.head?.sha === head).length > 1) {
      result = { valid: false, state: 'invalid', code: 'ambiguous_head', reason: 'Multiple open PRs share this head SHA; grant is ambiguous' };
    }
    const current = await api(`${root}/pulls/${number}`);
    if (current.head?.sha !== head || current.state !== 'open' || current.base?.ref !== 'main') {
      result = { valid: false, state: 'invalid', code: 'pr_changed', reason: 'PR changed during grant validation' };
    } else if (Number.isInteger(current.changed_files) && Number.isInteger(pr.changed_files) && current.changed_files !== pr.changed_files) {
      result = { valid: false, state: 'invalid', code: 'pr_changed', reason: 'PR changed-file count changed during grant validation' };
    }
  }

  const pub = await publish(result);
  if (pub?.aborted) {
    return { valid: false, state: 'invalid', code: 'race_aborted', reason: 'Concurrent check run changed state during evaluation' };
  }
  return pub?.effectiveResult ?? result;
}

function memoizeLoader(load) {
  const cache = new Map();
  return (api, repo) => {
    if (!cache.has(repo)) cache.set(repo, load(api, repo).catch(error => { cache.delete(repo); throw error; }));
    return cache.get(repo);
  };
}

export async function main(env = process.env) {
  const repo = env.GITHUB_REPOSITORY;
  if (!new RegExp('^JamesMillerBlog/(agent-tools|blog)$').test(repo ?? '')) throw new Error('Unsupported repository');
  const mode = parseGrantMode(env.GRANT_MODE);
  const api = githubClient(env.GITHUB_TOKEN);
  const credentialLoader = memoizeLoader(loadCredential);
  const prs = await paginated(api, `/repos/${repo}/pulls?state=open&base=main`);
  let failed = false;
  for (const pr of prs) {
    try {
      const result = await checkPullRequest(api, repo, pr.number, { mode, credentialLoader });
      console.log(JSON.stringify({ pr: pr.number, ...result }));
    } catch (error) {
      failed = true;
      console.error(JSON.stringify({ pr: pr.number, error: error.message }));
    }
  }
  if (failed) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
