=== 1. Detached HEAD (41327a1b21d4c817233bb9fce586ffef761ef55c) WITHOUT .github/workflows/contract-gate.yml ===

 RUN  v5.1.2 /private/tmp/jam359-pin-1hHNkz/repo

 ✓ test/publish-pr-artifacts.test.js (38 tests) 8793ms
   ✓ JAM-355 PR artifact publisher (28)
     ✓ publishes one artifact bound to the head commit with attachments, exit 0 345ms
     ✓ attaches supported .png media without treating bytes as report markup 317ms
     ✓ attaches supported .jpg media without treating bytes as report markup 329ms
     ✓ attaches supported .jpeg media without treating bytes as report markup 326ms
     ✓ attaches supported .gif media without treating bytes as report markup 359ms
     ✓ attaches supported .webp media without treating bytes as report markup 338ms
     ✓ attaches supported .svg media without treating bytes as report markup 326ms
     ✓ attaches supported .mp4 media without treating bytes as report markup 313ms
     ✓ attaches supported .mov media without treating bytes as report markup 309ms
     ✓ attaches supported .webm media without treating bytes as report markup 314ms
     ✓ attaches supported .PNG media without treating bytes as report markup 301ms
     ✓ omits machine JSON and all unsupported attachments while preserving unfenced summary and one proof 408ms
     ✓ publish failure is exit 1 and prints no proof content 318ms
     ✓ summary-*.md is inlined as real Markdown above the fenced sections (6)
       ✓ puts the unfenced summary at the top and keeps other files fenced 320ms
       ✓ a summary-looking file with raw HTML or images stays fenced 324ms
       ✓ other HTML outside fences, or an unclosed fence, keeps the file fenced 313ms
       ✓ no summary file leaves the report exactly as before 310ms
   ✓ REQ-PROOF-8 per-requirement artifacts (10)
     ✓ publishes a separate named artifact per requirement, generated from the record 375ms
     ✓ each artifact has the 7-part layout with the trusted replay link and a head permalink 364ms
     ✓ without a replay URL the artifact says PENDING instead of inventing a link 379ms
     ✓ hand-written Markdown never becomes a requirement artifact; media attach to their artifact 429ms
     ✓ deletes the stale legacy single artifact once per-requirement artifacts exist 372ms
     ✓ does not use the fenced sdlc-proofs layout for records 375ms
 ✓ test/ci.test.js (75 tests) 15915ms
   ✓ REQ-CI-05, REQ-TOOLS-02 AC-2: S0 gate (30)
     ✓ fails missing protected paths at the base commit 316ms
     ✓ fails empty protected paths at the base commit 300ms
     ✓ fails invalid protected paths at the base commit 319ms
     ✓ flags a PR that changes a protected path 301ms
     ✓ treats a rename away from a protected path as a protected change 371ms
   ✓ REQ-TOOLS-05 secrets-only privacy check in the gate (7)
     ✓ trusts a checkout owned by another user (git dubious ownership in the container) 487ms
   ✓ protected-path globs (12)
     ✓ a?c vs a/c -> false 390ms
     ✓ src/c+d.js vs src/c+d.js -> true 374ms
     ✓ src/c+d.js vs src/ccd.js -> false 332ms
   ✓ JAM-355 attestation in the gate (9)
     ✓ passes a container-made App PR attested at the current head 319ms
     ✓ host-made PR (author is the human, no attestation) fails the gate 400ms
     ✓ app-authored PR with only the literal marker (forgeable v1) fails 423ms
     ✓ tampered signature and garbage blocks fail without echoing input 421ms
 ✓ test/privacy.test.js (39 tests) 10219ms
   ✓ scan-text (3)
     ✓ flags a secret from stdin through the real executable and never prints it 483ms
   ✓ scan-staged (6)
     ✓ passes a clean staged change and ignores unstaged terms 450ms
     ✓ ignores removed lines (removing a term is fine) 302ms
     ✓ scans the commit message file for terms and secrets 820ms
     ✓ flags a staged secret by file and line, never echoing it 573ms
   ✓ scan-history (4)
     ✓ passes clean history 493ms
     ✓ finds a term committed then removed, reporting commit, file and denylist line 356ms
     ✓ finds terms in commit messages, author identities and on other branches 409ms
     ✓ finds a historic secret that was later removed, and accepts a PATH argument 341ms
   ✓ install-hook (4)
     ✓ installs executable pre-commit and commit-msg hooks that block and allow 1485ms
     ✓ hook fails closed when sdlc is not on PATH 327ms
   ✓ sdlc pr refuses before anything is pushed or sent (5)
     ✓ refuses a private term in the PR title; no push, no PR created 408ms
     ✓ refuses a private term in the PR body template 349ms
     ✓ refuses a secret or term in a commit that would be pushed 517ms
     ✓ proceeds to push and PR creation when everything is clean 429ms
 ✓ test/coderabbit.test.js (18 tests) 5916ms
   ✓ pr-ready.sh (CodeRabbit never blocks) (11)
     ✓ ready with a request outstanding and no review 336ms
   ✓ coderabbit-drip.sh (7)
     ✓ posts on the OLDEST PR without a review on head, one only, and always exits non-zero 504ms
     ✓ skips reviewed-on-head and draft PRs 373ms
     ✓ a review on an older head does not exclude the PR 387ms
     ✓ throttles when a request is newer than 55 minutes, posts at 56 955ms
     ✓ --dry-run prints would-post and posts nothing 513ms
     ✓ keeps going and exits non-zero when a repo errors 385ms
 ✓ test/round4-review-fixes.test.js (2 tests) 5135ms
   ✓ round-4 review fixes (2)
     ✓ MUST-1, MUST-2, NICE-3: dotted repo, sign() re-check, Linear link href/rel, XSS escaping, and apply on PR 98 HEAD 5087ms
 ✓ test/ts-gate-s2.test.js (3 tests) 3642ms
   ✓ ts-gate-s2 admin patches (JAM-366) (3)
     ✓ protected-paths patch applies cleanly before landing or matches live tree after 2105ms
     ✓ sdlc check workflow patch applies cleanly before landing or matches live tree after 1532ms
 ✓ test/check.test.js (18 tests) 2548ms
   ✓ sdlc check smoke test with real five tools (1)
     ✓ runs all five real tools and reports violations against an empty baseline 2530ms
 ✓ test/proof-layout-patch.test.js (7 tests) 2033ms
   ✓ patches/proof-layout/gate.patch against a patched tree (7)
     ✓ fails a permalink whose line range is past the file at head, or file absent 309ms
     ✓ fails a record for another head, and a foreign-repo or non-head link in the PR body 337ms
 ✓ test/simplified-contract-binding.test.js (5 tests) 1400ms
   ✓ simplified PR 98 contract-binding (no sdlc-grant-v3) (5)
     ✓ 4. grant-page-contract-check.patch exists and passes git apply --check on a clean checkout of origin/main 1369ms
 ✓ test/contract-gate-enrolment.test.js (9 tests) 1836ms
   ✓ contract gate & grant page opt-in enrolment (JAM-359) (9)
     ✓ grant page patch: MUST-1 distinct check names, no output.summary, MUST-2 fork fail-closed, freshness, parity, sign() re-check 1623ms
Switched to a new branch 'feature/demo-fix'
 ✓ test/round3-review-fixes.test.js (5 tests) 1648ms
   ✓ round-3 review fixes (5)
     ✓ MUST-1,2,3 & NICE-3: executes patched grant-page-src/grant.js against fake API for every attack and valid path 1616ms
