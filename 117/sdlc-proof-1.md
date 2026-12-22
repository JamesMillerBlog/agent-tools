=== 1. Detached HEAD (0f5cc96a48ec0466120c424f5d6ef9083f762e57) WITHOUT .github/workflows/contract-gate.yml ===

 RUN  v5.1.2 /private/tmp/jam359-suite-9l8EhY/repo

 ✓ test/pr.test.js (93 tests) 207ms
 ✓ test/grant-flow.test.js (59 tests) 344ms
 ✓ test/grant-job-workflow.test.js (36 tests | 1 skipped) 59ms
(node:76496) ExperimentalWarning: SQLite is an experimental feature and might change at any time
(Use `node --trace-warnings ...` to show where the warning was created)
 ✓ test/computer.test.js (39 tests) 62ms
 ✓ test/proof-gate.test.js (62 tests) 48ms
 ✓ test/contract-gate-enrolment.test.js (9 tests) 2434ms
   ✓ contract gate & grant page opt-in enrolment (JAM-359) (9)
     ✓ grant page patch: MUST-1 distinct check names, no output.summary, MUST-2 fork fail-closed, freshness, parity, sign() re-check 2188ms
 ✓ test/recipe.test.js (33 tests) 707ms
   ✓ REQ-CONT-01 SSH lifecycle and credentials (29)
     ✓ serializes concurrent host-key additions/removals without losing unrelated entries 578ms
 ✓ test/token.test.js (60 tests) 222ms
 ✓ test/privacy.test.js (39 tests) 9908ms
   ✓ scan-text (3)
     ✓ flags a secret from stdin through the real executable and never prints it 528ms
   ✓ scan-staged (6)
     ✓ passes a clean staged change and ignores unstaged terms 508ms
     ✓ ignores removed lines (removing a term is fine) 303ms
     ✓ scans the commit message file for terms and secrets 588ms
   ✓ scan-history (4)
     ✓ passes clean history 313ms
     ✓ finds a term committed then removed, reporting commit, file and denylist line 360ms
     ✓ finds terms in commit messages, author identities and on other branches 430ms
     ✓ finds a historic secret that was later removed, and accepts a PATH argument 332ms
   ✓ install-hook (4)
     ✓ installs executable pre-commit and commit-msg hooks that block and allow 1526ms
     ✓ hook fails closed when sdlc is not on PATH 409ms
   ✓ sdlc pr refuses before anything is pushed or sent (5)
     ✓ refuses a private term in the PR title; no push, no PR created 405ms
     ✓ refuses a private term in the PR body template 354ms
     ✓ refuses a secret or term in a commit that would be pushed 533ms
     ✓ proceeds to push and PR creation when everything is clean 358ms
 ✓ test/grant-page.test.js (30 tests) 193ms
 ✓ test/cloudflare-access-setup.test.js (25 tests) 26ms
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

 ✓ test/relay.test.js (29 tests) 70ms
 ✓ test/setup-repo.test.js (45 tests) 147ms
 ✓ test/sdlc-config.test.js (47 tests) 122ms
 ✓ test/keith-computer-spec.test.js (70 tests) 31ms
 ✓ test/grant-s3.test.js (88 tests) 632ms
 ✓ test/keith-auth-guard.test.js (12 tests) 12ms
 ✓ test/keith-computer-lib.test.js (27 tests) 24ms
 ✓ test/pr-threads.test.js (60 tests) 79ms
 ✓ test/ci.test.js (75 tests) 17282ms
   ✓ REQ-CI-05, REQ-TOOLS-02 AC-2: S0 gate (30)
     ✓ registers real ci run(args, ctx), accepts marker, parses paths, writes summary 360ms
     ✓ fails missing/malformed marker "" 437ms
     ✓ passes a good body and reports pr-body pass 318ms
     ✓ fails missing protected paths at the base commit 378ms
     ✓ fails empty protected paths at the base commit 382ms
     ✓ fails invalid protected paths at the base commit 507ms
     ✓ flags a PR that changes a protected path 490ms
     ✓ trusts the base list: a PR cannot unprotect itself by editing the list or deleting entries 431ms
     ✓ treats a rename away from a protected path as a protected change 530ms
   ✓ REQ-TOOLS-05 secrets-only privacy check in the gate (7)
     ✓ fails on a secret in a commit message 308ms
     ✓ trusts a checkout owned by another user (git dubious ownership in the container) 585ms
   ✓ JAM-355 attestation in the gate (9)
     ✓ host-made PR (author is the human, no attestation) fails the gate 395ms
     ✓ app-authored PR with only the literal marker (forgeable v1) fails 377ms
     ✓ tampered signature and garbage blocks fail without echoing input 360ms
 ✓ test/proof-layout.test.js (45 tests) 11ms
 ✓ test/s3-grant-valid.test.js (22 tests) 122ms
 ✓ test/pr98-security-review.test.js (15 tests) 39ms
 ✓ test/cp6-detect.test.js (32 tests) 9ms
 ✓ test/authtest-computer.test.js (24 tests) 15ms
 ✓ test/worker.test.js (30 tests) 1659ms
   ✓ records real exit zero and message receipt from a stub Orca executable for Keith 854ms
   ✓ streams actual stub Docker process, never a host agent executable 322ms
 ✓ test/proof-run.test.js (25 tests) 23ms
 ✓ test/proof-replay-binding.test.js (6 tests) 26ms
