
 RUN  v5.1.2 /private/tmp/jam365-patched-RtxABq/repo

 ✓ test/pr.test.js (93 tests) 259ms
 ✓ test/grant-flow.test.js (59 tests) 496ms
 ✓ test/proof-gate.test.js (62 tests) 71ms
(node:16524) ExperimentalWarning: SQLite is an experimental feature and might change at any time
(Use `node --trace-warnings ...` to show where the warning was created)
 ✓ test/computer.test.js (39 tests) 183ms
 ✓ test/recipe.test.js (33 tests) 1148ms
   ✓ REQ-CONT-01 SSH lifecycle and credentials (29)
     ✓ serializes concurrent host-key additions/removals without losing unrelated entries 707ms
 ✓ test/token.test.js (60 tests) 720ms
 ✓ test/privacy.test.js (39 tests) 17379ms
   ✓ scan-text (3)
     ✓ flags a secret from stdin through the real executable and never prints it 742ms
   ✓ scan-staged (6)
     ✓ passes a clean staged change and ignores unstaged terms 537ms
     ✓ flags a term in an added line with file, line and denylist line only 516ms
     ✓ redacts file paths that contain a term 491ms
     ✓ ignores removed lines (removing a term is fine) 667ms
     ✓ scans the commit message file for terms and secrets 947ms
     ✓ flags a staged secret by file and line, never echoing it 448ms
   ✓ scan-history (4)
     ✓ passes clean history 572ms
     ✓ finds a term committed then removed, reporting commit, file and denylist line 764ms
     ✓ finds terms in commit messages, author identities and on other branches 831ms
     ✓ finds a historic secret that was later removed, and accepts a PATH argument 941ms
   ✓ install-hook (4)
     ✓ installs executable pre-commit and commit-msg hooks that block and allow 2246ms
     ✓ hook fails closed when sdlc is not on PATH 553ms
     ✓ is idempotent, refuses to clobber foreign hooks, and --force replaces 385ms
   ✓ sdlc pr refuses before anything is pushed or sent (5)
     ✓ refuses a private term in the PR title; no push, no PR created 549ms
     ✓ refuses a private term in the PR body template 589ms
     ✓ refuses a secret or term in a commit that would be pushed 875ms
     ✓ proceeds to push and PR creation when everything is clean 617ms
 ✓ test/grant-page.test.js (30 tests) 311ms
 ✓ test/cloudflare-access-setup.test.js (25 tests) 36ms
 ✓ test/proof-replay-security-fixes.test.js (11 tests) 31ms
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

 ✓ test/relay.test.js (29 tests) 108ms
 ✓ test/setup-repo.test.js (45 tests) 294ms
 ✓ test/sdlc-config.test.js (47 tests) 219ms
 ✓ test/keith-computer-spec.test.js (70 tests) 41ms
 ✓ test/grant-s3.test.js (88 tests) 1095ms
 ✓ test/keith-auth-guard.test.js (12 tests) 20ms
 ✓ test/keith-computer-lib.test.js (27 tests) 39ms
 ✓ test/pr-threads.test.js (60 tests) 170ms
 ✓ test/grant-job-workflow.test.js (28 tests | 1 skipped) 34ms
 ✓ test/ci.test.js (75 tests) 31389ms
   ✓ REQ-CI-05, REQ-TOOLS-02 AC-2: S0 gate (30)
     ✓ registers real ci run(args, ctx), accepts marker, parses paths, writes summary 663ms
     ✓ fails missing/malformed marker "" 450ms
     ✓ fails missing/malformed marker null 344ms
     ✓ fails missing/malformed marker "<!-- sdlc:pr v2 -->" 480ms
     ✓ fails missing/malformed marker "<!--sdlc:pr v1-->" 575ms
     ✓ fails PR 52 (marker plus three empty sections) naming each section 597ms
     ✓ passes reopened pull_request event on unchanged head with existing attestation 697ms
     ✓ passes a good body and reports pr-body pass 620ms
     ✓ fails marker only 543ms
     ✓ fails placeholders 595ms
     ✓ fails no Verification 649ms
     ✓ fails CRLF empty 642ms
     ✓ skips tests when the body check fails 620ms
     ✓ accepts duplicate exact markers without interpreting shell data in body 645ms
     ✓ fails closed on no-pr PR event 315ms
     ✓ fails missing protected paths at the base commit 866ms
     ✓ fails empty protected paths at the base commit 928ms
     ✓ fails invalid protected paths at the base commit 831ms
     ✓ flags a PR that changes a protected path 1211ms
     ✓ trusts the base list: a PR cannot unprotect itself by editing the list or deleting entries 688ms
     ✓ treats a rename away from a protected path as a protected change 862ms
     ✓ runs trusted shell syntax/quoting with caller cwd and keeps stdout JSON-only 456ms
     ✓ fails test command exit 7 509ms
     ✓ fails test command kill -TERM $$ 486ms
     ✓ fails closed on summary write error 420ms
     ✓ works outside Actions when summary path is absent 562ms
     ✓ renders human diagnostics and usage exit 2 401ms
   ✓ REQ-TOOLS-05 secrets-only privacy check in the gate (7)
     ✓ passes a clean PR without any denylist configured 517ms
     ✓ fails on a secret in the PR title without echoing it 504ms
     ✓ fails on a secret in the PR body without echoing it 490ms
     ✓ fails on a secret in a commit message 537ms
     ✓ fails closed when gitleaks is missing 389ms
     ✓ trusts a checkout owned by another user (git dubious ownership in the container) 946ms
     ✓ fails closed on unreadable history (bad SHAs) 312ms
   ✓ JAM-355 attestation in the gate (9)
     ✓ passes a container-made App PR attested at the current head 360ms
     ✓ host-made PR (author is the human, no attestation) fails the gate 512ms
     ✓ app-authored PR with only the literal marker (forgeable v1) fails 509ms
     ✓ attestation for another head fails (replay after a new push) 329ms
     ✓ certificate from an untrusted CA fails 331ms
     ✓ certificate for another repository fails 387ms
     ✓ expired certificate fails against the trusted PR update time 405ms
     ✓ tampered signature and garbage blocks fail without echoing input 620ms
 ✓ test/proof-layout.test.js (45 tests) 12ms
 ✓ test/s3-grant-valid.test.js (22 tests) 175ms
 ✓ test/pr98-security-review.test.js (15 tests) 55ms
 ✓ test/cp6-detect.test.js (32 tests) 13ms
 ✓ test/authtest-computer.test.js (24 tests) 25ms
 ✓ test/worker.test.js (30 tests) 2099ms
   ✓ records real exit zero and message receipt from a stub Orca executable for Keith 1049ms
   ✓ streams actual stub Docker process, never a host agent executable 509ms
   ✓ serializes concurrent journal appends without interleaved records 301ms
 ✓ test/proof-run.test.js (25 tests) 44ms
 ✓ test/proof-replay-binding.test.js (6 tests) 68ms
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
 ✓ test/publish-pr-artifacts.test.js (38 tests) 12423ms
   ✓ JAM-355 PR artifact publisher (28)
     ✓ publishes one artifact bound to the head commit with attachments, exit 0 501ms
     ✓ attaches supported .png media without treating bytes as report markup 431ms
     ✓ attaches supported .jpg media without treating bytes as report markup 380ms
     ✓ attaches supported .jpeg media without treating bytes as report markup 416ms
     ✓ attaches supported .gif media without treating bytes as report markup 445ms
     ✓ attaches supported .webp media without treating bytes as report markup 407ms
     ✓ attaches supported .svg media without treating bytes as report markup 391ms
     ✓ attaches supported .mp4 media without treating bytes as report markup 396ms
     ✓ attaches supported .mov media without treating bytes as report markup 383ms
     ✓ attaches supported .webm media without treating bytes as report markup 383ms
     ✓ attaches supported .PNG media without treating bytes as report markup 378ms
     ✓ omits machine JSON and all unsupported attachments while preserving unfenced summary and one proof 591ms
     ✓ publish failure is exit 1 and prints no proof content 444ms
     ✓ summary-*.md is inlined as real Markdown above the fenced sections (6)
       ✓ puts the unfenced summary at the top and keeps other files fenced 402ms
       ✓ a summary-looking file with raw HTML or images stays fenced 412ms
       ✓ keeps details/summary tags and fenced raw output (even with < inside) as real markdown 424ms
       ✓ other HTML outside fences, or an unclosed fence, keeps the file fenced 433ms
       ✓ no summary file leaves the report exactly as before 515ms
   ✓ REQ-PROOF-8 per-requirement artifacts (10)
     ✓ publishes a separate named artifact per requirement, generated from the record 619ms
     ✓ each artifact has the 7-part layout with the trusted replay link and a head permalink 596ms
     ✓ without a replay URL the artifact says PENDING instead of inventing a link 631ms
     ✓ hand-written Markdown never becomes a requirement artifact; media attach to their artifact 711ms
     ✓ deletes the stale legacy single artifact once per-requirement artifacts exist 506ms
     ✓ does not use the fenced sdlc-proofs layout for records 542ms
 ✓ test/proof-security.test.js (30 tests) 33ms