fatal: ambiguous argument 'origin/main': unknown revision or path not in the working tree.
Use '--' to separate paths from revisions, like this:
'git <command> [<revision>...] -- [<file>...]'
Switched to a new branch 'sdlc/JAM-359/already-good'
fatal: ambiguous argument 'origin/main': unknown revision or path not in the working tree.
Use '--' to separate paths from revisions, like this:
'git <command> [<revision>...] -- [<file>...]'
Switched to a new branch 'sdlc/JAM-359/dup'
Switched to a new branch 'sdlc/JAM-359/mismatch'
Switched to a new branch 'sdlc/JAM-999/wrong-ticket'
Switched to a new branch 'sdlc/JAM-359/conflict-body'
fatal: ambiguous argument 'origin/main': unknown revision or path not in the working tree.
Use '--' to separate paths from revisions, like this:
'git <command> [<revision>...] -- [<file>...]'
 ✓ test/pr-open-ticket-conventions.test.js (12 tests) 1368ms
   ✓ sdlc pr open end-to-end ticket conventions (6)
     ✓ renames non-sdlc branch, amends missing Ticket trailer without touching staged files, and satisfies resolveTrustedTicket 426ms
 ✓ test/worker.test.js (30 tests) 1135ms
   ✓ records real exit zero and message receipt from a stub Orca executable for Keith 500ms
   ✓ serializes concurrent journal appends without interleaved records 301ms
 ✓ test/recipe.test.js (33 tests) 755ms
   ✓ REQ-CONT-01 SSH lifecycle and credentials (29)
     ✓ serializes concurrent host-key additions/removals without losing unrelated entries 598ms
 ✓ test/skills.test.js (9 tests) 1127ms
   ✓ REQ-SKILLS-03 bin/sync-main.sh (1)
     ✓ fast-forwards, runs link --repair, always exits 1, and records failures 1032ms
 ✓ test/grant-s3.test.js (88 tests) 583ms
 ✓ test/proofs-activation.test.js (14 tests | 2 skipped) 547ms
 ✓ test/cp2b-grant-valid.test.js (15 tests) 175ms
 ✓ test/merge-pr.test.js (15 tests) 563ms
   ✓ merge-pr (15)
     ✓ wired through bin/merge-pr.sh with a fake gh on PATH (CLEAN) 545ms
 ✓ test/grant-flow.test.js (59 tests) 301ms
 ✓ test/mergefix-grant-valid.test.js (10 tests) 224ms
 ✓ test/proof-scope-git.test.js (4 tests) 316ms
 ✓ test/token.test.js (60 tests) 194ms
 ✓ test/pr-ready-app.test.js (9 tests) 207ms
 ✓ test/pr.test.js (93 tests) 128ms
 ✓ test/grant-page.test.js (30 tests) 193ms
stdout | test/relay-github.test.js > every GitHub call > sends User-Agent sdlc-grant-relay on token mint, PR read, comment list and post
{"event":"grant_relayed","entries":["JamesMillerBlog/agent-tools#7"],"results":["JamesMillerBlog/agent-tools#7:posted"]}

stdout | test/relay-github.test.js > every GitHub call > mints the installation token first and reads the PR with it
{"event":"grant_relayed","entries":["JamesMillerBlog/agent-tools#7"],"results":["JamesMillerBlog/agent-tools#7:posted"]}

stdout | test/relay-github.test.js > every GitHub call > every call carries an abort signal (timeout)
{"event":"grant_relayed","entries":["JamesMillerBlog/agent-tools#7"],"results":["JamesMillerBlog/agent-tools#7:posted"]}

stdout | test/relay-github.test.js > status codes in reasons > PR read 403 -> github_unavailable:NaN
{"event":"entry_refused","entries":["JamesMillerBlog/agent-tools#7"],"results":[{"repo":"JamesMillerBlog/agent-tools","pr":7,"status":"refused","reason":"github_unavailable:403"}]}

stdout | test/relay-github.test.js > status codes in reasons > PR read 429 -> github_unavailable:NaN
{"event":"entry_refused","entries":["JamesMillerBlog/agent-tools#7"],"results":[{"repo":"JamesMillerBlog/agent-tools","pr":7,"status":"refused","reason":"github_unavailable:429"}]}

stdout | test/relay-github.test.js > status codes in reasons > PR read 500 -> github_unavailable:NaN
{"event":"entry_refused","entries":["JamesMillerBlog/agent-tools#7"],"results":[{"repo":"JamesMillerBlog/agent-tools","pr":7,"status":"refused","reason":"github_unavailable:500"}]}

stdout | test/relay-github.test.js > status codes in reasons > PR read 502 -> github_unavailable:NaN
{"event":"entry_refused","entries":["JamesMillerBlog/agent-tools#7"],"results":[{"repo":"JamesMillerBlog/agent-tools","pr":7,"status":"refused","reason":"github_unavailable:502"}]}

stdout | test/relay-github.test.js > status codes in reasons > PR read 503 -> github_unavailable:NaN
{"event":"entry_refused","entries":["JamesMillerBlog/agent-tools#7"],"results":[{"repo":"JamesMillerBlog/agent-tools","pr":7,"status":"refused","reason":"github_unavailable:503"}]}

stdout | test/relay-github.test.js > status codes in reasons > PR read 404 stays pr_not_found
{"event":"entry_refused","entries":["JamesMillerBlog/agent-tools#7"],"results":[{"repo":"JamesMillerBlog/agent-tools","pr":7,"status":"refused","reason":"pr_not_found"}]}

stdout | test/relay-github.test.js > status codes in reasons > token mint failure surfaces the status and never reads the PR
{"event":"entry_refused","entries":["JamesMillerBlog/agent-tools#7"],"results":[{"repo":"JamesMillerBlog/agent-tools","pr":7,"status":"refused","reason":"token_failed:401"}]}

stdout | test/relay-github.test.js > status codes in reasons > comment list and post failures carry their status
{"event":"grant_relayed","entries":["JamesMillerBlog/agent-tools#7"],"results":["JamesMillerBlog/agent-tools#7:failed"]}

 ✓ test/s3-grant-valid.test.js (22 tests) 140ms
stdout | test/relay-github.test.js > status codes in reasons > comment list and post failures carry their status
{"event":"grant_relayed","entries":["JamesMillerBlog/agent-tools#7"],"results":["JamesMillerBlog/agent-tools#7:failed"]}

stdout | test/relay-github.test.js > status codes in reasons > network error is distinguished from a status
{"event":"entry_refused","entries":["JamesMillerBlog/agent-tools#7"],"results":[{"repo":"JamesMillerBlog/agent-tools","pr":7,"status":"refused","reason":"github_unavailable:network"}]}

stdout | test/relay-github.test.js > timeout > a hanging PR read is aborted and reported as timeout
{"event":"entry_refused","entries":["JamesMillerBlog/agent-tools#7"],"results":[{"repo":"JamesMillerBlog/agent-tools","pr":7,"status":"refused","reason":"github_unavailable:timeout"}]}

stdout | test/relay-github.test.js > timeout > a hanging token mint is aborted and reported as timeout
{"event":"entry_refused","entries":["JamesMillerBlog/agent-tools#7"],"results":[{"repo":"JamesMillerBlog/agent-tools","pr":7,"status":"refused","reason":"token_failed:timeout"}]}

stdout | test/relay-github.test.js > no secrets in reasons or logs > responses never contain the token, the key or upstream bodies
{"event":"grant_relayed","entries":["JamesMillerBlog/agent-tools#7"],"results":["JamesMillerBlog/agent-tools#7:posted"]}

stdout | test/relay-github.test.js > no secrets in reasons or logs > responses never contain the token, the key or upstream bodies
{"event":"entry_refused","entries":["JamesMillerBlog/agent-tools#7"],"results":[{"repo":"JamesMillerBlog/agent-tools","pr":7,"status":"refused","reason":"github_unavailable:403"}]}

stdout | test/relay-github.test.js > no secrets in reasons or logs > responses never contain the token, the key or upstream bodies
{"event":"entry_refused","entries":["JamesMillerBlog/agent-tools#7"],"results":[{"repo":"JamesMillerBlog/agent-tools","pr":7,"status":"refused","reason":"token_failed:500"}]}

 ✓ test/relay-github.test.js (15 tests) 123ms
 ✓ test/cli.test.js (113 tests) 169ms
 ✓ test/setup-repo.test.js (45 tests) 179ms
 ✓ test/sdlc-config.test.js (47 tests) 116ms
 ✓ test/s3b-trigger.test.js (12 tests) 94ms
 ✓ test/grant-valid.test.js (29 tests) 89ms
 ✓ test/pr-threads.test.js (60 tests) 77ms
 ✓ test/proof-replay-pass2.test.js (6 tests) 74ms
 ✓ test/merge-queue.test.js (7 tests) 83ms
