# JAM-358 native grant-job admin patch proof

Recorded 2026-12-21. Repo: JamesMillerBlog/agent-tools.
Branch: `JamesMillerBlog/JAM-358-grant-job`.
Current follow-up commit: `f9927986c8a1d77c7bf69f1b4e50e8f39a964ed1`.
Previous PR head / publication lease: `2ecfaee90111087b4514442a4bff3c0b708128b9`.
Delivery: `patches/grant-job/{agent-tools.patch,blog.patch,README.md}`.
Status: delivery PR https://github.com/JamesMillerBlog/agent-tools/pull/71 exists as app author; follow-up publication/re-attestation and gate/test wait pending at this snapshot. No merge or admin-bypass merge performed or authorized.

## Cause: UNPROVEN

Repair by correlation (receiving workflow identity), NOT a proven GitHub internal diagnosis. Moderate confidence that a native Actions job removes ambiguous pseudo-Actions check association; low confidence in the exact cause of Expected. Browser observation supplied by James, not independently read by this worker.

| PR | Head | Receiving suite | Receiving workflow run | Grant success run | Suite/workflow completion | Grant completion |
| --- | --- | --- | --- | --- | --- | --- |
| 57 merged | 828465216b78fcb9b38c150043a330b227884059 | 136960948438 | Tests 50686696341 | 156406623644 | Dec20 22:11:14Z | Dec20 22:17:01Z |
| 58 merged | 57fc3b4405e7d12933500d7ff495a63ca046e24e | 136967737688 | Tests 50689280564 | 156541786549 | Dec20 22:35:33Z | Dec21 04:43:42Z |
| 69 blocked | 4d16f912f1e60eeb6641fde46046d8b6616b601b | 137095729653 | pr-artifacts 50738955101 | 156612273035 | Dec21 05:56:12Z | Dec21 07:35:01Z |
| 59 blocked | 0b25832b09baf49a1041f00668bfd08aaf5f775c | 137102962408 | pr-artifacts 50741745900 | none on current head | Dec21 06:18:06Z | failure 06:19:18Z |
| 61 blocked | 458d4cc60a439336812114215dc4b605c22ca4db | 137089761582 | pr-artifacts 50736570481 | none on current head | Dec21 05:37:08Z | failure 05:38:27Z |

All receiving suites existed before their PR workflows completed. First observed grant checks were created AFTER receiving workflow completion in merged and blocked cases. Suite updated_at stays original workflow completion. Thus before/after timing does not distinguish 57/58 from 69.

Actions suite counts: PR57=4, PR58=5, PR69=5, PR59=5, PR61=5. PR58 and PR69 both contain queued nx-cloud zero-run suite. Neither suite count nor nx-cloud differentiates them.

PR58/69 successes both have app.id=15368, exact PR head_sha, external_id `grant-valid:<PR>:<head>`, default details_url `/runs/<id>`, output title `Human grant valid` and comment-derived verification summary. `filter=latest` retains each successful grant check. No distinguishing output/external-ID/latest-filter property found.

PR69 live GraphQL: mergeStateStatus BLOCKED, head statusCheckRollup SUCCESS, all required names SUCCESS (two gate runs). potentialMergeCommit=2aa1fd056fd62f1709c21610f3d37c8e12092bae; merge-commit rollup null and REST check-runs total_count=0. Commit-status API pending has statuses=[] (absence, not a named pending status). Rule-suite 5976725158 proves PR58 passed active required_status_checks under ruleset 30002657, not bypass. That ruleset requires gate, test, GitGuardian and grant-valid; grant remains integration_id=15368 and strict=false. Blog ruleset 29987160 also pins grant to 15368; existing conversation requirements remain untouched. PR59/61 currently fail grant AND gate/test, so they are not clean comparisons to PR69.

These observations came from successful structured gh_api calls, which do not expose process exit codes: observed API evidence, not fabricated shell-exit proof. A branch-protection read returned HTTP404; ruleset enforcement still exists. External search failed with HTTP402 depleted credits; no web-derived diagnosis is claimed.

Falsification: a counted synthetic grant inside pr-artifacts, or uncounted synthetic grant in Tests, falsifies suite-identity-only causation. A successful native pinned-image grant job that still leaves Expected with all other requirements met falsifies this repair. No grant-bearing experiment performed: it requires admin workflow landing and a real current-head human grant. Trivial docs-only PR without that grant cannot settle the hypothesis.

## Delivered behavior

Both patches add unconditional top-level `sdlc / grant-valid` job inside existing `pull_request` workflow (`self-gate.yml` / `sdlc.yml`). No checkout, install, needs, skip/bypass condition, or Checks API write. Existing verification functions are imported from immutable image digest `sha256:a3b02e689dc80495fd54b374eb7c20cafafa1fc18c33b068258ed3f60b4f31fe`. Admin-owned YAML contains only orchestration glue; signature verification is image-owned, not PR code.

