
 RUN  v5.1.2 <repo>

 ✓ test/pr.test.js (93 tests) 273ms
 ✓ test/grant-job-workflow.test.js (38 tests | 1 skipped) 85ms
 ✓ test/keith-claude-agent.test.js (68 tests) 33ms
 ✓ test/grant-flow.test.js (59 tests) 324ms
 ✓ test/computer.test.js (39 tests) 59ms
 ✓ test/proof-gate.test.js (62 tests) 48ms
 ✓ test/contract-gate-enrolment.test.js (9 tests) 2346ms
   ✓ contract gate & grant page opt-in enrolment (JAM-359) (9)
     ✓ run-contract-gate.mjs.txt writes 'not enrolled' to GITHUB_STEP_SUMMARY and exits 0 300ms
     ✓ grant page patch: MUST-1 distinct check names, no output.summary, MUST-2 fork fail-closed, freshness, parity, sign() re-check 2000ms
 ✓ test/recipe.test.js (33 tests) 697ms
   ✓ REQ-CONT-01 SSH lifecycle and credentials (29)
     ✓ serializes concurrent host-key additions/removals without losing unrelated entries 576ms
 ✓ test/token.test.js (60 tests) 199ms
 ✓ test/privacy.test.js (39 tests) 13481ms
   ✓ scan-text (3)
     ✓ flags a secret from stdin through the real executable and never prints it 470ms
   ✓ scan-staged (6)
     ✓ passes a clean staged change and ignores unstaged terms 680ms
     ✓ flags a term in an added line with file, line and denylist line only 558ms
     ✓ redacts file paths that contain a term 477ms
     ✓ ignores removed lines (removing a term is fine) 669ms
     ✓ scans the commit message file for terms and secrets 835ms
     ✓ flags a staged secret by file and line, never echoing it 343ms
   ✓ scan-history (4)
     ✓ passes clean history 412ms
     ✓ finds a term committed then removed, reporting commit, file and denylist line 840ms
     ✓ finds terms in commit messages, author identities and on other branches 860ms
     ✓ finds a historic secret that was later removed, and accepts a PATH argument 421ms
   ✓ install-hook (4)
     ✓ installs executable pre-commit and commit-msg hooks that block and allow 1710ms
     ✓ hook fails closed when sdlc is not on PATH 391ms
   ✓ sdlc pr refuses before anything is pushed or sent (5)
     ✓ refuses a private term in the PR title; no push, no PR created 361ms
     ✓ refuses a private term in the PR body template 443ms
     ✓ refuses a secret or term in a commit that would be pushed 771ms
     ✓ proceeds to push and PR creation when everything is clean 404ms
 ✓ test/grant-page.test.js (30 tests) 240ms
 ✓ test/cloudflare-access-setup.test.js (25 tests) 32ms
 ✓ test/proof-replay-security-fixes.test.js (11 tests) 22ms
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

 ✓ test/relay.test.js (29 tests) 140ms
 ✓ test/setup-repo.test.js (45 tests) 178ms
 ✓ test/sdlc-config.test.js (47 tests) 130ms
 ✓ test/keith-computer-spec.test.js (70 tests) 30ms
 ✓ test/grant-s3.test.js (88 tests) 695ms
 ✓ test/keith-auth-guard.test.js (12 tests) 13ms
 ✓ test/keith-computer-lib.test.js (27 tests) 24ms
 ✓ test/pr-threads.test.js (60 tests) 91ms
 ✓ test/ci.test.js (75 tests) 25840ms
   ✓ REQ-CI-05, REQ-TOOLS-02 AC-2: S0 gate (30)
     ✓ registers real ci run(args, ctx), accepts marker, parses paths, writes summary 316ms
     ✓ passes a good body and reports pr-body pass 368ms
     ✓ fails marker only 417ms
     ✓ fails placeholders 341ms
     ✓ fails no Verification 337ms
     ✓ fails CRLF empty 869ms
     ✓ skips tests when the body check fails 626ms
     ✓ accepts duplicate exact markers without interpreting shell data in body 597ms
     ✓ fails closed on missing PR event 339ms
     ✓ fails closed on invalid-json PR event 313ms
     ✓ fails missing protected paths at the base commit 750ms
     ✓ fails empty protected paths at the base commit 588ms
     ✓ fails invalid protected paths at the base commit 1159ms
     ✓ flags a PR that changes a protected path 646ms
     ✓ trusts the base list: a PR cannot unprotect itself by editing the list or deleting entries 497ms
     ✓ treats a rename away from a protected path as a protected change 790ms
     ✓ runs trusted shell syntax/quoting with caller cwd and keeps stdout JSON-only 337ms
   ✓ REQ-TOOLS-05 secrets-only privacy check in the gate (7)
     ✓ passes a clean PR without any denylist configured 312ms
     ✓ fails on a secret in the PR title without echoing it 394ms
     ✓ fails on a secret in the PR body without echoing it 405ms
     ✓ fails on a secret in a commit message 526ms
     ✓ trusts a checkout owned by another user (git dubious ownership in the container) 630ms
   ✓ JAM-355 attestation in the gate (9)
     ✓ passes a container-made App PR attested at the current head 304ms
     ✓ host-made PR (author is the human, no attestation) fails the gate 580ms
     ✓ app-authored PR with only the literal marker (forgeable v1) fails 1109ms
     ✓ attestation for another head fails (replay after a new push) 1147ms
     ✓ certificate from an untrusted CA fails 1096ms
     ✓ certificate for another repository fails 558ms
     ✓ expired certificate fails against the trusted PR update time 611ms
     ✓ tampered signature and garbage blocks fail without echoing input 662ms
 ✓ test/proof-layout.test.js (45 tests) 20ms
 ✓ test/s3-grant-valid.test.js (22 tests) 267ms
 ✓ test/pr98-security-review.test.js (15 tests) 49ms
 ✓ test/cp6-detect.test.js (32 tests) 21ms
 ✓ test/authtest-computer.test.js (24 tests) 20ms
 ✓ test/worker.test.js (30 tests) 1857ms
   ✓ records real exit zero and message receipt from a stub Orca executable for Keith 941ms
   ✓ streams actual stub Docker process, never a host agent executable 421ms
 ✓ test/proof-run.test.js (25 tests) 58ms
 ✓ test/proof-replay-binding.test.js (6 tests) 47ms
 ✓ test/pr-open-ticket-conventions.test.js (12 tests) 2211ms
   ✓ sdlc pr open end-to-end ticket conventions (6)
     ✓ renames non-sdlc branch, amends missing Ticket trailer without touching staged files, and satisfies resolveTrustedTicket 785ms
     ✓ keeps HEAD SHA unchanged when final-paragraph Ticket trailer is already present 328ms
     ✓ fails closed when existing PR body already has a conflicting Ticket: line 305ms
 ✓ test/proof-security.test.js (30 tests) 21ms
 ✓ test/publish-pr-artifacts.test.js (38 tests) 14094ms
   ✓ JAM-355 PR artifact publisher (28)
     ✓ publishes one artifact bound to the head commit with attachments, exit 0 416ms
     ✓ attaches supported .png media without treating bytes as report markup 335ms
     ✓ attaches supported .jpg media without treating bytes as report markup 349ms
     ✓ attaches supported .jpeg media without treating bytes as report markup 373ms
     ✓ attaches supported .gif media without treating bytes as report markup 479ms
     ✓ attaches supported .webp media without treating bytes as report markup 498ms
     ✓ attaches supported .svg media without treating bytes as report markup 700ms
     ✓ attaches supported .mp4 media without treating bytes as report markup 540ms
     ✓ attaches supported .mov media without treating bytes as report markup 646ms
     ✓ attaches supported .webm media without treating bytes as report markup 536ms
     ✓ attaches supported .PNG media without treating bytes as report markup 494ms
     ✓ omits machine JSON and all unsupported attachments while preserving unfenced summary and one proof 751ms
     ✓ publish failure is exit 1 and prints no proof content 404ms
     ✓ summary-*.md is inlined as real Markdown above the fenced sections (6)
       ✓ puts the unfenced summary at the top and keeps other files fenced 474ms
       ✓ a summary-looking file with raw HTML or images stays fenced 438ms
       ✓ keeps details/summary tags and fenced raw output (even with < inside) as real markdown 419ms
       ✓ other HTML outside fences, or an unclosed fence, keeps the file fenced 439ms
       ✓ no summary file leaves the report exactly as before 556ms
   ✓ REQ-PROOF-8 per-requirement artifacts (10)
     ✓ publishes a separate named artifact per requirement, generated from the record 911ms
     ✓ each artifact has the 7-part layout with the trusted replay link and a head permalink 495ms
     ✓ without a replay URL the artifact says PENDING instead of inventing a link 669ms
     ✓ hand-written Markdown never becomes a requirement artifact; media attach to their artifact 513ms
     ✓ deletes the stale legacy single artifact once per-requirement artifacts exist 636ms
     ✓ does not use the fenced sdlc-proofs layout for records 800ms
 ✓ test/round3-review-fixes.test.js (5 tests) 3543ms
   ✓ round-3 review fixes (5)
     ✓ MUST-1,2,3 & NICE-3: executes patched grant-page-src/grant.js against fake API for every attack and valid path 3506ms
 ✓ test/keith-restart-fixes.test.js (38 tests) 59ms
 ✓ test/attest.test.js (16 tests) 74ms
 ✓ test/recheck-concurrency.test.js (49 tests) 43ms
 ✓ test/proof-replay-pass3.test.js (5 tests) 32ms
 ✓ test/check.test.js (18 tests) 5193ms
   ✓ sdlc check smoke test with real five tools (1)
     ✓ runs all five real tools and reports violations against an empty baseline 5162ms
 ✓ test/start-agent.test.js (31 tests) 71ms
 ✓ test/proof-replay-pass2.test.js (6 tests) 92ms
 ✓ test/proof-replay-runner.test.js (12 tests) 123ms
 ✓ test/merge-pr.test.js (15 tests) 796ms
   ✓ merge-pr (15)
     ✓ wired through bin/merge-pr.sh with a fake gh on PATH (CLEAN) 766ms
 ✓ test/pr-shepherd-spec.test.js (16 tests) 44ms
 ✓ test/cli.test.js (113 tests) 213ms
 ✓ test/cp2b-grant-valid.test.js (15 tests) 628ms
 ✓ test/contract-binding.test.js (5 tests) 73ms
 ✓ test/simplified-contract-binding.test.js (5 tests) 3678ms
   ✓ simplified PR 98 contract-binding (no sdlc-grant-v3) (5)
     ✓ 4. grant-page-contract-check.patch exists and passes git apply --check on a clean checkout of origin/main 3618ms
 ✓ test/proof-replay-verify.test.js (15 tests) 13ms
 ✓ test/round4-review-fixes.test.js (2 tests) 5639ms
   ✓ round-4 review fixes (2)
     ✓ MUST-1, MUST-2, NICE-3: dotted repo, sign() re-check, Linear link href/rel, XSS escaping, and apply on PR 98 HEAD 5562ms
 ✓ test/coderabbit.test.js (18 tests) 8445ms
   ✓ pr-ready.sh (CodeRabbit never blocks) (11)
     ✓ ready when green and CodeRabbit reviewed current head 387ms
     ✓ ready immediately with no CodeRabbit review and no request 368ms
     ✓ ready when rate-limited, however recent the request 647ms
     ✓ ready with a request outstanding and no review 451ms
     ✓ review on an older head is just a note 487ms
     ✓ blocks on unresolved threads (where CodeRabbit findings land) 354ms
     ✓ CodeRabbit CHANGES_REQUESTED alone is informational 440ms
     ✓ blocks on merge conflict and on unknown mergeability 422ms
     ✓ blocks on failed and pending checks but ignores CodeRabbit checks 362ms
     ✓ limits to required checks when a ruleset names them 314ms
   ✓ coderabbit-drip.sh (7)
     ✓ posts on the OLDEST PR without a review on head, one only, and always exits non-zero 1108ms
     ✓ skips reviewed-on-head and draft PRs 534ms
     ✓ a review on an older head does not exclude the PR 501ms
     ✓ throttles when a request is newer than 55 minutes, posts at 56 889ms
     ✓ --dry-run prints would-post and posts nothing 479ms
     ✓ keeps going and exits non-zero when a repo errors 381ms
 ✓ test/pr-body.test.js (66 tests) 28ms
 ✓ test/grant-valid.test.js (29 tests) 139ms
 ✓ test/grant-page-relay.test.js (12 tests) 47ms
 ✓ test/push-from-container.test.js (18 tests) 47ms
 ✓ test/coderabbit-tag.test.js (12 tests) 50ms
 ✓ test/proofs-activation.test.js (14 tests | 2 skipped) 859ms
 ✓ test/contract-gate.test.js (9 tests) 27ms
 ✓ test/proof-scope.test.js (52 tests) 12ms
 ✓ test/keith-auth-tmpfs.test.js (9 tests) 8ms
 ✓ test/skills.test.js (9 tests) 1708ms
   ✓ REQ-SKILLS-03 bin/sync-main.sh (1)
     ✓ fast-forwards, runs link --repair, always exits 1, and records failures 1565ms
 ✓ test/proof-replay-isolation.test.js (16 tests) 13ms
 ✓ test/keith-observer-context.test.js (11 tests) 17ms
 ✓ test/s3b-trigger.test.js (12 tests) 182ms
 ✓ test/proof-replay-ticket-trailer.test.js (4 tests) 67ms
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

 ✓ test/relay-github.test.js (15 tests) 176ms