Switched to a new branch 'feature/demo-fix'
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
 ✓ test/pr-open-ticket-conventions.test.js (12 tests) 1657ms
   ✓ sdlc pr open end-to-end ticket conventions (6)
     ✓ renames non-sdlc branch, amends missing Ticket trailer without touching staged files, and satisfies resolveTrustedTicket 372ms
     ✓ keeps HEAD SHA unchanged when final-paragraph Ticket trailer is already present 300ms
     ✓ fails closed on mismatched commit trailer ticket without pushing 348ms
 ✓ test/proof-security.test.js (30 tests) 17ms
 ✓ test/round3-review-fixes.test.js (5 tests) 1842ms
   ✓ round-3 review fixes (5)
     ✓ MUST-1,2,3 & NICE-3: executes patched grant-page-src/grant.js against fake API for every attack and valid path 1812ms
 ✓ test/publish-pr-artifacts.test.js (38 tests) 9730ms
   ✓ JAM-355 PR artifact publisher (28)
     ✓ publishes one artifact bound to the head commit with attachments, exit 0 373ms
     ✓ attaches supported .png media without treating bytes as report markup 335ms
     ✓ attaches supported .jpg media without treating bytes as report markup 322ms
     ✓ attaches supported .jpeg media without treating bytes as report markup 327ms
     ✓ attaches supported .gif media without treating bytes as report markup 330ms
     ✓ attaches supported .webp media without treating bytes as report markup 324ms
     ✓ attaches supported .svg media without treating bytes as report markup 327ms
     ✓ attaches supported .mp4 media without treating bytes as report markup 328ms
     ✓ attaches supported .mov media without treating bytes as report markup 335ms
     ✓ attaches supported .webm media without treating bytes as report markup 320ms
     ✓ attaches supported .PNG media without treating bytes as report markup 400ms
     ✓ omits machine JSON and all unsupported attachments while preserving unfenced summary and one proof 491ms
     ✓ publish failure is exit 1 and prints no proof content 317ms
     ✓ summary-*.md is inlined as real Markdown above the fenced sections (6)
       ✓ puts the unfenced summary at the top and keeps other files fenced 334ms
       ✓ a summary-looking file with raw HTML or images stays fenced 347ms
       ✓ keeps details/summary tags and fenced raw output (even with < inside) as real markdown 347ms
       ✓ other HTML outside fences, or an unclosed fence, keeps the file fenced 448ms
       ✓ no summary file leaves the report exactly as before 407ms
   ✓ REQ-PROOF-8 per-requirement artifacts (10)
     ✓ publishes a separate named artifact per requirement, generated from the record 417ms
     ✓ each artifact has the 7-part layout with the trusted replay link and a head permalink 389ms
     ✓ without a replay URL the artifact says PENDING instead of inventing a link 417ms
     ✓ hand-written Markdown never becomes a requirement artifact; media attach to their artifact 483ms
     ✓ deletes the stale legacy single artifact once per-requirement artifacts exist 473ms
     ✓ does not use the fenced sdlc-proofs layout for records 466ms
 ✓ test/keith-restart-fixes.test.js (38 tests) 22ms
 ✓ test/attest.test.js (16 tests) 22ms
 ✓ test/recheck-concurrency.test.js (49 tests) 28ms
 ✓ test/proof-replay-pass3.test.js (5 tests) 14ms
 ✓ test/start-agent.test.js (31 tests) 31ms
 ✓ test/merge-pr.test.js (15 tests) 594ms
   ✓ merge-pr (15)
     ✓ wired through bin/merge-pr.sh with a fake gh on PATH (CLEAN) 575ms
 ✓ test/proof-replay-pass2.test.js (6 tests) 74ms
 ✓ test/proof-replay-runner.test.js (12 tests) 60ms
 ✓ test/pr-shepherd-spec.test.js (16 tests) 30ms
 ✓ test/check.test.js (18 tests) 3021ms
   ✓ sdlc check smoke test with real five tools (1)
     ✓ runs all five real tools and reports violations against an empty baseline 3001ms
 ✓ test/cli.test.js (113 tests) 155ms
 ✓ test/cp2b-grant-valid.test.js (15 tests) 218ms
 ✓ test/contract-binding.test.js (5 tests) 33ms
 ✓ test/simplified-contract-binding.test.js (5 tests) 1753ms
   ✓ simplified PR 98 contract-binding (no sdlc-grant-v3) (5)
     ✓ 4. grant-page-contract-check.patch exists and passes git apply --check on a clean checkout of origin/main 1720ms
 ✓ test/proof-replay-verify.test.js (15 tests) 7ms
 ✓ test/round4-review-fixes.test.js (2 tests) 3387ms
   ✓ round-4 review fixes (2)
     ✓ MUST-1, MUST-2, NICE-3: dotted repo, sign() re-check, Linear link href/rel, XSS escaping, and apply on PR 98 HEAD 3370ms
 ✓ test/pr-body.test.js (66 tests) 18ms
 ✓ test/grant-valid.test.js (29 tests) 84ms
 ✓ test/coderabbit.test.js (18 tests) 5557ms
   ✓ pr-ready.sh (CodeRabbit never blocks) (11)
     ✓ blocks on merge conflict and on unknown mergeability 328ms
     ✓ blocks on failed and pending checks but ignores CodeRabbit and Mergify checks 330ms
   ✓ coderabbit-drip.sh (7)
     ✓ posts on the OLDEST PR without a review on head, one only, and always exits non-zero 501ms
     ✓ skips reviewed-on-head and draft PRs 424ms
     ✓ a review on an older head does not exclude the PR 394ms
     ✓ throttles when a request is newer than 55 minutes, posts at 56 695ms
     ✓ --dry-run prints would-post and posts nothing 332ms
 ✓ test/grant-page-relay.test.js (12 tests) 39ms
 ✓ test/proofs-activation.test.js (14 tests | 2 skipped) 614ms
 ✓ test/push-from-container.test.js (18 tests) 30ms
 ✓ test/coderabbit-tag.test.js (12 tests) 32ms
 ✓ test/contract-gate.test.js (9 tests) 20ms
 ✓ test/proof-scope.test.js (52 tests) 10ms
 ✓ test/keith-auth-tmpfs.test.js (9 tests) 7ms
 ✓ test/skills.test.js (9 tests) 1176ms
   ✓ REQ-SKILLS-03 bin/sync-main.sh (1)
     ✓ fast-forwards, runs link --repair, always exits 1, and records failures 1072ms
 ✓ test/proof-replay-isolation.test.js (16 tests) 12ms
 ✓ test/keith-observer-context.test.js (11 tests) 15ms
 ✓ test/s3b-trigger.test.js (12 tests) 88ms
 ✓ test/proof-replay-ticket-trailer.test.js (4 tests) 45ms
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

 ✓ test/relay-github.test.js (15 tests) 123ms
 ✓ test/proof-layout-patch.test.js (7 tests) 1981ms
   ✓ patches/proof-layout/gate.patch against a patched tree (7)
     ✓ fails a record for another head, and a foreign-repo or non-head link in the PR body 394ms
     ✓ fails a CI link that is not the trusted replay run; accepts the trusted one 319ms
 ✓ test/proof-contract-writer.test.js (3 tests) 15ms
