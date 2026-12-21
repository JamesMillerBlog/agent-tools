import { pathToFileURL } from 'node:url';
import { verify as verifyPasskeyGrant, MAX_INPUT_BYTES } from '../src/lib/grant.js';
import { extractGrantLines } from '../src/lib/grant-comment.js';

export const CONTEXT = 'sdlc / grant-valid';
export const HUMAN = 'JamesMillerBlog';
export const ACTIONS_APP_ID = 15368;

// A review is a GitHub-recorded human action, bound by GitHub to commit_id.
// Never accept issue comments, labels, actor names supplied by PR code, or dates.
export function evaluateGrant(pr, reviews) {
  const sha = pr.head?.sha;
  if (!/^[a-f0-9]{40}$/.test(sha ?? '')) return { valid: false, reason: 'Invalid PR head SHA' };
  if (pr.state !== 'open' || pr.base?.ref !== 'main') return { valid: false, reason: 'Open PR targeting main required' };
  const human = reviews.filter(review => review.user?.login === HUMAN
    && review.user.type === 'User' && review.user.login !== pr.user?.login
    && !review.performed_via_github_app && review.commit_id === sha
    && review.submitted_at && Number.isSafeInteger(review.id));
  // Latest submitted human review at this SHA supersedes earlier decisions.
  const latest = human.sort((a, b) => b.id - a.id)[0];
  if (!latest || !['APPROVED', 'COMMENTED'].includes(latest.state)
      || latest.body !== `sdlc-grant:${sha}`) {
    return { valid: false, reason: 'No current-head human merge grant' };
  }
  return { valid: true, reason: `Human grant recorded in review ${latest.id}`, reviewId: latest.id };
}

export const CREDENTIAL_PATH = 'rules/grant-credential.json';
export const GRANT_MODES = Object.freeze(['either', 'passkey']);
// Bounds: a flood of junk comments must not turn into unbounded work.
export const MAX_COMMENT_PAGES = 20;
export const MAX_COMMENT_BODY = 4 * MAX_INPUT_BYTES;
export const MAX_LINES_PER_COMMENT = 5;
export const MAX_VERIFY_ATTEMPTS = 500;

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

