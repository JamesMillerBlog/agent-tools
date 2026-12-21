# JAM-358 native grant-job admin patch proof

Recorded 2026-12-21. Repo: JamesMillerBlog/agent-tools.
Branch: `JamesMillerBlog/JAM-358-grant-job`.
Commit: `2ecfaee90111087b4514442a4bff3c0b708128b9`.
Delivery: `patches/grant-job/{agent-tools.patch,blog.patch,README.md}`.
Status: committed; publication pending at this proof snapshot. No merge performed.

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

Old synthetic workflow publisher is replaced atomically. Trusted default-branch trigger accepts issue_comment created/edited/deleted, first-attempt sdlc workflow_run completion, five-minute schedule and manual dispatch. With actions:write (not checks:write), it reruns only exact grant job on latest matching PR-head pull_request run. Skips running runs and legacy heads without native job; schedule recovers races and expired/deleted-grant state eventually. Completion of rerun attempts is ignored to prevent feedback loops. No pull_request_target; no privileged PR-code execution. Integration pinning stays 15368.

README specifies order, atomic workflow replacement, SAME-PUSH updates to historical git-apply tests, native landed-state assertions (new tests never git-apply new patch), and throwaway app PR acceptance requiring GraphQL CLEAN plus enabled merge box after grant in BOTH repos. Actual rollout/manual acceptance remain pending; never merge.

## Real commands / exit codes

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
- Publication and CI at this proof snapshot; append actual outcome after command completes.