stdout | test/relay-golive.test.js > PKCS#1 and PKCS#8 App keys > end to end through handleRequest with a PKCS#1 secret > mints the app JWT, posts the comment, and never leaks the key
{"event":"grant_relayed","entries":["JamesMillerBlog/agent-tools#7"],"results":["JamesMillerBlog/agent-tools#7:posted"]}

 ✓ test/relay-golive.test.js (9 tests | 1 skipped) 30ms
 ✓ test/grant-page-presentation.test.js (8 tests) 11ms
 ✓ test/proof-replay-event.test.js (8 tests) 5ms
 ✓ test/keith-profile-scan.test.js (7 tests) 14ms
 ✓ test/mergefix-grant-valid.test.js (10 tests) 221ms
 ✓ test/computer-bridge-supervise.test.js (10 tests) 16ms
 ✓ test/keith-relay-optional.test.js (29 tests) 14ms
 ✓ test/contract-flow.test.js (5 tests) 35ms
 ✓ test/cloudflare-access-check.test.js (6 tests) 20ms
 ✓ test/proof-baseline.test.js (12 tests) 8ms
 ✓ test/skill.test.js (6 tests) 4ms
 ✓ test/merge-queue.test.js (7 tests) 92ms
 ✓ test/pr-ready-app.test.js (9 tests) 211ms
 ✓ test/s3-verify-run.test.js (5 tests) 55ms
 ✓ test/proof-replay-patch.test.js (5 tests) 31ms
 ✓ test/proof-summary-report.test.js (9 tests) 7ms
 ✓ test/proof-contract.test.js (17 tests) 18ms
 ✓ test/s3d-blog-grant-valid-extract.test.js (6 tests) 62ms
 ✓ test/contract-relay-page.test.js (2 tests) 18ms
 ✓ test/image-bump-7e17860.test.js (3 tests | 2 skipped) 3ms
 ✓ test/s3d-grant-valid-extract.test.js (6 tests) 37ms
 ✓ test/computer-repos.test.js (10 tests) 8ms
 ✓ test/grant-comment.test.js (11 tests) 6ms
 ✓ test/proof-scope-git.test.js (4 tests) 312ms
 ✓ test/retire-containment.test.js (1 test) 4ms
 ✓ test/refresh-watch.test.js (5 tests) 7ms
 ✓ test/lockfile-policy.test.js (8 tests) 5ms
 ✓ test/skeleton.test.js (2 tests) 51ms
 ✓ test/ts-gate-s2.test.js (3 tests) 3029ms
   ✓ ts-gate-s2 admin patches (JAM-366) (3)
     ✓ protected-paths patch applies cleanly before landing or matches live tree after 1523ms
     ✓ sdlc check workflow patch applies cleanly before landing or matches live tree after 1502ms

 Test Files  96 passed (96)
      Tests  2054 passed | 73 expected fail | 6 skipped (2133)
   Start at  09:09:37
   Duration  42.17s (tests 95%, import 3%, transform 2%)

    Isolate  96 workers spawned · ~86ms startup each (spawn + environment, per file)
             at least ~4.04s faster with isolate: false — reuses workers across files instead of one per file

