
 RUN  v5.1.2 <repo>

 ✓ test/pr.test.js (93 tests) 225ms
 ✓ test/keith-claude-agent.test.js (95 tests) 35ms
 ✓ test/grant-job-workflow.test.js (38 tests | 1 skipped) 51ms
 ✓ test/grant-flow.test.js (59 tests) 363ms
 ✓ test/computer.test.js (39 tests) 92ms
 ✓ test/proof-gate.test.js (62 tests) 70ms
 ✓ test/contract-gate-enrolment.test.js (9 tests) 2330ms
   ✓ contract gate & grant page opt-in enrolment (JAM-359) (9)
     ✓ grant page patch: MUST-1 distinct check names, no output.summary, MUST-2 fork fail-closed, freshness, parity, sign() re-check 2025ms
 ✓ test/recipe.test.js (33 tests) 711ms
   ✓ REQ-CONT-01 SSH lifecycle and credentials (29)
     ✓ serializes concurrent host-key additions/removals without losing unrelated entries 592ms
 ✓ test/token.test.js (60 tests) 209ms
 ✓ test/privacy.test.js (39 tests) 11582ms
   ✓ scan-text (3)
     ✓ flags a secret from stdin through the real executable and never prints it 400ms
   ✓ scan-staged (6)
     ✓ passes a clean staged change and ignores unstaged terms 457ms
     ✓ ignores removed lines (removing a term is fine) 450ms
     ✓ scans the commit message file for terms and secrets 554ms
   ✓ scan-history (4)
     ✓ finds terms in commit messages, author identities and on other branches 565ms
     ✓ finds a historic secret that was later removed, and accepts a PATH argument 491ms
   ✓ install-hook (4)
     ✓ installs executable pre-commit and commit-msg hooks that block and allow 2061ms
     ✓ hook fails closed when sdlc is not on PATH 530ms
   ✓ sdlc pr refuses before anything is pushed or sent (5)
     ✓ refuses a private term in the PR title; no push, no PR created 556ms
     ✓ refuses a private term in the PR body template 570ms
     ✓ refuses a secret or term in a commit that would be pushed 760ms
     ✓ proceeds to push and PR creation when everything is clean 530ms
 ✓ test/grant-page.test.js (30 tests) 214ms
 ✓ test/cloudflare-access-setup.test.js (25 tests) 29ms
 ✓ test/proof-replay-security-fixes.test.js (11 tests) 19ms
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

 ✓ test/relay.test.js (29 tests) 79ms
 ✓ test/setup-repo.test.js (45 tests) 142ms
 ✓ test/sdlc-config.test.js (47 tests) 123ms
 ✓ test/keith-computer-spec.test.js (70 tests) 30ms
 ✓ test/grant-s3.test.js (88 tests) 644ms
 ✓ test/keith-auth-guard.test.js (12 tests) 10ms
 ✓ test/keith-computer-lib.test.js (27 tests) 24ms
 ✓ test/pr-threads.test.js (60 tests) 68ms
 ✓ test/ci.test.js (75 tests) 18876ms
   ✓ REQ-CI-05, REQ-TOOLS-02 AC-2: S0 gate (30)
     ✓ registers real ci run(args, ctx), accepts marker, parses paths, writes summary 338ms
     ✓ fails marker only 342ms
     ✓ fails missing protected paths at the base commit 662ms
     ✓ fails empty protected paths at the base commit 391ms
     ✓ fails invalid protected paths at the base commit 360ms
     ✓ flags a PR that changes a protected path 353ms
     ✓ trusts the base list: a PR cannot unprotect itself by editing the list or deleting entries 587ms
     ✓ treats a rename away from a protected path as a protected change 666ms
     ✓ runs trusted shell syntax/quoting with caller cwd and keeps stdout JSON-only 301ms
     ✓ fails test command exit 7 343ms
     ✓ fails test command kill -TERM $$ 448ms
     ✓ fails closed on summary write error 366ms
     ✓ works outside Actions when summary path is absent 326ms
     ✓ renders human diagnostics and usage exit 2 644ms
   ✓ REQ-TOOLS-05 secrets-only privacy check in the gate (7)
     ✓ passes a clean PR without any denylist configured 364ms
     ✓ fails on a secret in the PR title without echoing it 305ms
     ✓ fails on a secret in a commit message 388ms
     ✓ trusts a checkout owned by another user (git dubious ownership in the container) 594ms
   ✓ JAM-355 attestation in the gate (9)
     ✓ host-made PR (author is the human, no attestation) fails the gate 327ms
     ✓ app-authored PR with only the literal marker (forgeable v1) fails 329ms
     ✓ tampered signature and garbage blocks fail without echoing input 387ms
 ✓ test/proof-layout.test.js (45 tests) 10ms
 ✓ test/s3-grant-valid.test.js (22 tests) 108ms
 ✓ test/pr98-security-review.test.js (15 tests) 38ms
 ✓ test/cp6-detect.test.js (32 tests) 9ms
 ✓ test/authtest-computer.test.js (24 tests) 14ms
 ✓ test/worker.test.js (30 tests) 1529ms
   ✓ records real exit zero and message receipt from a stub Orca executable for Keith 767ms
   ✓ streams actual stub Docker process, never a host agent executable 314ms
 ✓ test/proof-run.test.js (25 tests) 23ms
 ✓ test/proof-replay-binding.test.js (6 tests) 28ms
 ✓ test/pr-open-ticket-conventions.test.js (12 tests) 1323ms
   ✓ sdlc pr open end-to-end ticket conventions (6)
     ✓ renames non-sdlc branch, amends missing Ticket trailer without touching staged files, and satisfies resolveTrustedTicket 377ms
 ✓ test/proof-security.test.js (30 tests) 20ms
 ✓ test/round3-review-fixes.test.js (5 tests) 1605ms
   ✓ round-3 review fixes (5)
     ✓ MUST-1,2,3 & NICE-3: executes patched grant-page-src/grant.js against fake API for every attack and valid path 1577ms
 ✓ test/publish-pr-artifacts.test.js (38 tests) 9027ms
   ✓ JAM-355 PR artifact publisher (28)
     ✓ publishes one artifact bound to the head commit with attachments, exit 0 414ms
     ✓ attaches supported .png media without treating bytes as report markup 322ms
     ✓ attaches supported .jpg media without treating bytes as report markup 306ms
     ✓ attaches supported .jpeg media without treating bytes as report markup 317ms
     ✓ attaches supported .gif media without treating bytes as report markup 307ms
     ✓ attaches supported .svg media without treating bytes as report markup 316ms
     ✓ attaches supported .mp4 media without treating bytes as report markup 303ms
     ✓ attaches supported .mov media without treating bytes as report markup 307ms
     ✓ attaches supported .webm media without treating bytes as report markup 309ms
     ✓ attaches supported .PNG media without treating bytes as report markup 302ms
     ✓ omits machine JSON and all unsupported attachments while preserving unfenced summary and one proof 404ms
     ✓ publish failure is exit 1 and prints no proof content 369ms
     ✓ summary-*.md is inlined as real Markdown above the fenced sections (6)
       ✓ puts the unfenced summary at the top and keeps other files fenced 442ms
       ✓ a summary-looking file with raw HTML or images stays fenced 325ms
       ✓ keeps details/summary tags and fenced raw output (even with < inside) as real markdown 337ms
       ✓ other HTML outside fences, or an unclosed fence, keeps the file fenced 337ms
       ✓ no summary file leaves the report exactly as before 331ms
   ✓ REQ-PROOF-8 per-requirement artifacts (10)
     ✓ publishes a separate named artifact per requirement, generated from the record 427ms
     ✓ each artifact has the 7-part layout with the trusted replay link and a head permalink 396ms
     ✓ without a replay URL the artifact says PENDING instead of inventing a link 393ms
     ✓ hand-written Markdown never becomes a requirement artifact; media attach to their artifact 418ms
     ✓ deletes the stale legacy single artifact once per-requirement artifacts exist 384ms
     ✓ does not use the fenced sdlc-proofs layout for records 407ms
 ✓ test/keith-restart-fixes.test.js (38 tests) 23ms
 ✓ test/attest.test.js (16 tests) 20ms
 ✓ test/recheck-concurrency.test.js (49 tests) 20ms
 ✓ test/proof-replay-pass3.test.js (5 tests) 10ms
 ✓ test/start-agent.test.js (31 tests) 67ms
 ✓ test/merge-pr.test.js (15 tests) 655ms
   ✓ merge-pr (15)
     ✓ wired through bin/merge-pr.sh with a fake gh on PATH (CLEAN) 636ms
 ✓ test/proof-replay-pass2.test.js (6 tests) 76ms
 ✓ test/proof-replay-runner.test.js (12 tests) 64ms
 ✓ test/pr-shepherd-spec.test.js (16 tests) 25ms
 ✓ test/check.test.js (18 tests) 3058ms
   ✓ sdlc check smoke test with real five tools (1)
     ✓ runs all five real tools and reports violations against an empty baseline 3036ms
 ✓ test/cli.test.js (113 tests) 169ms
 ✓ test/cp2b-grant-valid.test.js (15 tests) 240ms
 ✓ test/contract-binding.test.js (5 tests) 53ms
 ✓ test/simplified-contract-binding.test.js (5 tests) 1636ms
   ✓ simplified PR 98 contract-binding (no sdlc-grant-v3) (5)
     ✓ 4. grant-page-contract-check.patch exists and passes git apply --check on a clean checkout of origin/main 1602ms
 ✓ test/proof-replay-verify.test.js (15 tests) 6ms
 ✓ test/round4-review-fixes.test.js (2 tests) 2774ms
   ✓ round-4 review fixes (2)
     ✓ MUST-1, MUST-2, NICE-3: dotted repo, sign() re-check, Linear link href/rel, XSS escaping, and apply on PR 98 HEAD 2760ms
 ✓ test/pr-body.test.js (66 tests) 15ms
 ✓ test/grant-valid.test.js (29 tests) 72ms
 ✓ test/proofs-activation.test.js (14 tests | 2 skipped) 555ms
 ✓ test/coderabbit.test.js (18 tests) 4940ms
   ✓ pr-ready.sh (CodeRabbit never blocks) (11)
     ✓ blocks on failed and pending checks but ignores CodeRabbit checks 334ms
   ✓ coderabbit-drip.sh (7)
     ✓ posts on the OLDEST PR without a review on head, one only, and always exits non-zero 430ms
     ✓ skips reviewed-on-head and draft PRs 355ms
     ✓ a review on an older head does not exclude the PR 332ms
     ✓ throttles when a request is newer than 55 minutes, posts at 56 541ms
 ✓ test/grant-page-relay.test.js (12 tests) 50ms
 ✓ test/push-from-container.test.js (18 tests) 45ms
 ✓ test/coderabbit-tag.test.js (12 tests) 40ms
 ✓ test/contract-gate.test.js (9 tests) 24ms
 ✓ test/proof-scope.test.js (52 tests) 10ms
 ✓ test/keith-auth-tmpfs.test.js (9 tests) 7ms
 ✓ test/skills.test.js (9 tests) 1168ms
   ✓ REQ-SKILLS-03 bin/sync-main.sh (1)
     ✓ fast-forwards, runs link --repair, always exits 1, and records failures 1062ms
 ✓ test/proof-replay-isolation.test.js (16 tests) 11ms
 ✓ test/keith-observer-context.test.js (11 tests) 14ms
 ✓ test/s3b-trigger.test.js (12 tests) 91ms
 ✓ test/proof-replay-ticket-trailer.test.js (4 tests) 47ms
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

 ✓ test/relay-github.test.js (15 tests) 117ms
 ✓ test/proof-layout-patch.test.js (7 tests) 1997ms
   ✓ patches/proof-layout/gate.patch against a patched tree (7)
     ✓ fails a record for another head, and a foreign-repo or non-head link in the PR body 343ms
     ✓ fails a CI link that is not the trusted replay run; accepts the trusted one 358ms
 ✓ test/proof-contract-writer.test.js (3 tests) 17ms
