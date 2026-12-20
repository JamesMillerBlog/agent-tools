# Grant comment format

The relay and the Mac hand-back (`bin/grant-post.mjs`) post the signed grant as a PR comment. The
visible text is short; the signed `sdlc-grant-v2` line is hidden in an HTML comment on its own line.

## Sample (what GitHub shows)

> Grant from James (passkey) for JamesMillerBlog/agent-tools#7 @ aaaaaaa, expires Mon 21 Dec 2026 11:00 UTC

Batch:

> Grant from James (passkey) for 2 PRs, expires Mon 21 Dec 2026 11:00 UTC:
> - JamesMillerBlog/agent-tools#7 @ aaaaaaa
> - JamesMillerBlog/blog#3 @ ccccccc

## Sample (the raw API `body`)

```
Grant from James (passkey) for JamesMillerBlog/agent-tools#7 @ aaaaaaa, expires Mon 21 Dec 2026 11:00 UTC

<!-- sdlc-grant-v2 eyJleHAi...base64url... -->
```

## Why an HTML comment

- GitHub renders it as nothing, and the API `body` returns it byte for byte (the body is the raw
  markdown). A collapsed `<details>` block would show a disclosure triangle and need a multi-line parse.
- base64url cannot contain `>`, so the payload can never close the comment early.
- One regex per line: `^<!-- (sdlc-grant-v2 [A-Za-z0-9_-]+) -->$`.

## Trust

The visible text is cosmetic. `formatGrantComment(grantLine, entries, exp)` builds it only from the
already-verified entries/exp and throws on anything not shaped like a verified entry. `extractGrantLine`
returns the signed line only (new hidden form or the old raw `sdlc-grant-v2 <b64>` line);
`sdlc / grant-valid` then verifies the signature itself and ignores all other text. Text claiming a
different PR or sha cannot change the verdict. Relay idempotency is by the hidden line.

Code: `src/lib/grant-comment.js`. Tests: `test/grant-comment.test.js`, `test/relay.test.js`,
`test/s3d-grant-valid-extract.test.js`.

## Rollout order

1. Merge this PR (adds `src/lib/grant-comment.js`, relay change).
2. Patricia applies `patches/s3d/grant-valid-extract.patch` (`git apply`) to `bin/grant-valid.mjs` in
   agent-tools so `grant-valid` accepts both formats. **Do this before redeploying the relay**, or
   new-format comments are not recognised.
3. The blog repo's `grant-valid` uses its own vendored `./lib/grant.mjs`; it needs the same change
   with a vendored `grant-comment.mjs` before the relay posts new-format comments on blog PRs.
   Not part of this PR.

## Follow-up for `bin/grant-post.mjs` (PR 49, not touched here)

PR 49 posts the raw line. Two small changes, after PR 49 is on main:

```diff
 // bin/grant-post.mjs
+import { formatGrantComment } from '../src/lib/grant-comment.js';
 ...
-        await stage(['bin/lib/grant-post-remote.mjs']);
-        const r = await inside([...], JSON.stringify({ repo, prs, body: line }));
+        await stage(['bin/lib/grant-post-remote.mjs', 'src/lib/grant.js', 'src/lib/grant-comment.js']);
+        const r = await inside([...], JSON.stringify({ repo, prs, body: formatGrantComment(line, entries, exp) }));

 // bin/lib/grant-post-remote.mjs  (validation of `body`)
-  || typeof body !== 'string' || !body.startsWith('sdlc-grant-v2 ') || Buffer.byteLength(body) > 8192 || /[\r\n]/.test(body)) {
+  || typeof body !== 'string' || !extractGrantLine(body) || Buffer.byteLength(body) > 9216) {
```

(`extractGrantLine` imported in the remote script from the staged `src/lib/grant-comment.js`; adjust the
stage paths to match how `STAGE_DIR` lays files out.)