EXIT_CODE_WITHOUT_TEMPLATE=0
=== 2. Detached HEAD (0f5cc96a48ec0466120c424f5d6ef9083f762e57) WITH scratch .github/workflows/contract-gate.yml ===

 RUN  v5.1.2 /private/tmp/jam359-suite-9l8EhY/repo

 ✓ test/privacy.test.js (39 tests) 8648ms
   ✓ scan-staged (6)
     ✓ ignores removed lines (removing a term is fine) 300ms
     ✓ scans the commit message file for terms and secrets 469ms
   ✓ scan-history (4)
     ✓ finds a term committed then removed, reporting commit, file and denylist line 319ms
     ✓ finds terms in commit messages, author identities and on other branches 390ms
   ✓ install-hook (4)
     ✓ installs executable pre-commit and commit-msg hooks that block and allow 1383ms
     ✓ hook fails closed when sdlc is not on PATH 371ms
   ✓ sdlc pr refuses before anything is pushed or sent (5)
     ✓ refuses a private term in the PR title; no push, no PR created 396ms
     ✓ refuses a private term in the PR body template 362ms
     ✓ refuses a secret or term in a commit that would be pushed 518ms
     ✓ proceeds to push and PR creation when everything is clean 339ms
 ✓ test/ci.test.js (75 tests) 16180ms
   ✓ REQ-CI-05, REQ-TOOLS-02 AC-2: S0 gate (30)
     ✓ passes a good body and reports pr-body pass 319ms
     ✓ fails missing protected paths at the base commit 357ms
     ✓ fails empty protected paths at the base commit 358ms
     ✓ fails invalid protected paths at the base commit 349ms
     ✓ flags a PR that changes a protected path 393ms
     ✓ trusts the base list: a PR cannot unprotect itself by editing the list or deleting entries 421ms
     ✓ treats a rename away from a protected path as a protected change 484ms
   ✓ REQ-TOOLS-05 secrets-only privacy check in the gate (7)
     ✓ trusts a checkout owned by another user (git dubious ownership in the container) 794ms
   ✓ JAM-355 attestation in the gate (9)
     ✓ host-made PR (author is the human, no attestation) fails the gate 353ms
     ✓ app-authored PR with only the literal marker (forgeable v1) fails 358ms
     ✓ certificate for another repository fails 351ms
     ✓ expired certificate fails against the trusted PR update time 349ms
     ✓ tampered signature and garbage blocks fail without echoing input 409ms
 ✓ test/publish-pr-artifacts.test.js (38 tests) 10645ms
   ✓ JAM-355 PR artifact publisher (28)
     ✓ publishes one artifact bound to the head commit with attachments, exit 0 379ms
     ✓ attaches supported .png media without treating bytes as report markup 334ms
     ✓ attaches supported .jpg media without treating bytes as report markup 329ms
     ✓ attaches supported .jpeg media without treating bytes as report markup 326ms
     ✓ attaches supported .gif media without treating bytes as report markup 340ms
     ✓ attaches supported .webp media without treating bytes as report markup 321ms
     ✓ attaches supported .svg media without treating bytes as report markup 352ms
     ✓ attaches supported .mp4 media without treating bytes as report markup 310ms
     ✓ attaches supported .mov media without treating bytes as report markup 734ms
     ✓ attaches supported .webm media without treating bytes as report markup 478ms
     ✓ attaches supported .PNG media without treating bytes as report markup 374ms
     ✓ omits machine JSON and all unsupported attachments while preserving unfenced summary and one proof 534ms
     ✓ publish failure is exit 1 and prints no proof content 358ms
     ✓ summary-*.md is inlined as real Markdown above the fenced sections (6)
       ✓ puts the unfenced summary at the top and keeps other files fenced 348ms
       ✓ a summary-looking file with raw HTML or images stays fenced 375ms
       ✓ keeps details/summary tags and fenced raw output (even with < inside) as real markdown 381ms
       ✓ other HTML outside fences, or an unclosed fence, keeps the file fenced 395ms
       ✓ no summary file leaves the report exactly as before 376ms
   ✓ REQ-PROOF-8 per-requirement artifacts (10)
     ✓ publishes a separate named artifact per requirement, generated from the record 441ms
     ✓ each artifact has the 7-part layout with the trusted replay link and a head permalink 625ms
     ✓ without a replay URL the artifact says PENDING instead of inventing a link 490ms
     ✓ hand-written Markdown never becomes a requirement artifact; media attach to their artifact 465ms
     ✓ deletes the stale legacy single artifact once per-requirement artifacts exist 453ms
     ✓ does not use the fenced sdlc-proofs layout for records 514ms
 ✓ test/round4-review-fixes.test.js (2 tests) 3193ms
   ✓ round-4 review fixes (2)
     ✓ MUST-1, MUST-2, NICE-3: dotted repo, sign() re-check, Linear link href/rel, XSS escaping, and apply on PR 98 HEAD 3157ms
 ✓ test/coderabbit.test.js (18 tests) 6916ms
   ✓ pr-ready.sh (CodeRabbit never blocks) (11)
     ✓ ready when green and CodeRabbit reviewed current head 513ms
     ✓ ready immediately with no CodeRabbit review and no request 606ms
     ✓ ready when rate-limited, however recent the request 535ms
     ✓ review on an older head is just a note 453ms
     ✓ blocks on unresolved threads (where CodeRabbit findings land) 564ms
     ✓ CodeRabbit CHANGES_REQUESTED alone is informational 521ms
     ✓ blocks on merge conflict and on unknown mergeability 342ms
   ✓ coderabbit-drip.sh (7)
     ✓ posts on the OLDEST PR without a review on head, one only, and always exits non-zero 558ms
     ✓ skips reviewed-on-head and draft PRs 411ms
     ✓ throttles when a request is newer than 55 minutes, posts at 56 562ms
     ✓ --dry-run prints would-post and posts nothing 354ms
 ✓ test/check.test.js (18 tests) 2301ms
   ✓ sdlc check smoke test with real five tools (1)
     ✓ runs all five real tools and reports violations against an empty baseline 2283ms
 ✓ test/ts-gate-s2.test.js (3 tests) 2838ms
   ✓ ts-gate-s2 admin patches (JAM-366) (3)
     ✓ protected-paths patch applies cleanly before landing or matches live tree after 1353ms
     ✓ sdlc check workflow patch applies cleanly before landing or matches live tree after 1481ms
 ✓ test/contract-gate-enrolment.test.js (9 tests) 1666ms
   ✓ contract gate & grant page opt-in enrolment (JAM-359) (9)
     ✓ grant page patch: MUST-1 distinct check names, no output.summary, MUST-2 fork fail-closed, freshness, parity, sign() re-check 1448ms
 ✓ test/proof-layout-patch.test.js (7 tests) 2019ms
   ✓ patches/proof-layout/gate.patch against a patched tree (7)
     ✓ fails a permalink whose line range is past the file at head, or file absent 322ms
     ✓ fails a record for another head, and a foreign-repo or non-head link in the PR body 363ms
     ✓ fails a CI link that is not the trusted replay run; accepts the trusted one 304ms
 ✓ test/round3-review-fixes.test.js (5 tests) 1606ms
   ✓ round-3 review fixes (5)
     ✓ MUST-1,2,3 & NICE-3: executes patched grant-page-src/grant.js against fake API for every attack and valid path 1574ms
 ✓ test/simplified-contract-binding.test.js (5 tests) 1746ms
   ✓ simplified PR 98 contract-binding (no sdlc-grant-v3) (5)
     ✓ 4. grant-page-contract-check.patch exists and passes git apply --check on a clean checkout of origin/main 1716ms