stdout | test/relay-golive.test.js > PKCS#1 and PKCS#8 App keys > end to end through handleRequest with a PKCS#1 secret > mints the app JWT, posts the comment, and never leaks the key
{"event":"grant_relayed","entries":["JamesMillerBlog/agent-tools#7"],"results":["JamesMillerBlog/agent-tools#7:posted"]}

 ✓ test/relay-golive.test.js (9 tests | 1 skipped) 77ms
 ✓ test/proof-contract-writer.test.js (3 tests) 27ms
 ✓ test/proof-layout-patch.test.js (7 tests) 4081ms
   ✓ patches/proof-layout/gate.patch against a patched tree (7)
     ✓ applies, and a complete proof passes the proof-layout check 425ms
     ✓ fails a proof that misses a layout field (exit 1) 366ms
     ✓ fails a record with no presentation block 332ms
     ✓ fails a permalink whose line range is past the file at head, or file absent 709ms
     ✓ fails a record for another head, and a foreign-repo or non-head link in the PR body 857ms
     ✓ fails a CI link that is not the trusted replay run; accepts the trusted one 790ms
     ✓ skips when no proofs are supplied (coverage belongs to proofs-required) 600ms
 ✓ test/grant-page-presentation.test.js (8 tests) 12ms
 ✓ test/proof-replay-event.test.js (8 tests) 7ms
 ✓ test/keith-profile-scan.test.js (7 tests) 21ms
 ✓ test/computer-bridge-supervise.test.js (10 tests) 20ms
 ✓ test/mergefix-grant-valid.test.js (10 tests) 334ms
 ✓ test/keith-relay-optional.test.js (29 tests) 38ms
 ✓ test/contract-flow.test.js (5 tests) 80ms
 ✓ test/cloudflare-access-check.test.js (6 tests) 30ms
 ✓ test/proof-baseline.test.js (12 tests) 15ms
 ✓ test/skill.test.js (6 tests) 6ms
 ✓ test/pr-ready-app.test.js (9 tests) 247ms
 ✓ test/s3-verify-run.test.js (5 tests) 67ms
 ✓ test/proof-replay-patch.test.js (5 tests) 35ms
 ✓ test/proof-summary-report.test.js (9 tests) 9ms
 ✓ test/proof-contract.test.js (17 tests) 25ms
 ✓ test/remove-mergify.test.js (4 tests) 114ms
 ✓ test/s3d-blog-grant-valid-extract.test.js (6 tests) 278ms
 ✓ test/contract-relay-page.test.js (2 tests) 21ms
 ✓ test/image-bump-7e17860.test.js (3 tests | 2 skipped) 3ms
 ✓ test/s3d-grant-valid-extract.test.js (6 tests) 73ms
 ✓ test/computer-repos.test.js (10 tests) 13ms
 ✓ test/grant-comment.test.js (11 tests) 6ms
 ✓ test/proof-scope-git.test.js (4 tests) 558ms
 ✓ test/retire-containment.test.js (1 test) 7ms
 ✓ test/refresh-watch.test.js (5 tests) 9ms
 ✓ test/lockfile-policy.test.js (8 tests) 6ms
 ✓ test/skeleton.test.js (2 tests) 69ms
 ✓ test/ts-gate-s2.test.js (3 tests) 4823ms
   ✓ ts-gate-s2 admin patches (JAM-366) (3)
     ✓ protected-paths patch applies cleanly before landing or matches live tree after 2845ms
     ✓ sdlc check workflow patch applies cleanly before landing or matches live tree after 1973ms

 Test Files  97 passed (97)
      Tests  2121 passed | 73 expected fail | 6 skipped (2200)
   Start at  10:02:11
   Duration  63.18s (tests 94%, import 3%, transform 2%)

    Isolate  97 workers spawned · ~123ms startup each (spawn + environment, per file)
             at least ~5.85s faster with isolate: false — reuses workers across files instead of one per file

EXIT_CODE=0
