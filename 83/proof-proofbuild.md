# JAM-359 machine requirement proofs build

## Current status

Implementation committed as `a85de238615e4379e82af1e03c71fa7279464c0d` on reviewed main `d7181b6378486fec1c7630c9ac7daaec1a300ae8`; never merged. Source committed BEFORE recording because records bind current source head and cannot be committed into the head they name. Proof artifacts stay outside source and publish through app-owned artifact branch.

## Scope
Implementation worktree only; never merged. Protected gate wiring and its LANDED test promotion must land atomically via an admin patch. REQ-PROOF-7 file-scope authorization is not implemented.

## Executed evidence

| Command/check | Actual exit code | Result |
| --- | --- | --- |
| `npm ci` | 0 | Dependencies installed; `/tmp/proofs-build-npm-ci.log`. |
| `docker info --format '{{.ServerVersion}}'` | 0 | Docker 28.1.1 available. |
| `npx vitest run test/proof-run.test.js` (first attempt) | 1 | 16 passed, 1 failed: output duplicated in expected/actual exceeded signed-record budget. Recorder now also bounds total record size; rerun must establish fix. |
| `git diff --check` (initial implementation) | 0 | No whitespace errors. |
| `sdlc recipe create mac-docker --json` (fresh demo; exact main image digest selected from `5e6d0bbcf621af37ad2ee9e88a0eedcda71b971c:image.lock`) | 0 | Fresh authenticated recipe created; no context provisioned or signed demo executed. |
| `node /tmp/build-proofs-admin-patch.mjs` (initial CI/test patch generation) | 0 | Generated inert protected CI/test patch. |
| `node /tmp/build-proofs-admin-patch.mjs` (expanded patch first attempt) | 1 | Generator regex accidentally double-escaped whitespace; corrected temporary generator. |
| `node /tmp/build-proofs-admin-patch.mjs` (expanded patch retry) | 0 | Generated inert CI/workflow/recipe and atomic LANDED-test patch. Not applied or validated. |
| `npx vitest run test/proof-run.test.js test/proof-security.test.js` | 1 | 45 passed, 1 failed. Recorder acceptance now 17/17 PASS. New renderer negative control fails: numeric entities are escaped again because hash escaping runs after entity insertion. `/tmp/proofs-build-core.log`. |
| `sdlc recipe destroy mac-docker --json` (`ORCA_VM_INSTANCE_ID=proofs-build-demo`) | 0 | Fresh demo container removed; `/tmp/proofs-build-destroy.json`. |

Primary LSP diagnostics checked nine changed runtime modules with zero errors; tool returned clean (not a shell exit code).

## Demo boundary

DEMO-ONLY: trusted context provisioned by the coordinator-approved demo step; production enrollment activates only via the admin patch.
Coordinator approved verbatim requirement text and image digest from reviewed main commit `5e6d0bbcf621af37ad2ee9e88a0eedcda71b971c`, fresh recipe tmpfs context mode 0400, no secrets in context, and no production trust for demo records. Demo executed at final head `322fb062ede918e05c8cd84a6ce4ac9d30c0dc21` (see Final run). No missing result is represented as passing.

## Historical stop condition (initial dispatch; resumed with authorization)

Stopped under dispatch limit after two failed validation executions. Current failing assertion: `test/proof-security.test.js:100` expects `&#124;`, receives `&&#35;124;`. `src/lib/proof-summary.js:escapeProof` escapes `#` after creating numeric entities. No fix/retry performed after stop. Partial implementation remains uncommitted in assigned worktree. No PR, head publication, full `npx vitest run`, LANDED admin-patch test run, attestation, signed REQ-CONT-01 demo, or merge-readiness proof exists. No production rollout claimed. REQ-PROOF-7 remains unimplemented.

Admin handoff: `patches/proofs/README.md`, `patches/proofs/gate.patch`, `patches/proofs/gate.yml.txt`. README records five-line rationale and explicit remaining production baseline retrieval/private transport/historical receipt limitations.

## Authorized resume

Coordinator authorized a new repair/validation step. Fetched and rebased uncommitted work onto reviewed main `d7181b6378486fec1c7630c9ac7daaec1a300ae8`; PR 80 admin-protected-paths failure, if present on main, must remain unchanged. Renderer replaced with a single raw-character regex/function mapping; targeted entity-hash regression added.