Switched to a new branch 'feature/demo-fix'
fatal: ambiguous argument 'origin/main': unknown revision or path not in the working tree.
Use '--' to separate paths from revisions, like this:
'git <command> [<revision>...] -- [<file>...]'
Switched to a new branch 'sdlc/JAM-359/already-good'
fatal: ambiguous argument 'origin/main': unknown revision or path not in the working tree.
Use '--' to separate paths from revisions, like this:
'git <command> [<revision>...] -- [<file>...]'
 ✓ test/worker.test.js (30 tests) 1281ms
   ✓ records real exit zero and message receipt from a stub Orca executable for Keith 545ms
Switched to a new branch 'sdlc/JAM-359/dup'
Switched to a new branch 'sdlc/JAM-359/mismatch'
Switched to a new branch 'sdlc/JAM-999/wrong-ticket'
Switched to a new branch 'sdlc/JAM-359/conflict-body'
fatal: ambiguous argument 'origin/main': unknown revision or path not in the working tree.
Use '--' to separate paths from revisions, like this:
'git <command> [<revision>...] -- [<file>...]'
 ✓ test/pr-open-ticket-conventions.test.js (12 tests) 1317ms
   ✓ sdlc pr open end-to-end ticket conventions (6)
     ✓ renames non-sdlc branch, amends missing Ticket trailer without touching staged files, and satisfies resolveTrustedTicket 420ms
 ✓ test/skills.test.js (9 tests) 1083ms
   ✓ REQ-SKILLS-03 bin/sync-main.sh (1)
     ✓ fast-forwards, runs link --repair, always exits 1, and records failures 997ms
 ✓ test/recipe.test.js (33 tests) 680ms
   ✓ REQ-CONT-01 SSH lifecycle and credentials (29)
     ✓ serializes concurrent host-key additions/removals without losing unrelated entries 577ms
 ✓ test/grant-s3.test.js (88 tests) 572ms
 ✓ test/proofs-activation.test.js (14 tests | 2 skipped) 533ms
 ✓ test/merge-pr.test.js (15 tests) 376ms
   ✓ merge-pr (15)
     ✓ wired through bin/merge-pr.sh with a fake gh on PATH (CLEAN) 359ms
 ✓ test/grant-flow.test.js (59 tests) 270ms
 ✓ test/token.test.js (60 tests) 197ms
 ✓ test/proof-scope-git.test.js (4 tests) 268ms
 ✓ test/mergefix-grant-valid.test.js (10 tests) 221ms
 ✓ test/cp2b-grant-valid.test.js (15 tests) 286ms
 ✓ test/pr-ready-app.test.js (9 tests) 194ms
 ✓ test/pr.test.js (93 tests) 141ms
 ✓ test/cli.test.js (113 tests) 102ms
 ✓ test/grant-page.test.js (30 tests) 174ms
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

 ✓ test/setup-repo.test.js (45 tests) 102ms
