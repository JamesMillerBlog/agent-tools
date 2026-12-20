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

## Deploy order

Land both verifier patches first, then redeploy the relay. A relay posting new-format comments before
a repo's `grant-valid` understands them leaves grants unrecognised in that repo.

1. Merge this PR (adds `src/lib/grant-comment.js` and the relay change; the relay is not redeployed yet).
2. Patricia applies `patches/s3d/grant-valid-extract.patch` in agent-tools (`git apply`, touches
   `bin/grant-valid.mjs`).
3. Patricia applies `patches/s3d/blog.grant-valid-extract.patch` in JamesMillerBlog/blog (`git apply`,
   touches `bin/grant-valid.mjs` and adds the vendored `bin/lib/grant-comment.mjs`; blog vendors
   `grant.mjs` the same way). Apply-checked against blog main `bb89be2`.
4. Only then run `relay/deploy.sh` to redeploy the relay.

Both verifiers accept old and new formats, so steps 2 and 3 are safe on their own and in either order.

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