Job reads live PR/comments, trusted default-branch public credential, and existing passkey verifier. Invalid/expired/missing grant, API/config failure, shared-head ambiguity or head change fails actual job. Review-only fallback is intentionally tightened to passkey comments.

Old synthetic workflow publisher is replaced atomically. Trusted default-branch trigger accepts grant-filtered issue_comment events, first-attempt sdlc workflow_run completion, schedule and manual dispatch. With actions:write (not checks:write), it retries only completed FAILURE/CANCELLED grant jobs on the matching PR-head pull_request run. SUCCESS IS NEVER RERUN for any trigger, including grant comments and cron: no repeated success-to-in_progress windows. Comment body is compared only by workflow expression; script never accesses it and selects only that PR. Running/legacy heads and other conclusions are skipped. Completion of rerun attempts is ignored to prevent loops. Expiry/deletion of a previously successful grant is revalidated only by the next real pull_request run (opened/synchronize/reopened/edited), not periodically; no unsigned comment expiry is parsed. No pull_request_target; pinning stays 15368.

README specifies order, atomic workflow replacement, SAME-PUSH updates to historical git-apply tests, native landed-state assertions (new tests never git-apply new patch), and throwaway app PR acceptance requiring GraphQL CLEAN plus enabled merge box after grant in BOTH repos. Actual rollout/manual acceptance remain pending; never merge.

## Follow-up requirements and real exit codes

No admin-bypass merges by anyone. Both patched caller workflows explicitly include opened/synchronize/reopened/edited. Patricia can close/reopen each granted PR on unchanged head: current signed grant stays bound to that head, and new native job reads comments live. Tests execute native verification with the existing grant on reopened, execute actual live-PR gate step with equal live/event heads (not superseded), and run S0 gate with reopened unchanged-head event and valid existing attestation.

Completed blog historical-test audit, not deferred: fresh public clone main `f717ea86d47a507d3f9a7632acfc0934d774d2c4`, 65 test files scanned; only `scripts/release/sdlc-workflow.test.mjs` asserts workflow text; zero tests apply/revert patches. Broader reverse/apply/process scan additionally found only a React reverse-layout false positive, inspected in full. Blog patch includes the test update itself atomically with workflows: original seven tests plus ten landed-state checks, no new git-apply tests. Details: patches/grant-job/BLOG-TEST-AUDIT.md.