stdout | test/relay-github.test.js > timeout > a hanging token mint is aborted and reported as timeout
{"event":"entry_refused","entries":["JamesMillerBlog/agent-tools#7"],"results":[{"repo":"JamesMillerBlog/agent-tools","pr":7,"status":"refused","reason":"token_failed:timeout"}]}

stdout | test/relay-github.test.js > no secrets in reasons or logs > responses never contain the token, the key or upstream bodies
{"event":"grant_relayed","entries":["JamesMillerBlog/agent-tools#7"],"results":["JamesMillerBlog/agent-tools#7:posted"]}

stdout | test/relay-github.test.js > no secrets in reasons or logs > responses never contain the token, the key or upstream bodies
{"event":"entry_refused","entries":["JamesMillerBlog/agent-tools#7"],"results":[{"repo":"JamesMillerBlog/agent-tools","pr":7,"status":"refused","reason":"github_unavailable:403"}]}

stdout | test/relay-github.test.js > no secrets in reasons or logs > responses never contain the token, the key or upstream bodies
{"event":"entry_refused","entries":["JamesMillerBlog/agent-tools#7"],"results":[{"repo":"JamesMillerBlog/agent-tools","pr":7,"status":"refused","reason":"token_failed:500"}]}

 ✓ test/relay-github.test.js (15 tests) 115ms
 ✓ test/s3-grant-valid.test.js (22 tests) 118ms
 ✓ test/sdlc-config.test.js (47 tests) 100ms
 ✓ test/merge-queue.test.js (7 tests) 64ms
 ✓ test/s3b-trigger.test.js (12 tests) 77ms
 ✓ test/grant-valid.test.js (29 tests) 76ms
 ✓ test/pr-threads.test.js (60 tests) 73ms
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

 ✓ test/relay.test.js (29 tests) 55ms
 ✓ test/proof-replay-pass2.test.js (6 tests) 72ms
 ✓ test/s3d-blog-grant-valid-extract.test.js (6 tests) 44ms
