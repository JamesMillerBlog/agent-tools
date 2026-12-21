# JAM-363 review-thread CLI evidence

Scope: `sdlc pr threads`, `reply`, and `resolve`, App-only mounted credentials,
exact existing repository allowlist, review-thread membership, reply validation,
App attribution, retry deduplication, pagination, and unchanged gh write shim.
No locked paths or gh shim were changed. No live PR used as a command test target.

## Tests first

Host runtime: Node.js v23.11.0 (repository target is Node.js 22).

1. Before implementation: `npx vitest run test/pr-threads.test.js`, **exit 1**;
   16 failed, 27 passed. New actions were absent and returned usage failures.
2. Initial implementation regression:
   `npx vitest run test/pr-threads.test.js test/pr.test.js`, **exit 0**;
   136 passed. An intervening run failed because a fake installation-token
   fixture contained a hyphen; corrected the fake to the installation-token
   alphabet before this green result.
3. Expanded regression:
   `npx vitest run test/pr-threads.test.js test/pr.test.js test/pr-body.test.js test/skills.test.js`,
   **exit 0**; 219 passed across four files.
4. Primary LSP diagnostics for the five changed JavaScript modules/test files:
   zero errors. `lens_diagnostics mode=all severity=error`: zero errors.
5. `git diff --check`, **exit 0**.
6. Full host `npm test`, **exit 0**: seven Node acceptance tests passed;
   Vitest reported 61 files passed, 1669 passed, 73 expected failures and two
   skipped tests (1744 total). Expected failures and skips are not live proof.
7. Isolated Node.js 22 check: archive staged source using
   `git archive "$(git write-tree)"`, stream through Docker stdin without mounts
   or credentials, and run the expanded regression. First `node:22` image run
   exited 1 (218 passed, one existing privacy test failed closed because
   gitleaks was absent). Retried once with `sdlc-local:latest`, Node.js v22.19.0
   and gitleaks 8.30.1: **exit 0**, all 219 tests passed. `npm ci --ignore-scripts`
   reported one moderate dependency advisory; no dependency changes were made.

All new command execution uses fake token readers and request-boundary GitHub
stubs; no human credential fallback or live reply/resolve call was used. Coverage
includes numeric and node comment IDs, foreign threads, copied markers, changed
bodies, lost mutation responses, multiple thread/comment pages, repeated cursors,
GraphQL errors, wrong mutation identity, privacy refusal, placeholder bodies,
forbidden review actions, and missing/non-installation mounted credentials.

## Limits

This checkout at base `0b1b616` has no `coderabbit-tag.js` or existing generic
review-reply idempotency helper. Implementation reuses `createGitHub`,
`readToken` with an empty fallback environment, `APP_LOGIN`, `ALLOWED_REPOS`,
shared prose-placeholder rules, and the privacy gate, with a small scoped
reply-marker helper where the checkout lacked one.

Retry deduplication is not a distributed mutex for concurrent identical writers.
The coordinator owns live verification on PR 95 after merge, not this PR.