| Command/check | Actual exit code | Result |
| --- | --- | --- |
| `git fetch origin main` | 0 | Main moved from `5e6d0bb` to `d7181b6`. |
| explicit-path `git stash push -u`, `git rebase origin/main`, `git stash pop` | 0 | Uncommitted implementation restored; unrelated `.pi/` state excluded. |
| `node --check src/lib/proof-summary.js` | 0 | Single-pass renderer syntax valid. |
| `node --check src/lib/proof-runtime.js` | 0 | Runtime syntax valid. |
| `npx vitest run test/proof-run.test.js test/proof-security.test.js test/proof-gate.test.js` | 0 | 49 passed; 30 expected-red locked gate cases remain pending admin patch. `/tmp/proofs-build-focused-resume.log`. |
| `npx vitest run` (resume first full run) | 1 | 1277 passed, 101 expected-red, 2 skipped; own help golden drift plus known main `test/ci.test.js` admin protected-paths patch failure. Updated only help golden; known main failure left unchanged. `/tmp/proofs-build-full-resume.log`. |
| `node /tmp/build-proofs-admin-patch.mjs` (rebased current-tree regeneration) | 0 | Patch includes atomic ordinary LANDED acceptance assertions. |
| `git apply --check patches/proofs/gate.patch` | 0 | Current rebased source accepts inert admin patch. |
| `kill -TERM 30200` (own Pi TypeScript child only, parent 29417) | 0 | Restarted corrupted incremental LSP document; disk had no duplicate functions or labels. Fresh targeted primary/full diagnostics clean; syntax checks remained exit 0. |
| `npx vitest run` (resume final full run) | 1 | 1290 passed, 101 expected-red, 2 skipped; ONLY unchanged known main admin protected-paths patch assertion fails at `test/ci.test.js:370`. Help golden repaired. `/tmp/proofs-build-full-final.log`. No CI main-failure excuse exists. |
| `bash /tmp/proofs-landed-validate.sh` (first LANDED attempt) | 1 | Copy, apply-check, apply, and actual landed-file assertions each exit 0; ordinary proof tests 89 pass/2 fail exposed multiline Proofs parser. Fixed parser with direct multi-entry/duplicate regression; no locked live changes. |
| `bash /tmp/proofs-landed-validate.sh` (LANDED retry) | 0 | Regeneration, scratch copy, dependency link, apply-check, apply, landed-file assertions, ordinary proof acceptance, workflow contract EACH exit 0. Ordinary acceptance: 91/91 pass, no expected-red; workflow contract: 1 pass/74 out-of-scope skips. `/tmp/proofs-build-landed-retry-steps.log`, `/tmp/proofs-build-landed-focused.log`, `/tmp/proofs-build-landed-workflow.log`. |
| `npx vitest run test/proof-security.test.js -t 'renderer single-pass entity regression'` | 0 | Exact entity-hash regression 1 pass; 29 unrelated skips. `/tmp/proofs-build-renderer-final.log`. |
| Initial stage/check/commit attempt | 2 | `git diff --cached --check` flagged intentionally space-prefixed empty unified-patch context lines; commit did not run. |
| `node /tmp/build-proofs-admin-patch.mjs && git apply --check patches/proofs/gate.patch && node /tmp/compare-admin-patch-output.mjs && git add patches/proofs/gate.patch && git diff --cached --check` | 0 | Removed space prefixes only from empty patch context; all SIX resulting admin files byte-identical to tested LANDED copy; no runtime/test change or whitespace bypass. |
| `git commit -m 'feat(proofs): record signed requirement checks and stage replay gate (JAM-359)'` (retry) | 0 | Local implementation head `a85de238615e4379e82af1e03c71fa7279464c0d`; no locked live paths changed. |

Read-only CI Run API evidence (tool success, not shell exit): queried `/repos/JamesMillerBlog/agent-tools/actions/runs?branch=main&head_sha=d7181b6378486fec1c7630c9ac7daaec1a300ae8&status=failure&per_page=100`; response `total_count: 0`, empty workflow runs. No completed failing CI run exists at that main SHA in this response, so no main-failure excuse is asserted. The general main run list contains successful/skipped grant recheck runs, not test-failure proof.

## Limits

Existing container signing key is agent-readable. Signatures detect subsequent edits but cannot establish machine-only execution origin; trusted isolated CI replay remains mandatory. Recording PASS and signature verification do not imply replay PASS. Production enrollment, rebuilt image digest and protected workflow deployment require admin activation.

## Final run (head 322fb062ede918e05c8cd84a6ce4ac9d30c0dc21, rebased on main d7181b6)

Supersedes the stale "Current status" and "Historical stop condition" sections above. Steps listed with actual exit codes.