stdout | test/relay-golive.test.js > PKCS#1 and PKCS#8 App keys > end to end through handleRequest with a PKCS#1 secret > mints the app JWT, posts the comment, and never leaks the key
{"event":"grant_relayed","entries":["JamesMillerBlog/agent-tools#7"],"results":["JamesMillerBlog/agent-tools#7:posted"]}

 ✓ test/relay-golive.test.js (9 tests | 1 skipped) 37ms
 ✓ test/grant-page-presentation.test.js (8 tests) 22ms
 ✓ test/proof-replay-event.test.js (8 tests) 6ms
 ✓ test/keith-profile-scan.test.js (7 tests) 12ms
 ✓ test/mergefix-grant-valid.test.js (10 tests) 210ms
 ✓ test/computer-bridge-supervise.test.js (10 tests) 15ms
 ✓ test/keith-relay-optional.test.js (29 tests) 14ms
 ✓ test/contract-flow.test.js (5 tests) 34ms
 ✓ test/cloudflare-access-check.test.js (6 tests) 19ms
 ✓ test/proof-baseline.test.js (12 tests) 8ms
 ✓ test/skill.test.js (6 tests) 4ms
 ✓ test/pr-ready-app.test.js (9 tests) 203ms
 ✓ test/s3-verify-run.test.js (5 tests) 69ms
 ✓ test/proof-replay-patch.test.js (5 tests) 27ms
 ✓ test/proof-summary-report.test.js (9 tests) 8ms
 ✓ test/proof-contract.test.js (17 tests) 18ms
 ✓ test/remove-mergify.test.js (4 tests) 66ms
 ✓ test/s3d-blog-grant-valid-extract.test.js (6 tests) 106ms
 ✓ test/contract-relay-page.test.js (2 tests) 22ms
 ✓ test/image-bump-7e17860.test.js (3 tests | 2 skipped) 3ms
 ✓ test/s3d-grant-valid-extract.test.js (6 tests) 39ms
 ✓ test/computer-repos.test.js (10 tests) 8ms
 ✓ test/grant-comment.test.js (11 tests) 5ms
 ✓ test/proof-scope-git.test.js (4 tests) 358ms
 ✓ test/retire-containment.test.js (1 test) 4ms
 ✓ test/refresh-watch.test.js (5 tests) 8ms
 ✓ test/ts-gate-s2.test.js (3 tests) 2963ms
   ✓ ts-gate-s2 admin patches (JAM-366) (3)
     ✓ protected-paths patch applies cleanly before landing or matches live tree after 1469ms
     ✓ sdlc check workflow patch applies cleanly before landing or matches live tree after 1489ms
 ✓ test/lockfile-policy.test.js (8 tests) 5ms
 ✓ test/skeleton.test.js (2 tests) 44ms

 Test Files  97 passed (97)
      Tests  2148 passed | 73 expected fail | 6 skipped (2227)
   Start at  10:08:03
   Duration  42.78s (tests 94%, import 4%, transform 2%)

    Isolate  97 workers spawned · ~87ms startup each (spawn + environment, per file)
             at least ~4.14s faster with isolate: false — reuses workers across files instead of one per file

EXIT_CODE=0