stdout | test/relay.test.js > grant-level rejections (no side effects) > bad signature
{"event":"grant_refused","reason":"bad_signature","entries":null}

stdout | test/relay.test.js > grant-level rejections (no side effects) > other credential id
{"event":"grant_refused","reason":"credential_id_mismatch","entries":null}

stdout | test/relay.test.js > grant-level rejections (no side effects) > expired
{"event":"grant_refused","reason":"expired","entries":null}

stdout | test/relay.test.js > grant-level rejections (no side effects) > exp more than 24 h ahead
{"event":"grant_refused","reason":"exp_too_far","entries":null}

stdout | test/relay.test.js > grant-level rejections (no side effects) > 11 entries
{"event":"grant_refused","reason":"too_many_entries","entries":null}

stdout | test/relay.test.js > grant-level rejections (no side effects) > duplicate entries
{"event":"grant_refused","reason":"duplicate_entries","entries":null}

stdout | test/relay.test.js > grant-level rejections (no side effects) > repo outside the allowlist
{"event":"grant_refused","reason":"malformed","entries":null}

stdout | test/relay.test.js > entry-level all-or-nothing > stale head on one of two entries: NO comment posted anywhere
{"event":"entry_refused","entries":["JamesMillerBlog/agent-tools#7","JamesMillerBlog/blog#3"],"results":[{"repo":"JamesMillerBlog/agent-tools","pr":7,"status":"refused","reason":"stale_head"},{"repo":"JamesMillerBlog/blog","pr":3,"status":"refused"}]}

stdout | test/relay.test.js > entry-level all-or-nothing > closed PR refuses the whole batch
{"event":"entry_refused","entries":["JamesMillerBlog/agent-tools#7"],"results":[{"repo":"JamesMillerBlog/agent-tools","pr":7,"status":"refused","reason":"closed_pr"}]}

stdout | test/relay.test.js > entry-level all-or-nothing > unknown PR refuses with pr_not_found
{"event":"entry_refused","entries":["JamesMillerBlog/agent-tools#7"],"results":[{"repo":"JamesMillerBlog/agent-tools","pr":7,"status":"refused","reason":"pr_not_found"}]}

stdout | test/relay.test.js > happy path and posting > posts one fixed-template comment per entry with per-entry results
{"event":"grant_relayed","entries":["JamesMillerBlog/agent-tools#7","JamesMillerBlog/blog#3"],"results":["JamesMillerBlog/agent-tools#7:posted","JamesMillerBlog/blog#3:posted"]}

stdout | test/relay.test.js > happy path and posting > ignores user-supplied template/body fields: never posts anything but the verified line
{"event":"grant_relayed","entries":["JamesMillerBlog/agent-tools#7"],"results":["JamesMillerBlog/agent-tools#7:posted"]}

stdout | test/relay.test.js > happy path and posting > replay is idempotent: identical comment already there means skip
{"event":"grant_relayed","entries":["JamesMillerBlog/agent-tools#7"],"results":["JamesMillerBlog/agent-tools#7:posted"]}

stdout | test/relay.test.js > happy path and posting > replay is idempotent: identical comment already there means skip
{"event":"grant_relayed","entries":["JamesMillerBlog/agent-tools#7"],"results":["JamesMillerBlog/agent-tools#7:skipped"]}

stdout | test/relay.test.js > happy path and posting > idempotent by the hidden line: an old-format or differently worded comment with the same line skips
{"event":"grant_relayed","entries":["JamesMillerBlog/agent-tools#7"],"results":["JamesMillerBlog/agent-tools#7:skipped"]}

stdout | test/relay.test.js > happy path and posting > idempotent by the hidden line: an old-format or differently worded comment with the same line skips
{"event":"grant_relayed","entries":["JamesMillerBlog/agent-tools#7"],"results":["JamesMillerBlog/agent-tools#7:skipped"]}

stdout | test/relay.test.js > happy path and posting > a comment POST failure is reported per entry without failing the other entries
{"event":"grant_relayed","entries":["JamesMillerBlog/agent-tools#7","JamesMillerBlog/blog#3"],"results":["JamesMillerBlog/agent-tools#7:failed","JamesMillerBlog/blog#3:failed"]}

stdout | test/relay.test.js > rate limiting > per-IP: allows RATE_PER_IP per minute then 429
{"event":"rate_limited","ip":"present","entries":null}

 ✓ test/relay.test.js (29 tests) 72ms
 ✓ test/proof-replay-runner.test.js (12 tests) 68ms
 ✓ test/s3-verify-run.test.js (5 tests) 58ms
(node:64124) ExperimentalWarning: SQLite is an experimental feature and might change at any time
(Use `node --trace-warnings ...` to show where the warning was created)
 ✓ test/computer.test.js (39 tests) 66ms
 ✓ test/s3d-blog-grant-valid-extract.test.js (6 tests) 54ms
 ✓ test/pr98-security-review.test.js (15 tests) 47ms
 ✓ test/skeleton.test.js (2 tests) 46ms
 ✓ test/proof-gate.test.js (62 tests) 49ms
 ✓ test/proof-replay-ticket-trailer.test.js (4 tests) 48ms
 ✓ test/grant-page-relay.test.js (12 tests) 41ms
 ✓ test/start-agent.test.js (31 tests) 22ms
 ✓ test/s3d-grant-valid-extract.test.js (6 tests) 35ms
 ✓ test/grant-job-workflow.test.js (38 tests | 2 skipped) 43ms
stdout | test/relay-golive.test.js > PKCS#1 and PKCS#8 App keys > end to end through handleRequest with a PKCS#1 secret > mints the app JWT, posts the comment, and never leaks the key
{"event":"grant_relayed","entries":["JamesMillerBlog/agent-tools#7"],"results":["JamesMillerBlog/agent-tools#7:posted"]}

 ✓ test/relay-golive.test.js (9 tests | 1 skipped) 36ms
 ✓ test/contract-flow.test.js (5 tests) 33ms
 ✓ test/contract-binding.test.js (5 tests) 32ms
 ✓ test/coderabbit-tag.test.js (12 tests) 30ms
 ✓ test/proof-run.test.js (25 tests) 40ms
 ✓ test/proof-replay-binding.test.js (6 tests) 34ms
 ✓ test/keith-computer-spec.test.js (70 tests) 26ms
 ✓ test/cloudflare-access-setup.test.js (25 tests) 27ms
 ✓ test/push-from-container.test.js (18 tests) 27ms
 ✓ test/pr-shepherd-spec.test.js (16 tests) 26ms
 ✓ test/keith-computer-lib.test.js (27 tests) 24ms
 ✓ test/proof-replay-patch.test.js (5 tests) 21ms
 ✓ test/contract-gate.test.js (9 tests) 21ms
 ✓ test/cloudflare-access-check.test.js (6 tests) 19ms
 ✓ test/keith-restart-fixes.test.js (38 tests) 20ms
 ✓ test/attest.test.js (16 tests) 19ms
 ✓ test/proof-security.test.js (30 tests) 20ms
 ✓ test/proof-replay-security-fixes.test.js (11 tests) 22ms
 ✓ test/recheck-concurrency.test.js (49 tests) 19ms
 ✓ test/proof-contract.test.js (17 tests) 16ms
 ✓ test/pr-body.test.js (66 tests) 16ms
 ✓ test/authtest-computer.test.js (24 tests) 16ms
 ✓ test/proof-contract-writer.test.js (3 tests) 16ms
 ✓ test/keith-observer-context.test.js (11 tests) 23ms
 ✓ test/contract-relay-page.test.js (2 tests) 23ms
 ✓ test/keith-profile-scan.test.js (7 tests) 12ms
 ✓ test/keith-relay-optional.test.js (29 tests) 14ms
 ✓ test/proof-layout.test.js (45 tests) 13ms
 ✓ test/computer-bridge-supervise.test.js (10 tests) 12ms
 ✓ test/proof-replay-pass3.test.js (5 tests) 12ms
 ✓ test/proof-replay-isolation.test.js (16 tests) 11ms
 ✓ test/keith-auth-guard.test.js (12 tests) 11ms
 ✓ test/cp6-detect.test.js (32 tests) 10ms
 ✓ test/proof-scope.test.js (52 tests) 10ms
 ✓ test/grant-page-presentation.test.js (8 tests) 9ms
 ✓ test/computer-repos.test.js (10 tests) 8ms
 ✓ test/proof-baseline.test.js (12 tests) 7ms
 ✓ test/proof-summary-report.test.js (9 tests) 7ms
 ✓ test/keith-auth-tmpfs.test.js (9 tests) 6ms
 ✓ test/proof-replay-verify.test.js (15 tests) 6ms
 ✓ test/refresh-watch.test.js (5 tests) 7ms
 ✓ test/grant-comment.test.js (11 tests) 5ms
 ✓ test/lockfile-policy.test.js (8 tests) 5ms
 ✓ test/skill.test.js (6 tests) 4ms
 ✓ test/proof-replay-event.test.js (8 tests) 4ms
 ✓ test/retire-containment.test.js (1 test) 3ms
 ✓ test/image-bump-7e17860.test.js (3 tests | 2 skipped) 3ms

 Test Files  96 passed (96)
      Tests  2055 passed | 73 expected fail | 7 skipped (2135)
   Start at  09:15:45
   Duration  40.60s (tests 95%, import 3%, transform 1%)

    Isolate  96 workers spawned · ~81ms startup each (spawn + environment, per file)
             at least ~3.79s faster with isolate: false — reuses workers across files instead of one per file