Switched to a new branch 'sdlc/JAM-359/conflict-body'
fatal: ambiguous argument 'origin/main': unknown revision or path not in the working tree.
Use '--' to separate paths from revisions, like this:
'git <command> [<revision>...] -- [<file>...]'
 ✓ test/pr-open-ticket-conventions.test.js (12 tests) 3198ms
   ✓ sdlc pr open end-to-end ticket conventions (6)
     ✓ renames non-sdlc branch, amends missing Ticket trailer without touching staged files, and satisfies resolveTrustedTicket 920ms
     ✓ keeps HEAD SHA unchanged when final-paragraph Ticket trailer is already present 456ms
     ✓ fails closed on mismatched commit trailer ticket without pushing 305ms
     ✓ fails closed on branch with a different ticket without renaming or pushing 616ms
     ✓ fails closed when existing PR body already has a conflicting Ticket: line 622ms
 ✓ test/keith-restart-fixes.test.js (38 tests) 69ms
 ✓ test/round3-review-fixes.test.js (5 tests) 4332ms
   ✓ round-3 review fixes (5)
     ✓ MUST-1,2,3 & NICE-3: executes patched grant-page-src/grant.js against fake API for every attack and valid path 4204ms
 ✓ test/attest.test.js (16 tests) 29ms
 ✓ test/recheck-concurrency.test.js (49 tests) 25ms
 ✓ test/check.test.js (18 tests) 6196ms
   ✓ sdlc check smoke test with real five tools (1)
     ✓ runs all five real tools and reports violations against an empty baseline 6155ms
 ✓ test/proof-replay-pass3.test.js (5 tests) 35ms
 ✓ test/start-agent.test.js (31 tests) 54ms
 ✓ test/proof-replay-pass2.test.js (6 tests) 104ms
 ✓ test/proof-replay-runner.test.js (12 tests) 90ms
 ✓ test/pr-shepherd-spec.test.js (16 tests) 41ms
 ✓ test/merge-pr.test.js (15 tests) 847ms
   ✓ merge-pr (15)
     ✓ wired through bin/merge-pr.sh with a fake gh on PATH (CLEAN) 818ms
 ✓ test/cli.test.js (113 tests) 289ms
 ✓ test/cp2b-grant-valid.test.js (15 tests) 475ms
 ✓ test/contract-binding.test.js (5 tests) 90ms
 ✓ test/simplified-contract-binding.test.js (5 tests) 3155ms
   ✓ simplified PR 98 contract-binding (no sdlc-grant-v3) (5)
     ✓ 4. grant-page-contract-check.patch exists and passes git apply --check on a clean checkout of origin/main 3073ms
 ✓ test/proof-replay-verify.test.js (15 tests) 10ms
 ✓ test/pr-body.test.js (66 tests) 23ms
 ✓ test/round4-review-fixes.test.js (2 tests) 4605ms
   ✓ round-4 review fixes (2)
     ✓ MUST-1, MUST-2, NICE-3: dotted repo, sign() re-check, Linear link href/rel, XSS escaping, and apply on PR 98 HEAD 4581ms
 ✓ test/grant-valid.test.js (29 tests) 164ms
 ✓ test/proofs-activation.test.js (14 tests | 2 skipped) 1055ms
 ✓ test/coderabbit.test.js (18 tests) 8560ms
   ✓ pr-ready.sh (CodeRabbit never blocks) (11)
     ✓ ready when green and CodeRabbit reviewed current head 472ms
     ✓ ready immediately with no CodeRabbit review and no request 332ms
     ✓ ready when rate-limited, however recent the request 400ms
     ✓ ready with a request outstanding and no review 401ms
     ✓ review on an older head is just a note 349ms
     ✓ blocks on unresolved threads (where CodeRabbit findings land) 316ms
     ✓ CodeRabbit CHANGES_REQUESTED alone is informational 330ms
     ✓ blocks on merge conflict and on unknown mergeability 429ms
     ✓ blocks on failed and pending checks but ignores CodeRabbit checks 334ms
     ✓ limits to required checks when a ruleset names them 356ms
     ✓ usage and API errors exit 2 306ms
   ✓ coderabbit-drip.sh (7)
     ✓ posts on the OLDEST PR without a review on head, one only, and always exits non-zero 1117ms
     ✓ skips reviewed-on-head and draft PRs 787ms
     ✓ a review on an older head does not exclude the PR 654ms
     ✓ throttles when a request is newer than 55 minutes, posts at 56 1018ms
     ✓ --dry-run prints would-post and posts nothing 553ms
     ✓ keeps going and exits non-zero when a repo errors 375ms
 ✓ test/grant-page-relay.test.js (12 tests) 62ms
 ✓ test/push-from-container.test.js (18 tests) 66ms
 ✓ test/coderabbit-tag.test.js (12 tests) 51ms
 ✓ test/contract-gate.test.js (9 tests) 31ms
 ✓ test/proof-scope.test.js (52 tests) 28ms
 ✓ test/keith-auth-tmpfs.test.js (9 tests) 11ms
 ✓ test/skills.test.js (9 tests) 1987ms
   ✓ REQ-SKILLS-03 bin/sync-main.sh (1)
     ✓ fast-forwards, runs link --repair, always exits 1, and records failures 1781ms
 ✓ test/proof-replay-isolation.test.js (16 tests) 17ms
 ✓ test/keith-observer-context.test.js (11 tests) 20ms
 ✓ test/s3b-trigger.test.js (12 tests) 125ms
 ✓ test/proof-replay-ticket-trailer.test.js (4 tests) 49ms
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

 ✓ test/relay-github.test.js (15 tests) 157ms