(node:28927) ExperimentalWarning: SQLite is an experimental feature and might change at any time
(Use `node --trace-warnings ...` to show where the warning was created)
 ✓ test/computer.test.js (39 tests) 50ms
 ✓ test/proof-replay-runner.test.js (12 tests) 53ms
 ✓ test/grant-job-workflow.test.js (36 tests | 1 skipped) 56ms
 ✓ test/s3-verify-run.test.js (5 tests) 51ms
 ✓ test/skeleton.test.js (2 tests) 41ms
 ✓ test/proof-gate.test.js (62 tests) 41ms
 ✓ test/proof-replay-ticket-trailer.test.js (4 tests) 39ms
 ✓ test/pr98-security-review.test.js (15 tests) 42ms
 ✓ test/grant-page-relay.test.js (12 tests) 37ms
 ✓ test/s3d-grant-valid-extract.test.js (6 tests) 32ms
 ✓ test/contract-flow.test.js (5 tests) 30ms
 ✓ test/contract-binding.test.js (5 tests) 29ms
 ✓ test/coderabbit-tag.test.js (12 tests) 27ms
 ✓ test/start-agent.test.js (31 tests) 34ms
 ✓ test/proof-replay-patch.test.js (5 tests) 21ms
 ✓ test/keith-computer-spec.test.js (70 tests) 25ms
 ✓ test/push-from-container.test.js (18 tests) 24ms
 ✓ test/pr-shepherd-spec.test.js (16 tests) 23ms