EXIT_CODE_WITHOUT_TEMPLATE=0
=== 2. Detached HEAD (41327a1b21d4c817233bb9fce586ffef761ef55c) WITH scratch .github/workflows/contract-gate.yml ===

 RUN  v5.1.2 /private/tmp/jam359-pin-1hHNkz/repo

 ✓ test/privacy.test.js (39 tests) 8456ms
   ✓ scan-staged (6)
     ✓ scans the commit message file for terms and secrets 432ms
   ✓ scan-history (4)
     ✓ finds a term committed then removed, reporting commit, file and denylist line 344ms
     ✓ finds terms in commit messages, author identities and on other branches 384ms
   ✓ install-hook (4)
     ✓ installs executable pre-commit and commit-msg hooks that block and allow 1368ms
     ✓ hook fails closed when sdlc is not on PATH 377ms
   ✓ sdlc pr refuses before anything is pushed or sent (5)
     ✓ refuses a private term in the PR title; no push, no PR created 335ms
     ✓ refuses a private term in the PR body template 338ms
     ✓ refuses a secret or term in a commit that would be pushed 519ms
     ✓ proceeds to push and PR creation when everything is clean 331ms
 ✓ test/ci.test.js (75 tests) 16099ms
   ✓ REQ-CI-05, REQ-TOOLS-02 AC-2: S0 gate (30)
     ✓ fails missing protected paths at the base commit 351ms
     ✓ fails empty protected paths at the base commit 346ms
     ✓ fails invalid protected paths at the base commit 346ms
     ✓ flags a PR that changes a protected path 354ms
     ✓ trusts the base list: a PR cannot unprotect itself by editing the list or deleting entries 395ms
     ✓ treats a rename away from a protected path as a protected change 502ms
   ✓ REQ-TOOLS-05 secrets-only privacy check in the gate (7)
     ✓ trusts a checkout owned by another user (git dubious ownership in the container) 681ms
   ✓ JAM-355 attestation in the gate (9)
     ✓ host-made PR (author is the human, no attestation) fails the gate 352ms
     ✓ app-authored PR with only the literal marker (forgeable v1) fails 346ms
     ✓ tampered signature and garbage blocks fail without echoing input 351ms
 ✓ test/publish-pr-artifacts.test.js (38 tests) 9462ms
   ✓ JAM-355 PR artifact publisher (28)
     ✓ publishes one artifact bound to the head commit with attachments, exit 0 362ms
     ✓ attaches supported .png media without treating bytes as report markup 326ms
     ✓ attaches supported .jpg media without treating bytes as report markup 318ms
     ✓ attaches supported .jpeg media without treating bytes as report markup 325ms
     ✓ attaches supported .gif media without treating bytes as report markup 324ms
     ✓ attaches supported .webp media without treating bytes as report markup 319ms
     ✓ attaches supported .svg media without treating bytes as report markup 330ms
     ✓ attaches supported .mp4 media without treating bytes as report markup 322ms
     ✓ attaches supported .mov media without treating bytes as report markup 509ms
     ✓ attaches supported .webm media without treating bytes as report markup 314ms
     ✓ attaches supported .PNG media without treating bytes as report markup 350ms
     ✓ omits machine JSON and all unsupported attachments while preserving unfenced summary and one proof 514ms
     ✓ publish failure is exit 1 and prints no proof content 380ms
     ✓ summary-*.md is inlined as real Markdown above the fenced sections (6)
       ✓ puts the unfenced summary at the top and keeps other files fenced 372ms
       ✓ a summary-looking file with raw HTML or images stays fenced 360ms
       ✓ keeps details/summary tags and fenced raw output (even with < inside) as real markdown 323ms
       ✓ other HTML outside fences, or an unclosed fence, keeps the file fenced 340ms
       ✓ no summary file leaves the report exactly as before 329ms
   ✓ REQ-PROOF-8 per-requirement artifacts (10)
     ✓ publishes a separate named artifact per requirement, generated from the record 398ms
     ✓ each artifact has the 7-part layout with the trusted replay link and a head permalink 377ms
     ✓ without a replay URL the artifact says PENDING instead of inventing a link 379ms
     ✓ hand-written Markdown never becomes a requirement artifact; media attach to their artifact 395ms
     ✓ deletes the stale legacy single artifact once per-requirement artifacts exist 501ms
     ✓ does not use the fenced sdlc-proofs layout for records 386ms
 ✓ test/round4-review-fixes.test.js (2 tests) 3028ms
   ✓ round-4 review fixes (2)
     ✓ MUST-1, MUST-2, NICE-3: dotted repo, sign() re-check, Linear link href/rel, XSS escaping, and apply on PR 98 HEAD 3005ms
 ✓ test/coderabbit.test.js (18 tests) 5650ms
   ✓ pr-ready.sh (CodeRabbit never blocks) (11)
     ✓ ready when green and CodeRabbit reviewed current head 422ms
     ✓ ready when rate-limited, however recent the request 385ms
     ✓ review on an older head is just a note 386ms
     ✓ blocks on unresolved threads (where CodeRabbit findings land) 387ms
   ✓ coderabbit-drip.sh (7)
     ✓ posts on the OLDEST PR without a review on head, one only, and always exits non-zero 471ms
     ✓ skips reviewed-on-head and draft PRs 341ms
     ✓ a review on an older head does not exclude the PR 403ms
     ✓ throttles when a request is newer than 55 minutes, posts at 56 684ms
     ✓ --dry-run prints would-post and posts nothing 375ms
 ✓ test/check.test.js (18 tests) 2338ms
   ✓ sdlc check smoke test with real five tools (1)
     ✓ runs all five real tools and reports violations against an empty baseline 2319ms
 ✓ test/ts-gate-s2.test.js (3 tests) 3083ms
   ✓ ts-gate-s2 admin patches (JAM-366) (3)
     ✓ protected-paths patch applies cleanly before landing or matches live tree after 1604ms
     ✓ sdlc check workflow patch applies cleanly before landing or matches live tree after 1474ms
 ✓ test/contract-gate-enrolment.test.js (9 tests) 1664ms
   ✓ contract gate & grant page opt-in enrolment (JAM-359) (9)
     ✓ grant page patch: MUST-1 distinct check names, no output.summary, MUST-2 fork fail-closed, freshness, parity, sign() re-check 1454ms
 ✓ test/proof-layout-patch.test.js (7 tests) 2114ms
   ✓ patches/proof-layout/gate.patch against a patched tree (7)
     ✓ fails a permalink whose line range is past the file at head, or file absent 302ms
     ✓ fails a record for another head, and a foreign-repo or non-head link in the PR body 409ms
     ✓ fails a CI link that is not the trusted replay run; accepts the trusted one 347ms
 ✓ test/round3-review-fixes.test.js (5 tests) 1869ms
   ✓ round-3 review fixes (5)
     ✓ MUST-1,2,3 & NICE-3: executes patched grant-page-src/grant.js against fake API for every attack and valid path 1837ms