| Follow-up check | Real exit | Evidence |
| --- | --- | --- |
| Public blog main clone with credential.helper disabled | 0 | /tmp/gv-blog-main, exact main SHA above |
| Complete test inventory / broad content audit | 0 | 65 test files, one workflow test candidate; no patch-applying tests |
| Original blog release workflow tests | 0 | /tmp/gv-blog-baseline-tests.log, 7 passed |
| git -C /tmp/gv-blog-main apply --check patches/grant-job/blog.patch | 0 | actual main clone, not synthetic workflow-only directory |
| Blog clone git apply | 0 | workflows and release test changed together |
| Blog clone node --test scripts/release/*.test.mjs | 0 | /tmp/gv-blog-landed-tests.log, 17 passed |
| actionlint on actual blog clone's two changed workflows | 0 | default shellcheck integration, no disabled flag |
| Focused own-repo tests | 0 | /tmp/gv-followup-focused.log, 210 passed, 2 pre-landing/live-blog skips |
| Full npm test | 0 | /tmp/gv-followup-full.log, 39 files, 1110 passed, 3 skipped |
| Scratch BOTH patch check/apply + actionlint + forced landed assertions | 0 each | /tmp/gv-followup-scratch.log, 65 passed across 4 suites |
| Follow-up staged git diff --check | 0 | no locked root files changed |
| Follow-up commit | 0 | f9927986c8a1d77c7bf69f1b4e50e8f39a964ed1 |

Primary LSP on six follow-up JS source/test files: zero errors (structured tool result, not fabricated process exit). Optional --lease was added to push-from-container and sdlc pr open because neither previously supported the requested lease: exact 40-hex expected PR head, existing-head precheck, atomic git lease on this feature ref ONLY, default/proof branches refused, privacy checks before push, no host writes. Tests prove valid lease forwarding/scoping and malformed/stale refusal. Default publishing behavior stays non-forced.

## Previous delivery commands / exit codes

| Check | Real exit | Evidence |
| --- | --- | --- |
| `/opt/homebrew/bin/gh --version` | 0 | gh 2.95.0 |
| Explicit /opt/homebrew/bin/gh reads for blog workflow inventory, individual files, run50738955333 and head-filtered workflow run list | 0 each | outputs recorded; PR69 association [69], matching workflow runs 50738964882 and 50738955333 |
| Docker pinned-image import/export probe | 0 | evaluatePasskeyGrant/loadCredential/paginated/githubClient/MAX_COMMENT_PAGES exports present |
| Docker pinned-image hidden grant-line extraction probe | 0 | synthetic hidden grant line extracted |
| Dependency install (`npm install --save-dev --ignore-scripts yaml@2.8.2`) | 0 | parser deliberately committed with lockfile |
| Initial focused tests | 1 | `/tmp/gv-focused-tests.log`; fixed parameterized-test row shape and preexisting historical reverse-patch incompatibility |
| Focused rerun, six test files | 0 | `/tmp/gv-focused-tests-2.log`: 157 passed, 2 pre-landing/live-blog tests skipped |
| `npm test` | 0 | `/tmp/gv-full-tests.log`: 39 files passed, 1097 passed, 3 skipped |
| `git apply --check patches/grant-job/agent-tools.patch` | 0 | root locked files left unchanged |
| Initial scratch landing validation | 1 | GitHub --jq base64 decode added newline to blog fixture; corrected exact-byte snapshots by decoding API JSON content |
| Scratch landing validation rerun | 0 | `/tmp/gv-landed-validation-2.log`; BOTH patches check/apply exit0, actionlint exit0, 4 suites / 56 tests passed with forced landed agent-tools and blog assertions |
| actionlint on four desired workflow snapshots | 0 | shellcheck disabled for local availability; actionlint YAML/expression checks pass |
| Initial staged diff check | 2 | trailing extra newline in inventory-only snapshots; normalized trailing whitespace |
| Staged diff check after normalization | 0 | no locked root changes staged |
| Git commit | 0 | 2ecfaee90111087b4514442a4bff3c0b708128b9 |

Primary LSP: 7 changed JS files clean, zero errors (tool result, not a shell exit). Session diagnostics: no blocking errors; stale-cache caveat addressed by primary scan. Full tests ran with host Node v23.11.0; repo declares Node22; actual pinned-image verifier imports were separately probed. CI runs Node22 and remains independent evidence after publication.

Earlier PATH gh exit126 errors were environment failures; coordinator explicitly authorized resuming with /opt/homebrew/bin/gh. All subsequent explicit gh calls succeeded. Own .pi task logs removed before commit; no .gitignore changes. No host GitHub credentials used for writes; no keys/tokens printed or directly inspected. Safety guard refused an earlier cleanup restore, so it never ran; yaml dependency is deliberately retained.

## Five-line why

1. Checks/GraphQL success alone does not prove merge-box acceptance.
2. Timing, suite counts and filter=latest do not distinguish merged and blocked successes.
3. Only receiving workflow identity correlates; exact cause remains UNPROVEN.
4. Native PR-head Actions job replaces synthetic check; pinned verifier reads comments live.
5. Admin atomic landing, same-push test updates and throwaway CLEAN proof remain mandatory.

## Not proven / pending

- Actual admin landing in either repository.
- Throwaway grant-bearing PR and mergeStateStatus CLEAN acceptance.
- CI still pending at the post-publication check; no claim of green CI or merge readiness.

## Previous publication outcome at 2ecfaee (real exit code)

`PATH=/opt/homebrew/bin:/usr/bin:/bin:$PATH bin/push-from-container.sh JamesMillerBlog/JAM-358-grant-job --title 'fix(ci): native grant job admin patches (JAM-358)' --body-file /tmp/gv-pr-body.md --proof /tmp/proof-gv.md` exited **0**, returning https://github.com/JamesMillerBlog/agent-tools/pull/71. Log: `/tmp/gv-publish.log`. Writes occurred only via recipe-container app route; no host GitHub write credentials used.

Read-only PR metadata confirms author `app/agent-sdlc-tools`, OPEN state, branch and exact head `2ecfaee90111087b4514442a4bff3c0b708128b9`, real Summary/Verification/Risks sections, container attestation and published proof link. Published proof snapshot: https://github.com/JamesMillerBlog/agent-tools/blob/df75f58969352134e5f781a7969ca2247fd3dacd/71/sdlc-proof-0.md (captured before this final publication appendix).

`gh_pr checks` tool reports GitGuardian and artifact publish SUCCESS; test, gate, image smoke and Mergify still in progress at observation. Tool exposes structured status, not a shell exit code. Did not wait for CI/review, as worker contract requires reporting now.

An initial background wrapper start failed with ENOENT after empty cached task directories were removed during cleanup; no publication log was created and its process had exited. Recreated directory, then the one replacement publication command succeeded. Its exit0 above, not failed wrapper's null exit, is publication proof. Final cleanup removes only owned task files, never directories.
