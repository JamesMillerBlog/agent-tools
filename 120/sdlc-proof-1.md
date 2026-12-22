PATCHED_DETACHED_CLONE_FULL_SUITE
✔ deterministic assets use private origin and no external network hosts (13.41075ms)
✔ Worker serves both pages and CSP on assets, API, refusal, preflight, missing files and exceptions (21.729708ms)
✔ GitHub read proxy is bounded, public-only and rejects arbitrary URLs and methods (0.778125ms)
✔ proxy bounds per-IP/global requests, declared and streamed bodies, and does not echo tokens (23.350208ms)
✔ Access config restricts one GitHub identity, one allow policy and thirty-day session (3.981292ms)
✔ admin patch touches only credential origin and rpId; registration template contains placeholders (2.159291ms)
✔ deployment is bootstrap-first and unchanged second invocation is a no-op (0.939333ms)
ℹ tests 7
ℹ suites 0
ℹ pass 7
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 112.863125

 RUN  v5.1.2 <PATCHED_CLONE>

 ✓ test/pr.test.js (93 tests) 214ms
 ✓ test/contract-gate-enrolment.test.js (9 tests) 411ms
 ✓ test/grant-job-workflow.test.js (38 tests | 1 skipped) 57ms
(node:94661) ExperimentalWarning: SQLite is an experimental feature and might change at any time
(Use `node --trace-warnings ...` to show where the warning was created)
 ✓ test/computer.test.js (39 tests) 49ms
 ✓ test/proof-gate.test.js (62 tests) 43ms
 ✓ test/grant-flow.test.js (59 tests) 292ms
 ✓ test/recipe.test.js (33 tests) 715ms
   ✓ REQ-CONT-01 SSH lifecycle and credentials (29)
     ✓ serializes concurrent host-key additions/removals without losing unrelated entries 576ms
 ✓ test/token.test.js (60 tests) 190ms
 ✓ test/keith-claude-agent.test.js (44 tests) 20ms
 ✓ test/privacy.test.js (39 tests) 7871ms
   ✓ scan-text (3)
     ✓ flags a secret from stdin through the real executable and never prints it 369ms
   ✓ scan-staged (6)
     ✓ scans the commit message file for terms and secrets 383ms
   ✓ scan-history (4)
     ✓ finds terms in commit messages, author identities and on other branches 349ms
   ✓ install-hook (4)
     ✓ installs executable pre-commit and commit-msg hooks that block and allow 1329ms
     ✓ hook fails closed when sdlc is not on PATH 344ms
   ✓ sdlc pr refuses before anything is pushed or sent (5)
     ✓ refuses a private term in the PR title; no push, no PR created 308ms
     ✓ refuses a private term in the PR body template 318ms
     ✓ refuses a secret or term in a commit that would be pushed 457ms
     ✓ proceeds to push and PR creation when everything is clean 302ms
 ✓ test/grant-page.test.js (30 tests) 179ms
 ✓ test/cloudflare-access-setup.test.js (25 tests) 24ms
 ✓ test/proof-replay-security-fixes.test.js (11 tests) 18ms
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

 ✓ test/relay.test.js (29 tests) 61ms
 ✓ test/setup-repo.test.js (45 tests) 97ms
 ✓ test/sdlc-config.test.js (47 tests) 99ms
 ✓ test/keith-computer-spec.test.js (70 tests) 20ms
 ✓ test/grant-s3.test.js (88 tests) 564ms
 ✓ test/keith-auth-guard.test.js (12 tests) 11ms
 ✓ test/keith-computer-lib.test.js (27 tests) 20ms
 ✓ test/pr-threads.test.js (60 tests) 65ms
 ✓ test/ci.test.js (75 tests) 14139ms
   ✓ REQ-CI-05, REQ-TOOLS-02 AC-2: S0 gate (30)
     ✓ fails missing protected paths at the base commit 326ms
     ✓ fails empty protected paths at the base commit 324ms
     ✓ fails invalid protected paths at the base commit 313ms
     ✓ flags a PR that changes a protected path 332ms
     ✓ trusts the base list: a PR cannot unprotect itself by editing the list or deleting entries 358ms
     ✓ treats a rename away from a protected path as a protected change 428ms
   ✓ REQ-TOOLS-05 secrets-only privacy check in the gate (7)
     ✓ trusts a checkout owned by another user (git dubious ownership in the container) 546ms
   ✓ JAM-355 attestation in the gate (9)
     ✓ host-made PR (author is the human, no attestation) fails the gate 307ms
     ✓ app-authored PR with only the literal marker (forgeable v1) fails 315ms
     ✓ tampered signature and garbage blocks fail without echoing input 309ms
 ✓ test/proof-layout.test.js (45 tests) 11ms
 ✓ test/s3-grant-valid.test.js (22 tests) 106ms
 ✓ test/pr98-security-review.test.js (15 tests) 34ms
 ✓ test/cp6-detect.test.js (32 tests) 8ms
 ✓ test/authtest-computer.test.js (24 tests) 14ms
 ✓ test/worker.test.js (30 tests) 1523ms
   ✓ records real exit zero and message receipt from a stub Orca executable for Keith 780ms
   ✓ streams actual stub Docker process, never a host agent executable 308ms
 ✓ test/proof-run.test.js (25 tests) 22ms
 ✓ test/proof-replay-binding.test.js (6 tests) 23ms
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
 ✓ test/pr-open-ticket-conventions.test.js (12 tests) 1151ms
   ✓ sdlc pr open end-to-end ticket conventions (6)
     ✓ renames non-sdlc branch, amends missing Ticket trailer without touching staged files, and satisfies resolveTrustedTicket 322ms
 ✓ test/proof-security.test.js (30 tests) 16ms
 ✓ test/round3-review-fixes.test.js (5 tests) 225ms
 ✓ test/publish-pr-artifacts.test.js (38 tests) 8723ms
   ✓ JAM-355 PR artifact publisher (28)
     ✓ publishes one artifact bound to the head commit with attachments, exit 0 335ms
     ✓ attaches supported .png media without treating bytes as report markup 306ms
     ✓ attaches supported .webp media without treating bytes as report markup 302ms
     ✓ attaches supported .mp4 media without treating bytes as report markup 302ms
     ✓ attaches supported .mov media without treating bytes as report markup 301ms
     ✓ attaches supported .webm media without treating bytes as report markup 309ms
     ✓ attaches supported .PNG media without treating bytes as report markup 313ms
     ✓ omits machine JSON and all unsupported attachments while preserving unfenced summary and one proof 394ms
     ✓ publish failure is exit 1 and prints no proof content 361ms
     ✓ summary-*.md is inlined as real Markdown above the fenced sections (6)
       ✓ puts the unfenced summary at the top and keeps other files fenced 370ms
       ✓ a summary-looking file with raw HTML or images stays fenced 334ms
       ✓ keeps details/summary tags and fenced raw output (even with < inside) as real markdown 409ms
       ✓ other HTML outside fences, or an unclosed fence, keeps the file fenced 318ms
   ✓ REQ-PROOF-8 per-requirement artifacts (10)
     ✓ publishes a separate named artifact per requirement, generated from the record 396ms
     ✓ each artifact has the 7-part layout with the trusted replay link and a head permalink 365ms
     ✓ without a replay URL the artifact says PENDING instead of inventing a link 406ms
     ✓ hand-written Markdown never becomes a requirement artifact; media attach to their artifact 397ms
     ✓ deletes the stale legacy single artifact once per-requirement artifacts exist 382ms
     ✓ does not use the fenced sdlc-proofs layout for records 367ms
 ✓ test/keith-restart-fixes.test.js (38 tests) 19ms
 ✓ test/attest.test.js (16 tests) 17ms
 ✓ test/check.test.js (18 tests) 2387ms
   ✓ sdlc check smoke test with real five tools (1)
     ✓ runs all five real tools and reports violations against an empty baseline 2371ms
 ✓ test/recheck-concurrency.test.js (49 tests) 19ms
 ✓ test/proof-replay-pass3.test.js (5 tests) 10ms
 ✓ test/start-agent.test.js (31 tests) 28ms
 ✓ test/proof-replay-pass2.test.js (6 tests) 72ms
 ✓ test/proof-replay-runner.test.js (12 tests) 50ms
 ✓ test/pr-shepherd-spec.test.js (16 tests) 20ms
 ✓ test/merge-pr.test.js (15 tests) 511ms
   ✓ merge-pr (15)
     ✓ wired through bin/merge-pr.sh with a fake gh on PATH (CLEAN) 494ms
 ✓ test/cli.test.js (113 tests) 100ms
 ✓ test/simplified-contract-binding.test.js (5 tests) 202ms
 ✓ test/cp2b-grant-valid.test.js (15 tests) 160ms
 ✓ test/contract-binding.test.js (5 tests) 30ms
 ✓ test/proof-replay-verify.test.js (15 tests) 6ms
 ✓ test/round4-review-fixes.test.js (2 tests) 380ms
   ✓ round-4 review fixes (2)
     ✓ MUST-1, MUST-2, NICE-3: dotted repo, sign() re-check, Linear link href/rel, XSS escaping, and apply on PR 98 HEAD 366ms
 ✓ test/pr-body.test.js (66 tests) 13ms
 ✓ test/grant-valid.test.js (29 tests) 65ms
 ✓ test/proofs-activation.test.js (14 tests | 2 skipped) 488ms
 ✓ test/grant-page-relay.test.js (12 tests) 34ms
 ✓ test/push-from-container.test.js (18 tests) 23ms
 ✓ test/coderabbit-tag.test.js (12 tests) 26ms
 ✓ test/contract-gate.test.js (9 tests) 18ms
 ✓ test/proof-scope.test.js (52 tests) 10ms
 ✓ test/skills.test.js (9 tests) 997ms
   ✓ REQ-SKILLS-03 bin/sync-main.sh (1)
     ✓ fast-forwards, runs link --repair, always exits 1, and records failures 917ms
 ✓ test/keith-auth-tmpfs.test.js (9 tests) 6ms
 ✓ test/coderabbit.test.js (18 tests) 4504ms
   ✓ coderabbit-drip.sh (7)
     ✓ posts on the OLDEST PR without a review on head, one only, and always exits non-zero 459ms
     ✓ throttles when a request is newer than 55 minutes, posts at 56 489ms
     ✓ --dry-run prints would-post and posts nothing 328ms
 ✓ test/proof-replay-isolation.test.js (16 tests) 11ms
 ✓ test/relay-wrangler-cwd.test.js (7 tests | 1 skipped) 18ms
 ✓ test/keith-observer-context.test.js (11 tests) 13ms
 ✓ test/s3b-trigger.test.js (12 tests) 82ms
 ✓ test/proof-layout-patch.test.js (7 tests) 1888ms
   ✓ patches/proof-layout/gate.patch against a patched tree (7)
     ✓ fails a permalink whose line range is past the file at head, or file absent 313ms
     ✓ fails a record for another head, and a foreign-repo or non-head link in the PR body 354ms
 ✓ test/proof-replay-ticket-trailer.test.js (4 tests) 40ms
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