// Comment author is deliberately ignored: the WebAuthn signature is the only authority.
// Newest comments are examined first and only a bounded number of lines are verified.
export function evaluatePasskeyGrant(pr, comments, credential, repo, now) {
  const head = pr.head?.sha;
  if (!/^[a-f0-9]{40}$/.test(head ?? '')) return { valid: false, reason: 'Invalid PR head SHA' };
  if (pr.state !== 'open' || pr.base?.ref !== 'main') return { valid: false, reason: 'Open PR targeting main required' };
  const ordered = [...comments].filter(c => typeof c?.body === 'string').sort((a, b) => (Number(b.id) || 0) - (Number(a.id) || 0));
  let attempts = 0;
  for (const comment of ordered) {
    // Old raw line or new hidden `<!-- sdlc-grant-v2 ... -->` line; visible text is never trusted.
    const lines = extractGrantLines(comment.body.slice(0, MAX_COMMENT_BODY), MAX_LINES_PER_COMMENT);
    for (const line of lines) {
      if (attempts++ >= MAX_VERIFY_ATTEMPTS) return { valid: false, reason: 'no current-head grant (verification limit reached)' };
      let result;
      try { result = verifyPasskeyGrant(line, credential, { repo, pr: pr.number, head, now }); } catch { result = { valid: false }; }
      if (result.valid) return { valid: true, reason: `Passkey grant verified from comment ${comment.id}`, commentId: comment.id };
    }
  }
  return { valid: false, reason: 'no current-head grant' };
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

export async function checkPullRequest(api, repo, number, { mode = 'either', now = () => Date.now(), credentialLoader = loadCredential } = {}) {
  if (!new RegExp("^JamesMillerBlog/(agent-tools|blog)$").test(repo) || !Number.isSafeInteger(number) || number < 1) throw new Error('Unsupported repository or PR');
  parseGrantMode(mode);
  const root = `/repos/${repo}`;
  const pr = await api(`${root}/pulls/${number}`);
  // Never create an in_progress run: a merge attempted while one exists sees the newest
  // "sdlc / grant-valid" run as not completed and the ruleset reports it as expected.
  // Compute first, then write one already-completed run, and only when it would change anything.
  const publish = async (conclusion, title, summary) => {
    const latest = await newestRun(api, root, pr.head.sha);
    // A valid grant is one check per head: a second valid comment (different summary) must not add a run.
    const same = latest && latest.status === 'completed' && latest.conclusion === conclusion && (conclusion === 'success' || latest.output?.summary === summary);
    if (same) return false;
    await api(`${root}/check-runs`, 'POST', { name: CONTEXT, head_sha: pr.head.sha, status: 'completed', conclusion,
      external_id: `grant-valid:${number}:${pr.head.sha}`, output: { title, summary } });
    return true;
  };
  let result;
  try {
    result = { valid: false, reason: 'no current-head grant' };
    if (mode === 'either') {
      const reviews = await paginated(api, `${root}/pulls/${number}/reviews`);
      result = evaluateGrant(pr, reviews);
    }
    if (!result.valid) {
      const loaded = await credentialLoader(api, repo);
      if (!loaded.credential) result = { valid: false, reason: loaded.reason };
      else result = evaluatePasskeyGrant(pr, await paginated(api, `${root}/issues/${number}/comments`, MAX_COMMENT_PAGES), loaded.credential, repo, now());
    }
    // Check runs attach to a SHA, not a PR: a grant on one PR must not turn
    // green a different open PR at the same head. Fail closed on any sharing.
    const open = await paginated(api, `${root}/pulls?state=open`);
    if (open.filter(item => item.head?.sha === pr.head.sha).length > 1) {
      result = { valid: false, reason: 'Multiple open PRs share this head SHA; grant is ambiguous' };
    }
    const current = await api(`${root}/pulls/${number}`);
    if (current.head.sha !== pr.head.sha || current.state !== 'open' || current.base.ref !== 'main') {
      result = { valid: false, reason: 'PR changed during grant validation' };
    }
  } catch (error) {
    // Fail closed with a completed failure run; the original error stays the one reported.
    try { await publish('failure', 'Grant validation failed closed', 'Review API unavailable or invalid response; retry required.'); } catch { /* keep original error */ }
    throw error;
  }
  await publish(result.valid ? 'success' : 'failure', result.valid ? 'Human grant valid' : 'Human grant required', result.reason);
  return result;
}

// Newest grant-valid run on this head written by the Actions integration, or null.
async function newestRun(api, root, sha) {
  const data = await api(`${root}/commits/${sha}/check-runs?check_name=${encodeURIComponent(CONTEXT)}&filter=all&per_page=100`);
  const runs = (data?.check_runs ?? []).filter(r => r.name === CONTEXT && r.app?.id === ACTIONS_APP_ID);
  return runs.sort((a, b) => b.id - a.id)[0] ?? null;
}

// One credential read per run, not per PR.
function memoizeLoader(load) {
  const cache = new Map();
  return (api, repo) => {
    if (!cache.has(repo)) cache.set(repo, load(api, repo).catch(error => { cache.delete(repo); throw error; }));
    return cache.get(repo);
  };
}

export async function main(env = process.env) {
  const repo = env.GITHUB_REPOSITORY;
  if (!new RegExp("^JamesMillerBlog/(agent-tools|blog)$").test(repo ?? '')) throw new Error('Unsupported repository');
  const mode = parseGrantMode(env.GRANT_MODE);
  const api = githubClient(env.GITHUB_TOKEN);
  const credentialLoader = memoizeLoader(loadCredential);
  // Always enumerate open main PRs: schedule picks up reviews without running
  // pull_request_review workflows from an untrusted PR merge ref.
  const prs = await paginated(api, `/repos/${repo}/pulls?state=open&base=main`);
  let failed = false;
  // One bad PR must not stop the refresh of the rest.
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
