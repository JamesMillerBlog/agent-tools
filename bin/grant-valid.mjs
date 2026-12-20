import { pathToFileURL } from 'node:url';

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

export async function paginated(api, path) {
  const result = [];
  for (let page = 1; ; page++) {
    const items = await api(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
    if (!Array.isArray(items)) throw new Error('Invalid paginated API response');
    result.push(...items);
    if (items.length < 100) return result;
  }
}

export async function checkPullRequest(api, repo, number) {
  if (!new RegExp("^JamesMillerBlog/(agent-tools|blog)$").test(repo) || !Number.isSafeInteger(number) || number < 1) throw new Error('Unsupported repository or PR');
  const root = `/repos/${repo}`;
  const pr = await api(`${root}/pulls/${number}`);
  const run = await api(`${root}/check-runs`, 'POST', { name: CONTEXT, head_sha: pr.head.sha,
    status: 'in_progress', external_id: `grant-valid:${number}:${pr.head.sha}` });
  let result;
  try {
    const reviews = await paginated(api, `${root}/pulls/${number}/reviews`);
    result = evaluateGrant(pr, reviews);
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
    await api(`${root}/check-runs/${run.id}`, 'PATCH', { status: 'completed', conclusion: 'failure',
      output: { title: 'Grant validation failed closed', summary: 'Review API unavailable or invalid response; retry required.' } });
    throw error;
  }
  await api(`${root}/check-runs/${run.id}`, 'PATCH', { status: 'completed',
    conclusion: result.valid ? 'success' : 'failure', output: { title: result.valid ? 'Human grant valid' : 'Human grant required', summary: result.reason } });
  return result;
}

export async function main(env = process.env) {
  const repo = env.GITHUB_REPOSITORY;
  if (!new RegExp("^JamesMillerBlog/(agent-tools|blog)$").test(repo ?? '')) throw new Error('Unsupported repository');
  const api = githubClient(env.GITHUB_TOKEN);
  // Always enumerate open main PRs: schedule picks up reviews without running
  // pull_request_review workflows from an untrusted PR merge ref.
  const prs = await paginated(api, `/repos/${repo}/pulls?state=open&base=main`);
  let failed = false;
  // One bad PR must not stop the refresh of the rest.
  for (const pr of prs) {
    try {
      const result = await checkPullRequest(api, repo, pr.number);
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