stdout | test/relay-golive.test.js > PKCS#1 and PKCS#8 App keys > end to end through handleRequest with a PKCS#1 secret > mints the app JWT, posts the comment, and never leaks the key
{"event":"grant_relayed","entries":["JamesMillerBlog/agent-tools#7"],"results":["JamesMillerBlog/agent-tools#7:posted"]}

 ✓ test/relay-golive.test.js (9 tests | 1 skipped) 32ms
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

 ✓ test/relay-github.test.js (15 tests) 115ms
 ✓ test/proof-contract-writer.test.js (3 tests) 13ms
 ✓ test/grant-page-presentation.test.js (8 tests) 10ms
 ✓ test/proof-replay-event.test.js (8 tests) 4ms
 ✓ test/keith-profile-scan.test.js (7 tests) 13ms
 ✓ test/mergefix-grant-valid.test.js (10 tests) 180ms
 ✓ test/computer-bridge-supervise.test.js (10 tests) 11ms
 ✓ test/keith-relay-optional.test.js (29 tests) 12ms
 ✓ test/contract-flow.test.js (5 tests) 31ms
 ✓ test/cloudflare-access-check.test.js (6 tests) 23ms
 ✓ test/proof-baseline.test.js (12 tests) 8ms
 ✓ test/skill.test.js (6 tests) 4ms
 ✓ test/pr-ready-app.test.js (9 tests) 213ms
 ✓ test/ts-gate-s2.test.js (3 tests) 366ms
 ✓ test/s3-verify-run.test.js (5 tests) 50ms
 ✓ test/proof-replay-patch.test.js (5 tests) 25ms
 ✓ test/proof-summary-report.test.js (9 tests) 7ms
 ✓ test/proof-contract.test.js (17 tests) 15ms
 ✓ test/remove-mergify.test.js (4 tests) 51ms
 ✓ test/s3d-blog-grant-valid-extract.test.js (6 tests) 45ms
 ✓ test/contract-relay-page.test.js (2 tests) 12ms
 ✓ test/image-bump-7e17860.test.js (3 tests | 2 skipped) 2ms
 ✓ test/s3d-grant-valid-extract.test.js (6 tests) 32ms
 ✓ test/computer-repos.test.js (10 tests) 7ms
 ✓ test/grant-comment.test.js (11 tests) 5ms
 ✓ test/retire-containment.test.js (1 test) 3ms
 ✓ test/refresh-watch.test.js (5 tests) 6ms
 ✓ test/lockfile-policy.test.js (8 tests) 4ms
 ✓ test/skeleton.test.js (2 tests) 63ms
 ✓ test/proof-scope-git.test.js (4 tests) 335ms

 Test Files  98 passed (98)
      Tests  2103 passed | 73 expected fail | 7 skipped (2183)
   Start at  10:12:00
   Duration  30.84s (tests 94%, import 4%, transform 2%)

    Isolate  98 workers spawned · ~71ms startup each (spawn + environment, per file)
             at least ~3.41s faster with isolate: false — reuses workers across files instead of one per file
EXIT_CODE=0
