# S3.4 proof (JAM-358). Paths relative to repo root. Date: 2026-12-20T14:16:51Z
Runner note: repo tests are vitest files (npm test); the new tests follow that, not node --test.

## 1. Full suite (npm test, unpatched tree)
 Test Files  22 passed (22)
      Tests  726 passed (726)
   Start at  14:16:52
   Duration  8.00s (tests 94%, transform 3%, import 2%)

exit=0

## 2. Suites by name
- test/grant-flow.test.js
      Tests  59 passed (59)
exit=0
- test/s3b-trigger.test.js
      Tests  12 passed (12)
exit=0
- test/grant-page.test.js
      Tests  30 passed (30)
exit=0
- test/s3-grant-valid.test.js
      Tests  22 passed (22)
exit=0

## 3. Patch apply-check against current main of each repo
agent-tools: git apply --check patches/s3b/agent-tools.grant-valid-trigger.patch
exit=0
blog (anonymous clone of main): git apply --check patches/s3b/blog.grant-valid-trigger.patch
exit=0

## 4. actionlint v1.7.7 on the patched workflow of each repo (scratch copies, patch applied with git apply)
agent-tools git apply exit=0
agent-tools: actionlint .github/workflows/grant-valid.yml
exit=0
blog git apply exit=0
blog: actionlint .github/workflows/grant-valid.yml
exit=0

## 5. Full suite with the s3b patch applied (agent-tools scratch copy)
 Test Files  22 passed (22)
      Tests  726 passed (726)
   Start at  14:17:02
   Duration  9.60s (tests 96%, transform 2%, import 1%)

exit=0

## 6. CLI usage exits (no network)
grant-request (no args) exit=2
grant-request (bad repo) exit=2
grant-request (exp 25h) exit=2
grant-post (no args) exit=2