Switched to a new branch 'feature/demo-fix'
 ✓ test/simplified-contract-binding.test.js (5 tests) 1823ms
   ✓ simplified PR 98 contract-binding (no sdlc-grant-v3) (5)
     ✓ 4. grant-page-contract-check.patch exists and passes git apply --check on a clean checkout of origin/main 1738ms
fatal: ambiguous argument 'origin/main': unknown revision or path not in the working tree.
Use '--' to separate paths from revisions, like this:
'git <command> [<revision>...] -- [<file>...]'
Switched to a new branch 'sdlc/JAM-359/already-good'
fatal: ambiguous argument 'origin/main': unknown revision or path not in the working tree.
Use '--' to separate paths from revisions, like this:
'git <command> [<revision>...] -- [<file>...]'
Switched to a new branch 'sdlc/JAM-359/dup'
Switched to a new branch 'sdlc/JAM-359/mismatch'
Switched to a new branch 'sdlc/JAM-999/wrong-ticket'
Switched to a new branch 'sdlc/JAM-359/conflict-body'
fatal: ambiguous argument 'origin/main': unknown revision or path not in the working tree.
Use '--' to separate paths from revisions, like this:
'git <command> [<revision>...] -- [<file>...]'
 ✓ test/pr-open-ticket-conventions.test.js (12 tests) 1223ms
   ✓ sdlc pr open end-to-end ticket conventions (6)
     ✓ renames non-sdlc branch, amends missing Ticket trailer without touching staged files, and satisfies resolveTrustedTicket 397ms
 ✓ test/worker.test.js (30 tests) 1061ms
   ✓ records real exit zero and message receipt from a stub Orca executable for Keith 444ms
 ✓ test/recipe.test.js (33 tests) 699ms
   ✓ REQ-CONT-01 SSH lifecycle and credentials (29)
     ✓ serializes concurrent host-key additions/removals without losing unrelated entries 598ms
 ✓ test/skills.test.js (9 tests) 1020ms
   ✓ REQ-SKILLS-03 bin/sync-main.sh (1)
     ✓ fast-forwards, runs link --repair, always exits 1, and records failures 939ms
 ✓ test/merge-pr.test.js (15 tests) 352ms
   ✓ merge-pr (15)
     ✓ wired through bin/merge-pr.sh with a fake gh on PATH (CLEAN) 336ms
 ✓ test/grant-s3.test.js (88 tests) 493ms
 ✓ test/proof-scope-git.test.js (4 tests) 239ms
 ✓ test/proofs-activation.test.js (14 tests | 2 skipped) 483ms
 ✓ test/mergefix-grant-valid.test.js (10 tests) 176ms
 ✓ test/grant-flow.test.js (59 tests) 282ms
 ✓ test/pr-ready-app.test.js (9 tests) 191ms
 ✓ test/token.test.js (60 tests) 176ms
 ✓ test/setup-repo.test.js (45 tests) 103ms
 ✓ test/grant-page.test.js (30 tests) 176ms
 ✓ test/cli.test.js (113 tests) 99ms
 ✓ test/cp2b-grant-valid.test.js (15 tests) 169ms
 ✓ test/s3-grant-valid.test.js (22 tests) 126ms
 ✓ test/pr.test.js (93 tests) 140ms
stdout | test/relay-github.test.js > every GitHub call > sends User-Agent sdlc-grant-relay on token mint, PR read, comment list and post
{"event":"grant_relayed","entries":["JamesMillerBlog/agent-tools#7"],"results":["JamesMillerBlog/agent-tools#7:posted"]}

stdout | test/relay-github.test.js > every GitHub call > mints the installation token first and reads the PR with it
{"event":"grant_relayed","entries":["JamesMillerBlog/agent-tools#7"],"results":["JamesMillerBlog/agent-tools#7:posted"]}

stdout | test/relay-github.test.js > every GitHub call > every call carries an abort signal (timeout)
{"event":"grant_relayed","entries":["JamesMillerBlog/agent-tools#7"],"results":["JamesMillerBlog/agent-tools#7:posted"]}

stdout | test/relay-github.test.js > status codes in reasons > PR read 403 -> github_unavailable:NaN
{"event":"entry_refused","entries":["JamesMillerBlog/agent-tools#7"],"results":[{"repo":"JamesMillerBlog/agent-tools","pr":7,"status":"refused","reason":"github_unavailable:403"}]}

stdout | test/relay-github.test.js > status codes in reasons > PR read 429 -> github_unavailable:NaN
{"event":"entry_refused","entries":["JamesMillerBlog/agent-tools#7"],"results":[{"repo":"JamesMillerBlog/agent-tools","pr":7,"status":"refused","reason":"github_unavailable:429"}]}

stdout | test/relay-github.test.js > status codes in reasons > PR read 500 -> github_unavailable:NaN
{"event":"entry_refused","entries":["JamesMillerBlog/agent-tools#7"],"results":[{"repo":"JamesMillerBlog/agent-tools","pr":7,"status":"refused","reason":"github_unavailable:500"}]}

stdout | test/relay-github.test.js > status codes in reasons > PR read 502 -> github_unavailable:NaN
{"event":"entry_refused","entries":["JamesMillerBlog/agent-tools#7"],"results":[{"repo":"JamesMillerBlog/agent-tools","pr":7,"status":"refused","reason":"github_unavailable:502"}]}

stdout | test/relay-github.test.js > status codes in reasons > PR read 503 -> github_unavailable:NaN
{"event":"entry_refused","entries":["JamesMillerBlog/agent-tools#7"],"results":[{"repo":"JamesMillerBlog/agent-tools","pr":7,"status":"refused","reason":"github_unavailable:503"}]}

stdout | test/relay-github.test.js > status codes in reasons > PR read 404 stays pr_not_found
{"event":"entry_refused","entries":["JamesMillerBlog/agent-tools#7"],"results":[{"repo":"JamesMillerBlog/agent-tools","pr":7,"status":"refused","reason":"pr_not_found"}]}

stdout | test/relay-github.test.js > status codes in reasons > token mint failure surfaces the status and never reads the PR
{"event":"entry_refused","entries":["JamesMillerBlog/agent-tools#7"],"results":[{"repo":"JamesMillerBlog/agent-tools","pr":7,"status":"refused","reason":"token_failed:401"}]}

stdout | test/relay-github.test.js > status codes in reasons > comment list and post failures carry their status
{"event":"grant_relayed","entries":["JamesMillerBlog/agent-tools#7"],"results":["JamesMillerBlog/agent-tools#7:failed"]}

stdout | test/relay-github.test.js > status codes in reasons > comment list and post failures carry their status
{"event":"grant_relayed","entries":["JamesMillerBlog/agent-tools#7"],"results":["JamesMillerBlog/agent-tools#7:failed"]}

stdout | test/relay-github.test.js > status codes in reasons > network error is distinguished from a status
{"event":"entry_refused","entries":["JamesMillerBlog/agent-tools#7"],"results":[{"repo":"JamesMillerBlog/agent-tools","pr":7,"status":"refused","reason":"github_unavailable:network"}]}

stdout | test/relay-github.test.js > timeout > a hanging PR read is aborted and reported as timeout
{"event":"entry_refused","entries":["JamesMillerBlog/agent-tools#7"],"results":[{"repo":"JamesMillerBlog/agent-tools","pr":7,"status":"refused","reason":"github_unavailable:timeout"}]}