stdout | test/relay-golive.test.js > PKCS#1 and PKCS#8 App keys > end to end through handleRequest with a PKCS#1 secret > mints the app JWT, posts the comment, and never leaks the key
{"event":"grant_relayed","entries":["JamesMillerBlog/agent-tools#7"],"results":["JamesMillerBlog/agent-tools#7:posted"]}

 ✓ test/relay-golive.test.js (9 tests | 1 skipped) 51ms
 ✓ test/proof-contract-writer.test.js (3 tests) 17ms
 ✓ test/proof-layout-patch.test.js (7 tests) 3465ms
   ✓ patches/proof-layout/gate.patch against a patched tree (7)
     ✓ applies, and a complete proof passes the proof-layout check 521ms
     ✓ fails a proof that misses a layout field (exit 1) 433ms
     ✓ fails a record with no presentation block 407ms
     ✓ fails a permalink whose line range is past the file at head, or file absent 547ms
     ✓ fails a record for another head, and a foreign-repo or non-head link in the PR body 617ms
     ✓ fails a CI link that is not the trusted replay run; accepts the trusted one 486ms
     ✓ skips when no proofs are supplied (coverage belongs to proofs-required) 451ms
 ✓ test/grant-page-presentation.test.js (8 tests) 16ms
 ✓ test/proof-replay-event.test.js (8 tests) 6ms
 ✓ test/keith-profile-scan.test.js (7 tests) 20ms
 ✓ test/computer-bridge-supervise.test.js (10 tests) 20ms
 ✓ test/mergefix-grant-valid.test.js (10 tests) 412ms
 ✓ test/keith-relay-optional.test.js (29 tests) 17ms
 ✓ test/cloudflare-access-check.test.js (6 tests) 28ms
 ✓ test/contract-flow.test.js (5 tests) 47ms
 ✓ test/skill.test.js (6 tests) 6ms
 ✓ test/proof-baseline.test.js (12 tests) 14ms
 ✓ test/pr-ready-app.test.js (9 tests) 381ms
   ✓ fixed app readiness backend (9)
     ✓ shell app mode uses Node backend without gh or jq and without reading real secrets 372ms
 ✓ test/s3-verify-run.test.js (5 tests) 98ms
 ✓ test/proof-replay-patch.test.js (5 tests) 33ms
 ✓ test/proof-summary-report.test.js (9 tests) 14ms
 ✓ test/proof-contract.test.js (17 tests) 22ms
 ✓ test/remove-mergify.test.js (4 tests) 81ms
 ✓ test/s3d-blog-grant-valid-extract.test.js (6 tests) 81ms
 ✓ test/contract-relay-page.test.js (2 tests) 22ms
