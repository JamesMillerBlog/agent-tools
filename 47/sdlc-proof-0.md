# S3.2 proof (real exit codes)
Sun Dec 20 09:12:58 UTC 2026

$ npx vitest run
 Test Files  19 passed (19)
      Tests  625 passed (625)
   Start at  09:12:58
   Duration  8.26s (transform 255ms, setup 0ms, collect 890ms, tests 26.78s, environment 2ms, prepare 998ms)

exit=0

## patched suite (full repo copy with patches/s3/agent-tools patch applied)

$ npx vitest run
 Test Files  19 passed (19)
      Tests  625 passed (625)
   Start at  09:13:07
   Duration  9.07s (transform 393ms, setup 0ms, collect 1.05s, tests 30.59s, environment 2ms, prepare 1.24s)

exit=0

## git apply --check on pristine origin/main worktree
exit=0

## git apply --check on fresh clone of JamesMillerBlog/blog main
e8c09d3 ci(grant-valid): run after sdlc via workflow_run; stricter grant checks (#143)
exit=0
plain node import: function
exit=0

## debug leftovers
patches/s3/agent-tools.grant-valid.patch:0
patches/s3/blog.grant-valid.patch:0

## PR notes
- Carries PR 45 commits (S3.1/S3.1b grant verifier, JAM-358) until PR 45 merges; main was merged into the branch.
- GRANT_MODE default is `either` (review grant from CP2 still accepted); `passkey` ignores review grants.
- patches/s3/** is not a protected path yet (S3.5). No workflow edits (S3.4): the credential is read via the API with contents: read, comments via pull-requests: read, both already in grant-valid.yml permissions.
- Blog patch vendors the verifier as bin/lib/grant.mjs (.mjs so plain node loads it as ESM; blog package.json has no "type": "module"); test asserts byte-identity with src/lib/grant.js.
- bin/s3-verify-run.mjs needs a window where the default-branch rules/grant-credential.json is the PUBLIC half of the throwaway fixture (`--init` prints it); refuses with any other credential.
- Known limitation: anyone can comment, so a flood of >500 newer grant-prefixed lines or >2000 comments can push a real grant out of the bounded scan. It fails closed (no grant), never forges one.