stdout | test/relay-github.test.js > timeout > a hanging token mint is aborted and reported as timeout
{"event":"entry_refused","entries":["JamesMillerBlog/agent-tools#7"],"results":[{"repo":"JamesMillerBlog/agent-tools","pr":7,"status":"refused","reason":"token_failed:timeout"}]}

stdout | test/relay-github.test.js > no secrets in reasons or logs > responses never contain the token, the key or upstream bodies
{"event":"grant_relayed","entries":["JamesMillerBlog/agent-tools#7"],"results":["JamesMillerBlog/agent-tools#7:posted"]}

stdout | test/relay-github.test.js > no secrets in reasons or logs > responses never contain the token, the key or upstream bodies
{"event":"entry_refused","entries":["JamesMillerBlog/agent-tools#7"],"results":[{"repo":"JamesMillerBlog/agent-tools","pr":7,"status":"refused","reason":"github_unavailable:403"}]}

stdout | test/relay-github.test.js > no secrets in reasons or logs > responses never contain the token, the key or upstream bodies
{"event":"entry_refused","entries":["JamesMillerBlog/agent-tools#7"],"results":[{"repo":"JamesMillerBlog/agent-tools","pr":7,"status":"refused","reason":"token_failed:500"}]}

 ✓ test/relay-github.test.js (15 tests) 118ms
 ✓ test/sdlc-config.test.js (47 tests) 100ms
 ✓ test/grant-valid.test.js (29 tests) 73ms
 ✓ test/s3b-trigger.test.js (12 tests) 85ms
 ✓ test/pr-threads.test.js (60 tests) 68ms
 ✓ test/merge-queue.test.js (7 tests) 76ms
stdout | test/relay.test.js > grant-level rejections (no side effects) > bad signature
{"event":"grant_refused","reason":"bad_signature","entries":null}

stdout | test/relay.test.js > grant-level rejections (no side effects) > other credential id
{"event":"grant_refused","reason":"credential_id_mismatch","entries":null}

stdout | test/relay.test.js > grant-level rejections (no side effects) > expired
{"event":"grant_refused","reason":"expired","entries":null}

stdout | test/relay.test.js > grant-level rejections (no side effects) > exp more than 24 h ahead
{"event":"grant_refused","reason":"exp_too_far","entries":null}

stdout | test/relay.test.js > grant-level rejections (no side effects) > 11 entries
{"event":"grant_refused","reason":"too_many_entries","entries":null}

stdout | test/relay.test.js > grant-level rejections (no side effects) > duplicate entries
{"event":"grant_refused","reason":"duplicate_entries","entries":null}

stdout | test/relay.test.js > grant-level rejections (no side effects) > repo outside the allowlist
{"event":"grant_refused","reason":"malformed","entries":null}

stdout | test/relay.test.js > entry-level all-or-nothing > stale head on one of two entries: NO comment posted anywhere
{"event":"entry_refused","entries":["JamesMillerBlog/agent-tools#7","JamesMillerBlog/blog#3"],"results":[{"repo":"JamesMillerBlog/agent-tools","pr":7,"status":"refused","reason":"stale_head"},{"repo":"JamesMillerBlog/blog","pr":3,"status":"refused"}]}

stdout | test/relay.test.js > entry-level all-or-nothing > closed PR refuses the whole batch
{"event":"entry_refused","entries":["JamesMillerBlog/agent-tools#7"],"results":[{"repo":"JamesMillerBlog/agent-tools","pr":7,"status":"refused","reason":"closed_pr"}]}

stdout | test/relay.test.js > entry-level all-or-nothing > unknown PR refuses with pr_not_found
{"event":"entry_refused","entries":["JamesMillerBlog/agent-tools#7"],"results":[{"repo":"JamesMillerBlog/agent-tools","pr":7,"status":"refused","reason":"pr_not_found"}]}

stdout | test/relay.test.js > happy path and posting > posts one fixed-template comment per entry with per-entry results
{"event":"grant_relayed","entries":["JamesMillerBlog/agent-tools#7","JamesMillerBlog/blog#3"],"results":["JamesMillerBlog/agent-tools#7:posted","JamesMillerBlog/blog#3:posted"]}

stdout | test/relay.test.js > happy path and posting > ignores user-supplied template/body fields: never posts anything but the verified line
{"event":"grant_relayed","entries":["JamesMillerBlog/agent-tools#7"],"results":["JamesMillerBlog/agent-tools#7:posted"]}

stdout | test/relay.test.js > happy path and posting > replay is idempotent: identical comment already there means skip
{"event":"grant_relayed","entries":["JamesMillerBlog/agent-tools#7"],"results":["JamesMillerBlog/agent-tools#7:posted"]}

stdout | test/relay.test.js > happy path and posting > replay is idempotent: identical comment already there means skip
{"event":"grant_relayed","entries":["JamesMillerBlog/agent-tools#7"],"results":["JamesMillerBlog/agent-tools#7:skipped"]}

 ✓ test/proof-replay-pass2.test.js (6 tests) 73ms
stdout | test/relay.test.js > happy path and posting > idempotent by the hidden line: an old-format or differently worded comment with the same line skips
{"event":"grant_relayed","entries":["JamesMillerBlog/agent-tools#7"],"results":["JamesMillerBlog/agent-tools#7:skipped"]}

stdout | test/relay.test.js > happy path and posting > idempotent by the hidden line: an old-format or differently worded comment with the same line skips
{"event":"grant_relayed","entries":["JamesMillerBlog/agent-tools#7"],"results":["JamesMillerBlog/agent-tools#7:skipped"]}

stdout | test/relay.test.js > happy path and posting > a comment POST failure is reported per entry without failing the other entries
{"event":"grant_relayed","entries":["JamesMillerBlog/agent-tools#7","JamesMillerBlog/blog#3"],"results":["JamesMillerBlog/agent-tools#7:failed","JamesMillerBlog/blog#3:failed"]}

stdout | test/relay.test.js > rate limiting > per-IP: allows RATE_PER_IP per minute then 429
{"event":"rate_limited","ip":"present","entries":null}

 ✓ test/relay.test.js (29 tests) 59ms
 ✓ test/proof-replay-runner.test.js (12 tests) 60ms
(node:90111) ExperimentalWarning: SQLite is an experimental feature and might change at any time
(Use `node --trace-warnings ...` to show where the warning was created)
 ✓ test/computer.test.js (39 tests) 52ms
 ✓ test/s3-verify-run.test.js (5 tests) 49ms
 ✓ test/s3d-blog-grant-valid-extract.test.js (6 tests) 44ms
 ✓ test/proof-gate.test.js (62 tests) 44ms
 ✓ test/proof-replay-ticket-trailer.test.js (4 tests) 41ms
 ✓ test/pr98-security-review.test.js (15 tests) 42ms
 ✓ test/skeleton.test.js (2 tests) 43ms
 ✓ test/grant-page-relay.test.js (12 tests) 39ms
 ✓ test/grant-job-workflow.test.js (38 tests | 1 skipped) 38ms
 ✓ test/proof-run.test.js (25 tests) 27ms