Note: switching to 'd2453e475f3c5841d5b4defd3ccb4289620c935a'.

You are in 'detached HEAD' state. You can look around, make experimental
changes and commit them, and you can discard any commits you make in this
state without impacting any branches by switching back to a branch.

If you want to create a new branch to retain commits you create, you may
do so (now or later) by using -c with the switch command. Example:

  git switch -c <new-branch-name>

Or undo this operation with:

  git switch -

Turn off this advice by setting config variable advice.detachedHead to false

 ✓ test/image-bump-7e17860.test.js (3 tests | 2 skipped) 3ms
 ✓ test/s3d-grant-valid-extract.test.js (6 tests) 81ms
 ✓ test/computer-repos.test.js (10 tests) 14ms
 ✓ test/grant-comment.test.js (11 tests) 7ms
 ✓ test/proof-scope-git.test.js (4 tests) 461ms
 ✓ test/retire-containment.test.js (1 test) 4ms
Note: switching to 'd2453e475f3c5841d5b4defd3ccb4289620c935a'.

You are in 'detached HEAD' state. You can look around, make experimental
changes and commit them, and you can discard any commits you make in this
state without impacting any branches by switching back to a branch.

If you want to create a new branch to retain commits you create, you may
do so (now or later) by using -c with the switch command. Example:

  git switch -c <new-branch-name>

Or undo this operation with:

  git switch -

Turn off this advice by setting config variable advice.detachedHead to false

 ✓ test/refresh-watch.test.js (5 tests) 11ms
 ✓ test/lockfile-policy.test.js (8 tests) 8ms
 ✓ test/skeleton.test.js (2 tests) 77ms
 ✓ test/ts-gate-s2.test.js (3 tests) 4881ms
   ✓ ts-gate-s2 admin patches (JAM-366) (3)
     ✓ protected-paths patch applies cleanly before landing or matches live tree after 2941ms
     ✓ sdlc check workflow patch applies cleanly before landing or matches live tree after 1933ms

 Test Files  95 passed (95)
      Tests  2034 passed | 73 expected fail | 6 skipped (2113)
   Start at  09:05:22
   Duration  68.08s (tests 94%, import 3%, transform 2%)

    Isolate  95 workers spawned · ~128ms startup each (spawn + environment, per file)
             at least ~5.95s faster with isolate: false — reuses workers across files instead of one per file

EXIT_CODE=0
