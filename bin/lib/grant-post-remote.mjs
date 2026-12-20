// Runs INSIDE a recipe container only (staged over stdin by bin/grant-post.mjs). Builtins only.
// Reads the repo-scoped app token from the container tmpfs, posts the grant line as an issue comment on each PR.
// stdin: {"repo":"owner/name","prs":[1,2],"body":"sdlc-grant-v2 ..."}. stdout: one JSON line per PR.
// Never prints the token or any response body; on failure reports the HTTP status and the permission header only.
import { readFileSync } from 'node:fs';

const input = JSON.parse(readFileSync(0, 'utf8'));
const { repo, prs, body } = input;
if (!/^[\w.-]+\/[\w.-]+$/.test(repo ?? '') || !Array.isArray(prs) || prs.length < 1 || prs.length > 10 || !prs.every(n => Number.isSafeInteger(n) && n > 0)
  || typeof body !== 'string' || !body.startsWith('sdlc-grant-v2 ') || Buffer.byteLength(body) > 8192 || /[\r\n]/.test(body)) {
  console.log(JSON.stringify({ ok: false, error: 'invalid input' }));
  process.exit(2);
}
let token;
try { token = readFileSync('/run/sdlc/token', 'utf8').trim(); } catch { token = ''; }
if (!token || /\s/.test(token)) { console.log(JSON.stringify({ ok: false, error: 'no app token in container' })); process.exit(2); }
let failed = false;
for (const pr of prs) {
  let line;
  try {
    const res = await fetch(`https://api.github.com/repos/${repo}/issues/${pr}/comments`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000),
      headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28', 'Content-Type': 'application/json' },
      body: JSON.stringify({ body }),
    });
    line = { pr, status: res.status, ok: res.status === 201 };
    if (!line.ok) line.acceptedPermissions = res.headers.get('x-accepted-github-permissions') ?? null;
  } catch { line = { pr, status: 0, ok: false, error: 'request failed' }; }
  if (!line.ok) failed = true;
  console.log(JSON.stringify(line));
}
process.exit(failed ? 1 : 0);