stdout | test/relay-golive.test.js > PKCS#1 and PKCS#8 App keys > end to end through handleRequest with a PKCS#1 secret > mints the app JWT, posts the comment, and never leaks the key
{"event":"grant_relayed","entries":["JamesMillerBlog/agent-tools#7"],"results":["JamesMillerBlog/agent-tools#7:posted"]}

 ✓ test/relay-golive.test.js (9 tests | 1 skipped) 30ms
 ✓ test/s3d-grant-valid-extract.test.js (6 tests) 35ms
 ✓ test/proof-replay-binding.test.js (6 tests) 31ms
 ✓ test/contract-flow.test.js (5 tests) 34ms
 ✓ test/contract-binding.test.js (5 tests) 30ms
 ✓ test/coderabbit-tag.test.js (12 tests) 29ms
 ✓ test/cloudflare-access-setup.test.js (25 tests) 24ms
 ✓ test/push-from-container.test.js (18 tests) 25ms
 ✓ test/keith-computer-spec.test.js (70 tests) 24ms
 ✓ test/pr-shepherd-spec.test.js (16 tests) 25ms
 ✓ test/keith-computer-lib.test.js (27 tests) 22ms
 ✓ test/keith-observer-context.test.js (11 tests) 13ms
 ✓ test/contract-relay-page.test.js (2 tests) 12ms
 ✓ test/start-agent.test.js (31 tests) 23ms
 ✓ test/proof-replay-security-fixes.test.js (11 tests) 19ms
 ✓ test/contract-gate.test.js (9 tests) 19ms
 ✓ test/proof-replay-patch.test.js (5 tests) 21ms
 ✓ test/proof-security.test.js (30 tests) 20ms
 ✓ test/keith-restart-fixes.test.js (38 tests) 16ms
 ✓ test/attest.test.js (16 tests) 35ms
 ✓ test/cloudflare-access-check.test.js (6 tests) 17ms
 ✓ test/proof-contract.test.js (17 tests) 17ms
 ✓ test/recheck-concurrency.test.js (49 tests) 21ms
 ✓ test/pr-body.test.js (66 tests) 14ms
 ✓ test/authtest-computer.test.js (24 tests) 15ms
 ✓ test/proof-contract-writer.test.js (3 tests) 15ms
 ✓ test/keith-relay-optional.test.js (29 tests) 11ms
 ✓ test/proof-layout.test.js (45 tests) 11ms
 ✓ test/computer-bridge-supervise.test.js (10 tests) 11ms
 ✓ test/keith-profile-scan.test.js (7 tests) 12ms
 ✓ test/proof-replay-pass3.test.js (5 tests) 10ms
 ✓ test/proof-replay-isolation.test.js (16 tests) 11ms
 ✓ test/keith-auth-guard.test.js (12 tests) 10ms
 ✓ test/cp6-detect.test.js (32 tests) 9ms
 ✓ test/proof-scope.test.js (52 tests) 9ms
 ✓ test/grant-page-presentation.test.js (8 tests) 9ms
 ✓ test/computer-repos.test.js (10 tests) 7ms
 ✓ test/proof-summary-report.test.js (9 tests) 7ms
 ✓ test/proof-baseline.test.js (12 tests) 7ms
 ✓ test/refresh-watch.test.js (5 tests) 8ms
 ✓ test/proof-replay-verify.test.js (15 tests) 7ms
 ✓ test/keith-auth-tmpfs.test.js (9 tests) 8ms
 ✓ test/grant-comment.test.js (11 tests) 5ms
 ✓ test/lockfile-policy.test.js (8 tests) 4ms
 ✓ test/proof-replay-event.test.js (8 tests) 4ms
 ✓ test/skill.test.js (6 tests) 4ms
 ✓ test/retire-containment.test.js (1 test) 3ms
 ✓ test/image-bump-7e17860.test.js (3 tests | 2 skipped) 2ms

 Test Files  96 passed (96)
      Tests  2056 passed | 73 expected fail | 6 skipped (2135)
   Start at  09:16:26
   Duration  37.42s (tests 96%, import 3%)

    Isolate  96 workers spawned · ~74ms startup each (spawn + environment, per file)
             at least ~3.49s faster with isolate: false — reuses workers across files instead of one per file

EXIT_CODE_WITH_TEMPLATE=0
=== 3. Scratch mutated .github/workflows/contract-gate.yml (expected exit 1) ===

 RUN  v5.1.2 /private/tmp/jam359-pin-1hHNkz/repo

 ❯ test/grant-job-workflow.test.js (38 tests | 3 failed | 1 skipped) 36ms
   ❯ native grant job YAML (agent-tools) (1)
     × parses desired YAML, one producer per required name, immutable verifier, minimal permissions, exact triggers 6ms
   ✓ native grant job YAML (blog) (1)
     ✓ parses desired YAML, one producer per required name, immutable verifier, minimal permissions, exact triggers 3ms
   × landed agent-tools workflows satisfy the same contract 5ms
   ↓ landed blog workflows satisfy the same contract
   ❯ contract-gate pull_request_target exact-content pin and advisory checks (10)
     ✓ pins patches/proofs-activation-v3/contract-gate.yml.txt SHA-256 and checks advisory invariants 2ms
     × landed .github/workflows/contract-gate.yml is byte-identical to pinned template 1ms
     ✓ rejects template byte changes: one char, trailing newline, CRLF, and missing raw bytes 1ms
     ✓ rejects landed contract-gate.yml whose bytes differ from the pinned template 1ms
     ✓ rejects missing/extra top-level permission, write-all, and job-level permissions (advisory) 3ms
     ✓ rejects actions/checkout without ref github.sha or with persist-credentials not false (advisory) 2ms
     ✓ rejects pull_request.head references in run, env, with, if, and fromJSON (advisory) 2ms
     ✓ rejects jobs where the base-ref check step is not first (advisory) 1ms
     ✓ rejects unexpected triggers mixed with pull_request_target or altered types (advisory) 1ms
     ✓ forbids pull_request_target on every workflow except exact agent-tools contract-gate.yml 2ms
   ✓ native job glue uses existing verifier, live data, and no write API (9)
     ✓ accepts hidden live passkey comment and uses only GET 1ms
     ✓ fails closed for missing grant 0ms
     ✓ fails closed for wrong head grant 0ms
     ✓ fails closed for expired grant 0ms
     ✓ rejects stale original event head on rerun 0ms
     ✓ rejects shared-head PR and head moving during validation 1ms
     ✓ reopened event on unchanged head accepts the existing signed grant 0ms
     ✓ live-PR gate step accepts reopened event when live and event heads match 1ms
     ✓ rejects missing trusted credential and API errors 0ms
   ✓ trusted job rerun glue (15)
     ✓ schedule reruns exact native job only, never checks or gate 0ms
     ✓ workflow_dispatch reruns exact native job only, never checks or gate 0ms
     ✓ workflow_run reruns exact native job only, never checks or gate 0ms
     ✓ issue_comment reruns exact native job only, never checks or gate 0ms
     ✓ schedule never requeues a successful grant, even after another grant comment 0ms
     ✓ workflow_dispatch never requeues a successful grant, even after another grant comment 0ms
     ✓ workflow_run never requeues a successful grant, even after another grant comment 0ms
     ✓ issue_comment never requeues a successful grant, even after another grant comment 0ms
     ✓ schedule retries a failure grant job 0ms
     ✓ schedule retries a cancelled grant job 0ms
     ✓ a grant comment reruns that PR once without enumerating other open PRs 0ms
     ✓ ignores rerun completion and non-PR comments (no feedback loop) 0ms
     ✓ does not cancel running run or rerun outdated head 0ms
     ✓ skips legacy PR run with no native job, without publishing anything 0ms
     ✓ fails closed for duplicate native jobs 0ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 3 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  test/grant-job-workflow.test.js > native grant job YAML (agent-tools) > parses desired YAML, one producer per required name, immutable verifier, minimal permissions, exact triggers
AssertionError: agent-tools:.github/workflows/contract-gate.yml SHA-256 must match pinned reviewed template: expected 'a8459d2701cd17a6453dd5c75c676a011c5d9…' to be 'a9c6b707acdbe5fd007e5a9febf2ce1f22a48…' // Object.is equality

Expected: "a9c6b707acdbe5fd007e5a9febf2ce1f22a483632ad589a0a22852a7e420ada6"
Received: "a8459d2701cd17a6453dd5c75c676a011c5d9b8e21b768294fef0edddefe06ec"

 ❯ assertContractGatePin test/grant-job-workflow.test.js:81:74
     79|   expect(Buffer.isBuffer(rawBytes), `${label} raw bytes are required f…
     80|   const actual = sha256Hex(rawBytes);
     81|   expect(actual, `${label} SHA-256 must match pinned reviewed template…
       |                                                                          ^
     82| }
     83|
 ❯ assertPullRequestTargetPolicy test/grant-job-workflow.test.js:159:7
 ❯ assertContracts test/grant-job-workflow.test.js:192:3
 ❯ test/grant-job-workflow.test.js:217:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/3]⎯

 FAIL  test/grant-job-workflow.test.js > landed agent-tools workflows satisfy the same contract
