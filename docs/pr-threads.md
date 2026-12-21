# App-authored review thread replies and resolution

`JAM-363`: recipe workers can answer and resolve review feedback without relaxing
`image/gh-shim`. These commands support only `JamesMillerBlog/agent-tools` and
`JamesMillerBlog/blog` and require the GitHub App installation token mounted at
`/run/sdlc/token`. They never fall back to `GH_TOKEN`, `GITHUB_TOKEN`, or a human
login. The recipe provisioner supplies the mounted App credential; the CLI
reuses `readToken` for non-empty, whitespace-free validation and treats token
contents as opaque, without guessing a `ghs_` or other prefix. Repository
allowlist, PR membership, fixed API origin, and reply attribution remain enforced.
No token values should appear in commands, logs, or proof artifacts.

## Commands

Run inside the recipe container with its assigned App credential:

```sh
sdlc pr threads 7 --json
sdlc pr reply 7 --thread PRRT_example --body-file /tmp/review-reply.md --json
sdlc pr resolve 7 --thread PRRT_example --json
```

`threads` is read-only (GraphQL query, not mutation). It lists each thread's `id`,
`path`, `line` (possibly null), `resolved`, `outdated`, first comment `author`
(possibly null for deleted authors), and whitespace-normalized 160-character
`snippet`. All thread and comment pages are read; incomplete responses fail
closed. Deleted/unavailable PRs also fail closed.

`reply` requires a UTF-8 body file, at most 60,000 bytes, with meaningful text.
Empty, punctuation-only, HTML-comment-only, placeholder, and unedited template
bodies are refused before token or network work. Short substantive replies are
valid. No `--body` flag or inline shell reply text is accepted. Describe the fix,
commit, and verification honestly. The privacy gate scans the final published
body before posting.

`--thread` accepts the thread's GraphQL `PRRT_...` ID, a review comment's GraphQL
`PRRC_...` ID, or its numeric database ID. Comment IDs are resolved to canonical
threads using only this PR's own review-thread connection. Issue comments and
foreign-PR IDs are refused before mutation. A fixed
`addPullRequestReviewThreadReply` mutation posts as `agent-sdlc-tools[bot]`;
its response must confirm App attribution.

Replies include a hidden marker keyed by canonical thread ID and SHA-256 of the
exact UTF-8 file bytes. A later retry checks every comment page and reuses only
an identical body and marker authored by our App, including after a response is
lost. Different bodies produce new replies; copied markers by other authors do
not suppress posting. Keep the body file unchanged when retrying. This is
retry deduplication, not a cross-process mutex: do not issue concurrent identical
replies to the same thread.

`resolve` accepts only a `PRRT_...` thread ID and verifies membership in this PR
before its fixed `resolveReviewThread` mutation. Resolve only after addressing
feedback and posting a substantive reply. It prints `resolved: true` only after
GitHub confirms resolution (or the query already reported it resolved). Repeating
resolution of an already resolved thread is read-only.

## Hard boundaries and evidence

These commands expose no merge, approval, request-changes, review submission,
dismissal, comment edit, or comment deletion operations. The gh shim remains
unchanged. Do not bypass a refusal with direct API calls or human credentials.
Exit codes follow `sdlc pr`: 0 success, 1 credential/API/privacy failure, 2 usage
or membership refusal. `--json` uses the existing CLI result envelope.

Tests use stubbed GitHub requests and fake token readers only:

```sh
npx vitest run test/pr-threads.test.js test/pr.test.js
```

Do not exercise `reply` or `resolve` on a live PR before this change is merged.
The implementation PR is not a live write-test target. A coordinator may
separately authorize a read-only `threads` query for evidence before merge.
After merge, the coordinator owns the separate PR 95 write check against its
already-fixed CodeRabbit threads.