stdout | test/relay-golive.test.js > PKCS#1 and PKCS#8 App keys > end to end through handleRequest with a PKCS#1 secret > mints the app JWT, posts the comment, and never leaks the key
{"event":"grant_relayed","entries":["JamesMillerBlog/agent-tools#7"],"results":["JamesMillerBlog/agent-tools#7:posted"]}

 ✓ test/relay-golive.test.js (9 tests | 1 skipped) 31ms
 ✓ test/recheck-concurrency.test.js (49 tests) 17ms
 ✓ test/cloudflare-access-setup.test.js (25 tests) 25ms
 ✓ test/proof-replay-binding.test.js (6 tests) 27ms
 ✓ test/keith-computer-lib.test.js (27 tests) 22ms
 ✓ test/proof-run.test.js (25 tests) 27ms
 ✓ test/keith-restart-fixes.test.js (38 tests) 18ms
 ✓ test/attest.test.js (16 tests) 18ms
 ✓ test/cloudflare-access-check.test.js (6 tests) 18ms
 ✓ test/contract-gate.test.js (9 tests) 19ms
 ✓ test/proof-replay-security-fixes.test.js (11 tests) 17ms
 ✓ test/contract-relay-page.test.js (2 tests) 13ms
 ✓ test/proof-contract.test.js (17 tests) 16ms
 ✓ test/pr-body.test.js (66 tests) 15ms
 ✓ test/proof-security.test.js (30 tests) 17ms
 ✓ test/computer-bridge-supervise.test.js (10 tests) 12ms
 ✓ test/authtest-computer.test.js (24 tests) 14ms
 ✓ test/proof-contract-writer.test.js (3 tests) 14ms
 ✓ test/keith-observer-context.test.js (11 tests) 13ms
 ✓ test/keith-relay-optional.test.js (29 tests) 12ms
 ✓ test/proof-replay-pass3.test.js (5 tests) 11ms
 ✓ test/keith-profile-scan.test.js (7 tests) 13ms
 ✓ test/keith-auth-guard.test.js (12 tests) 10ms
 ✓ test/proof-replay-isolation.test.js (16 tests) 11ms
 ✓ test/proof-layout.test.js (45 tests) 12ms
 ✓ test/grant-page-presentation.test.js (8 tests) 9ms
 ✓ test/proof-scope.test.js (52 tests) 9ms
 ✓ test/cp6-detect.test.js (32 tests) 10ms
 ✓ test/computer-repos.test.js (10 tests) 7ms
 ✓ test/proof-baseline.test.js (12 tests) 7ms
 ✓ test/proof-summary-report.test.js (9 tests) 7ms
 ✓ test/proof-replay-verify.test.js (15 tests) 6ms
 ✓ test/keith-auth-tmpfs.test.js (9 tests) 7ms
 ✓ test/refresh-watch.test.js (5 tests) 6ms
 ✓ test/grant-comment.test.js (11 tests) 5ms
 ✓ test/lockfile-policy.test.js (8 tests) 4ms
 ✓ test/proof-replay-event.test.js (8 tests) 4ms
 ✓ test/skill.test.js (6 tests) 4ms
 ✓ test/image-bump-7e17860.test.js (3 tests | 2 skipped) 2ms
 ✓ test/retire-containment.test.js (1 test) 3ms

 Test Files  96 passed (96)
      Tests  2054 passed | 73 expected fail | 6 skipped (2133)
   Start at  09:10:20
   Duration  38.86s (tests 96%, import 3%)

    Isolate  96 workers spawned · ~74ms startup each (spawn + environment, per file)
             at least ~3.49s faster with isolate: false — reuses workers across files instead of one per file

EXIT_CODE_WITH_TEMPLATE=0