AssertionError: agent-tools:.github/workflows/contract-gate.yml SHA-256 must match pinned reviewed template: expected 'a8459d2701cd17a6453dd5c75c676a011c5d9…' to be 'a9c6b707acdbe5fd007e5a9febf2ce1f22a48…' // Object.is equality

Expected: "a9c6b707acdbe5fd007e5a9febf2ce1f22a483632ad589a0a22852a7e420ada6"
Received: "a8459d2701cd17a6453dd5c75c676a011c5d9b8e21b768294fef0edddefe06ec"

 ❯ assertContractGatePin test/grant-job-workflow.test.js:81:74
     79|   expect(Buffer.isBuffer(rawBytes), `${label} raw bytes are required f…
     80|   const actual = sha256Hex(rawBytes);
     81|   expect(actual, `${label} SHA-256 must match pinned reviewed template…
       |                                                                          ^
     82| }
     83|
 ❯ assertPullRequestTargetPolicy test/grant-job-workflow.test.js:159:7
 ❯ assertContracts test/grant-job-workflow.test.js:192:3
 ❯ test/grant-job-workflow.test.js:229:3

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/3]⎯

 FAIL  test/grant-job-workflow.test.js > contract-gate pull_request_target exact-content pin and advisory checks > landed .github/workflows/contract-gate.yml is byte-identical to pinned template
AssertionError: .github/workflows/contract-gate.yml SHA-256 must match pinned reviewed template: expected 'a8459d2701cd17a6453dd5c75c676a011c5d9…' to be 'a9c6b707acdbe5fd007e5a9febf2ce1f22a48…' // Object.is equality

Expected: "a9c6b707acdbe5fd007e5a9febf2ce1f22a483632ad589a0a22852a7e420ada6"
Received: "a8459d2701cd17a6453dd5c75c676a011c5d9b8e21b768294fef0edddefe06ec"

 ❯ assertContractGatePin test/grant-job-workflow.test.js:81:74
     79|   expect(Buffer.isBuffer(rawBytes), `${label} raw bytes are required f…
     80|   const actual = sha256Hex(rawBytes);
     81|   expect(actual, `${label} SHA-256 must match pinned reviewed template…
       |                                                                          ^
     82| }
     83|
 ❯ test/grant-job-workflow.test.js:247:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[3/3]⎯


 Test Files  1 failed (1)
      Tests  3 failed | 34 passed | 1 skipped (38)
   Start at  09:17:04
   Duration  184ms (import 57%, tests 34%, transform 7%, worker 2%)

EXIT_CODE_MUTATED_YML=1
=== 4. Scratch .github/workflows/contract-gate.yaml (expected exit 1) ===

 RUN  v5.1.2 /private/tmp/jam359-pin-1hHNkz/repo

 ❯ test/grant-job-workflow.test.js (38 tests | 2 failed | 2 skipped) 36ms
   ❯ native grant job YAML (agent-tools) (1)
     × parses desired YAML, one producer per required name, immutable verifier, minimal permissions, exact triggers 6ms
   ✓ native grant job YAML (blog) (1)
     ✓ parses desired YAML, one producer per required name, immutable verifier, minimal permissions, exact triggers 3ms
   × landed agent-tools workflows satisfy the same contract 6ms
   ↓ landed blog workflows satisfy the same contract
   ✓ contract-gate pull_request_target exact-content pin and advisory checks (10)
     ✓ pins patches/proofs-activation-v3/contract-gate.yml.txt SHA-256 and checks advisory invariants 2ms
     ↓ landed .github/workflows/contract-gate.yml is byte-identical to pinned template
     ✓ rejects template byte changes: one char, trailing newline, CRLF, and missing raw bytes 1ms
     ✓ rejects landed contract-gate.yml whose bytes differ from the pinned template 1ms
     ✓ rejects missing/extra top-level permission, write-all, and job-level permissions (advisory) 3ms
     ✓ rejects actions/checkout without ref github.sha or with persist-credentials not false (advisory) 1ms
     ✓ rejects pull_request.head references in run, env, with, if, and fromJSON (advisory) 2ms
     ✓ rejects jobs where the base-ref check step is not first (advisory) 1ms
     ✓ rejects unexpected triggers mixed with pull_request_target or altered types (advisory) 1ms
     ✓ forbids pull_request_target on every workflow except exact agent-tools contract-gate.yml 2ms
   ✓ native job glue uses existing verifier, live data, and no write API (9)
     ✓ accepts hidden live passkey comment and uses only GET 1ms
     ✓ fails closed for missing grant 0ms
     ✓ fails closed for wrong head grant 0ms
     ✓ fails closed for expired grant 0ms
     ✓ rejects stale original event head on rerun 0ms
     ✓ rejects shared-head PR and head moving during validation 1ms
     ✓ reopened event on unchanged head accepts the existing signed grant 0ms
     ✓ live-PR gate step accepts reopened event when live and event heads match 1ms
     ✓ rejects missing trusted credential and API errors 0ms
   ✓ trusted job rerun glue (15)
     ✓ schedule reruns exact native job only, never checks or gate 0ms
     ✓ workflow_dispatch reruns exact native job only, never checks or gate 0ms
     ✓ workflow_run reruns exact native job only, never checks or gate 0ms
     ✓ issue_comment reruns exact native job only, never checks or gate 0ms
     ✓ schedule never requeues a successful grant, even after another grant comment 0ms
     ✓ workflow_dispatch never requeues a successful grant, even after another grant comment 0ms
     ✓ workflow_run never requeues a successful grant, even after another grant comment 0ms
     ✓ issue_comment never requeues a successful grant, even after another grant comment 0ms
     ✓ schedule retries a failure grant job 0ms
     ✓ schedule retries a cancelled grant job 0ms
     ✓ a grant comment reruns that PR once without enumerating other open PRs 0ms
     ✓ ignores rerun completion and non-PR comments (no feedback loop) 0ms
     ✓ does not cancel running run or rerun outdated head 0ms
     ✓ skips legacy PR run with no native job, without publishing anything 0ms
     ✓ fails closed for duplicate native jobs 0ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  test/grant-job-workflow.test.js > native grant job YAML (agent-tools) > parses desired YAML, one producer per required name, immutable verifier, minimal permissions, exact triggers
AssertionError: agent-tools workflow contract-gate.yaml must not use pull_request_target: expected false to be true // Object.is equality

- Expected
+ Received

- true
+ false

 ❯ assertPullRequestTargetPolicy test/grant-job-workflow.test.js:157:9
    155|         repo === 'agent-tools' && name === CONTRACT_GATE_WORKFLOW,
    156|         `${repo} workflow ${name} must not use pull_request_target`,
    157|       ).toBe(true);
       |         ^
    158|       const label = `${repo}:.github/workflows/${name}`;
    159|       assertContractGatePin(rawByName[name], label);
 ❯ assertContracts test/grant-job-workflow.test.js:192:3
 ❯ test/grant-job-workflow.test.js:217:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯

 FAIL  test/grant-job-workflow.test.js > landed agent-tools workflows satisfy the same contract
AssertionError: agent-tools workflow contract-gate.yaml must not use pull_request_target: expected false to be true // Object.is equality

- Expected
+ Received

- true
+ false

 ❯ assertPullRequestTargetPolicy test/grant-job-workflow.test.js:157:9
    155|         repo === 'agent-tools' && name === CONTRACT_GATE_WORKFLOW,
    156|         `${repo} workflow ${name} must not use pull_request_target`,
    157|       ).toBe(true);
       |         ^
    158|       const label = `${repo}:.github/workflows/${name}`;
    159|       assertContractGatePin(rawByName[name], label);
 ❯ assertContracts test/grant-job-workflow.test.js:192:3
 ❯ test/grant-job-workflow.test.js:229:3

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/2]⎯


 Test Files  1 failed (1)
      Tests  2 failed | 34 passed | 2 skipped (38)
   Start at  09:17:05
   Duration  180ms (import 56%, tests 35%, transform 7%, worker 2%)

EXIT_CODE_YAML_VARIANT=1