| Command/check | Actual exit code | Result |
| --- | --- | --- |
| `git fetch origin`; `git log HEAD..origin/main` | 0 | Branch already contains origin/main `d7181b6`; nothing to rebase. |
| `npx vitest run test/proof-security.test.js test/proof-baseline.test.js test/pr.test.js` (first) | 1 | 133 pass, 1 fail: new legacy-containment test read the first PATCH body (placeholder, no proofs). Test now reads the last body. |
| same focused run (after test fix) | 0 | 134/134 pass. |
| `npx vitest run -t 'renderer single-pass entity regression'` (test/proof-security.test.js) | 0 | Exact entity-hash regression passes; `escapeProof("&#124;")` is `&amp;&#35;124;` and raw `\|` is `&#124;`. |
| `npx vitest run` (live tree) | 1 | 1291 pass, 101 expected-red, 2 skipped; ONLY known main failure `test/ci.test.js` "admin protected-paths patch" (PR 80), untouched. |
| LANDED scratch copy `/tmp/landed` + `git apply --check`/`git apply patches/proofs/gate.patch` + `npx vitest run` (first) | 1 | Apply exit 0. 4 failures: PR 80 known one plus 3 real patch gaps (`test/requires.test.js` x2 not isolated from proof checks; `test/grant-job-workflow.test.js` live-PR step moved to `bin/proof-live-event.mjs`). |
| patch generator updated (isolate proof checks in requires.test.js; point grant-job test at `bin/proof-live-event.mjs`); LANDED re-run (twice; first left a syntax slip) | 1, 1 | Second: 1321 pass, 71 expected-red (was 101: 30 gate cases promoted), 2 skipped; ONLY PR 80 known failure. `/tmp/landed-vitest.log`. |
| landed-file assertions (`grep`) | 0 | proof-gate.test.js has 0 `it.fails`/`SPEC RED`; ci.js wired; gate.yml uses proof-live-event; recipe provisions; self-gate has `actions: read`. |
| `git commit` | 0 | `322fb06`. |
| `sdlc recipe destroy` (old demo container, own instance) | 0 | Stale-head demo container removed; fresh one created below. |
| `node /tmp/run-proof-build-demo.mjs` (fresh `sdlc recipe create mac-docker`, DEMO-ONLY context tmpfs 0400, `npm ci --ignore-scripts`, seven `sdlc proof run/verify/summary`) | 0 | All 7 records PASS, signatures verified, DEMO-ONLY labelled; REQ-CONT-01 command `npx vitest run test/start-agent.test.js`. Records bind head `322fb06`. `/tmp/proofs-build-demo-run2.log`, `/tmp/proofs-build-demo-manifest.json`. |
| `gh api .../actions/runs?branch=main&head_sha=d7181b6...&status=failure` (read-only) | 0 | `total_count: 0`: no failing main CI run at that SHA, so no main-failure excuse. Branch-wide main list has one failure: "SDLC human merge grant" at `d7d981c` (grant job, not a test failure); not used as baseline evidence. |

Replay is PENDING: recording PASS and signature verification are not trusted CI replay. Demo records are DEMO-ONLY and carry no production trust. REQ-PROOF-7 not implemented. Known remaining failure on main and in LANDED tree: PR 80 `admin protected-paths patch`.

## Republish at rebased head cf2a58b45805f88d9785e4fe4a2d3322b6474dbf (base a09413d)

First publish failed: the artifact publisher rejected the `.json` records (`...json is not a supported file type (supported: png, jpg, jpeg, gif, webp, svg, mp4, mov, webm)`, then `gh pr-artifact publish failed`, exit 1, run 50809250025). Main then moved twice (`d24b691`, `a09413d` including the REQ-PROOF-7 scope spec), so earlier records named stale heads and the PR conflicted (CI did not run). Changes: (1) rebased onto `a09413d`; one conflict in `test/proof-gate.test.js` resolved by taking main's version and keeping only this PR's REQ-PROOF-2 promotion; (2) `src/commands/pr.js` now deletes this PR's earlier `sdlc-proofs/<PR>/` files that a re-run no longer supplies (otherwise the old `.json` files kept failing the publisher), with a regression test; (3) admin patch regenerated: REQ-PROOF-7 stays expected-red (not implemented). Results: live tree `npx vitest run` exit 0 (1400 pass, 73 expected-red, 2 skipped); LANDED scratch copy with the patch applied exit 0 (1430 pass, 43 expected-red, 2 skipped); fresh recipe container DEMO-ONLY demo at `cf2a58b`, 33 steps every exit 0, 7 of 7 records PASS with verified signatures. Replay remains PENDING; DEMO-ONLY records carry no production trust.

| REQ | Record id | Recording | Signature | Replay |
| --- | --- | --- | --- | --- |
| REQ-CONT-01 | `5c16c93faddcff92...` | PASS | verified | PENDING |
| REQ-PROOF-1 | `b0dc59773a68e33d...` | PASS | verified | PENDING |
| REQ-PROOF-2 | `a8d8c80989e38cb3...` | PASS | verified | PENDING |
| REQ-PROOF-3 | `41271848ee9d8d5b...` | PASS | verified | PENDING |
| REQ-PROOF-4 | `406e30020a452a35...` | PASS | verified | PENDING |
| REQ-PROOF-5 | `b5cbbde9b385ca16...` | PASS | verified | PENDING |
| REQ-PROOF-6 | `2d4e903072b3a368...` | PASS | verified | PENDING |
