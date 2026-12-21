# JAM-363 review-thread CLI evidence

Scope: `sdlc pr threads`, `reply`, and `resolve`, App-only mounted credentials,
exact existing repository allowlist, review-thread membership, reply validation,
App attribution, retry deduplication, pagination, and unchanged gh write shim.
No locked paths or gh shim were changed. No live PR used as a reply/resolve test target.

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
8. After rebase onto `1def9e7` and reuse of the CodeRabbit marker helper,
   full `npm test` on source commit `8ee9b05` exited **0**: seven acceptance
   tests passed; Vitest reported 63 files passed, 1695 passed, 73 expected
   failures and two skipped tests (1770 total).
9. Isolated Node.js v22.19.0/gitleaks 8.30.1 on the same rebased source:
   `npx vitest run test/pr-threads.test.js test/pr.test.js test/pr-body.test.js test/skills.test.js test/coderabbit-tag.test.js`,
   **exit 0**, all 231 tests passed across five files. No mounts or credentials.
10. Final shared-helper config reader also sanitizes malformed/unreadable config
    errors without changing valid-config behavior. Repeated full host `npm test`,
    **exit 0** (1695 passed, 73 expected failures, two skipped; seven acceptance
    tests passed), and isolated Node.js 22 focused regression, **exit 0**
    (231 passed). Subsequent amendment adds evidence prose only.

All unit/regression command execution uses fake token readers and request-boundary
GitHub stubs; no human credential fallback or live reply/resolve call was used.
The coordinator separately authorized a read-only live `sdlc pr threads 95`
query before merge; its output is attached to the PR body if that check succeeds.
Coverage includes numeric and node comment IDs, foreign threads, copied markers, changed
bodies, lost mutation responses, multiple thread/comment pages, repeated cursors,
GraphQL errors, wrong mutation identity, privacy refusal, placeholder bodies,
forbidden review actions, and missing/non-installation mounted credentials.

## Limits

Initial checkout at base `0b1b616` lacked `coderabbit-tag.js`. After publication,
main advanced to `1def9e7` with that helper; the coordinator authorized rebasing
and lease-protected republication. Marker lookup now shares `findMarkedComment`
with the existing CodeRabbit poster, adding strict App attribution and exact-body
matching for review replies without changing the existing tag policy.
Implementation also reuses `createGitHub`, `readToken` with an empty fallback
environment, `APP_LOGIN`, `ALLOWED_REPOS`, shared prose-placeholder rules, and
the privacy gate.

Retry deduplication is not a distributed mutex for concurrent identical writers.
The coordinator owns live verification on PR 95 after merge, not this PR.
