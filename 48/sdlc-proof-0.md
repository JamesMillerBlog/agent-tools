# S3.2b proof
Sun Dec 20 13:58:34 UTC 2026

Root cause: test bug. main() verifies with the real clock; test grant used fixed exp 2026-12-20T13:00Z, expired once wall clock passed it. Patch is correct.

$ npx vitest run
 Test Files  20 passed (20)
      Tests  655 passed (655)
exit=0

## agent-tools: patch on current main (48a7410)
$ git apply --check patches/s3/agent-tools.grant-valid.patch
exit=0

$ git apply patches/s3/agent-tools.grant-valid.patch
exit=0

$ npx vitest run
 Test Files  20 passed (20)
      Tests  655 passed (655)
exit=0

## blog main e8c09d3
$ git apply --check patches/s3/blog.grant-valid.patch
exit=0

$ git apply patches/s3/blog.grant-valid.patch
exit=0

$ node -e import('./bin/grant-valid.mjs').then(m=>{if(typeof m.checkPullRequest!=='function')process.exit(3)})
exit=0


Patches unchanged (regeneration not needed: both apply cleanly and suite green).
