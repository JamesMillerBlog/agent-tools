# JAM-358: native PR-head grant job (admin-only landing)

**No admin-bypass merges by anyone, including this delivery PR.** Admin patch application is not permission to bypass required merge checks.

**Cause of the merge-box `Expected` state is UNPROVEN.** This is a repair by correlation (receiving workflow identity), not a demonstrated fix for a diagnosed GitHub internal defect. Do not claim success until the throwaway-PR acceptance below passes.

## Evidence and confidence

On 2026-12-21 PR69 had GraphQL rollup SUCCESS, all required contexts SUCCESS, `mergeStateStatus=BLOCKED`, and a browser-reported `sdlc / grant-valid: Expected`. Its API-created grant check was inserted into the `pr-artifacts` Actions suite, not a real Actions job. Merged PR57/58 grants were inserted into `Tests` suites. Both patterns created grants **after** receiving suite completion; both surviving successes appear under `filter=latest`; PR58/69 each have five Actions suites and identical grant app/external-ID/output shapes. Suite updated_at did not advance with appended checks. No merge-ref checks exist for PR69, and its potential merge commit has no rollup. Rule-suite 5976725158 confirms PR58 passed ruleset 30002657 (not bypass). Current PR59/61 are not clean comparisons: their grant, gate and test results genuinely fail.

Confidence: moderate that replacing an API-created pseudo-Actions check with an actual Actions job removes the integration ambiguity; low on the exact reason GitHub's merge evaluator differs from Checks/GraphQL. Suite identity alone remains correlation. A successful native job still showing Expected with all other requirements met falsifies this repair; a counted synthetic check in `pr-artifacts`, or an uncounted one in `Tests`, falsifies suite-identity-only causation. Full investigation and real command exit codes: `/tmp/proof-gv.md` on the worker host (not a portable artifact).

## Contents

- `agent-tools.patch`: locked `.github/workflows/self-gate.yml` adds native job; `.github/workflows/grant-valid.yml` replaces synthetic publisher with rerun trigger.
- `blog.patch`: equivalent changes to locked `.github/workflows/sdlc.yml` and `.github/workflows/grant-valid.yml`, **plus** the landed-state update to `scripts/release/sdlc-workflow.test.mjs` in the same patch; existing release/queue gate branches and original tests preserved.
- `BLOG-TEST-AUDIT.md`: completed audit of all 65 blog test files at main `f717ea86d47a507d3f9a7632acfc0934d774d2c4`, including every workflow-text/patch-application candidate.
- `expected/<repo>/.github/workflows/*.yml.txt`: complete desired YAML for parser/linter tests. `.txt` prevents fixture autoformat from corrupting byte-sensitive admin patch contexts.
- `base/...`: historical snapshots, including blog workflow inventory used to detect duplicate required producers; captured by read-only API on 2026-12-21. These are **test fixtures, not files to install**.
- `grant-job.yml.fragment`, `recheck.yml`: readable job and trigger sources represented in both patches; expected fixtures and patches must stay in sync.

No locked root path is changed by this PR. No ruleset changes, bypass actors, required-name removals, or changes to integration pinning are included. Keep grant context pinned to GitHub Actions integration **15368** in agent-tools ruleset 30002657 and blog ruleset 29987160. External GitGuardian produces its own required check, not a YAML job; contract tests count all YAML-owned required names and preserve external checks by leaving rulesets untouched.

## Trust model and behavior

The native job is unconditional, top-level, and named exactly `sdlc / grant-valid`. It belongs to the existing `pull_request` workflow lineage for the PR head (Actions event GITHUB_SHA may be the synthetic merge ref; the live head is verified against `event.pull_request.head.sha`). It has no checkout, setup/install step, dependency on the gate result, checks:write, or PR-controlled executable. It imports existing `evaluatePasskeyGrant`, credential loader and pagination from immutable image:

```
ghcr.io/jamesmillerblog/agent-tools/sdlc@sha256:a3b02e689dc80495fd54b374eb7c20cafafa1fc18c33b068258ed3f60b4f31fe
```

This image was actually probed locally: required exports exist and hidden grant-line extraction works. Small API orchestration glue lives in admin-owned workflow YAML; validation/signature implementation comes from the image, not PR source. Gate's trusted-base protected-path enforcement remains required so a PR cannot change these workflows and pass the gate. No image rebuild or unpublished digest is required.

Every attempt loads the **live** PR and comments; reruns do not trust the stale event comment list. Credentials are public verifier configuration loaded from the default branch using the existing loader; no private signing key is used. Invalid/expired/missing grants, unavailable API/configuration, shared-head ambiguity, and head movement fail the actual job via nonzero exit. Review-based `sdlc-grant:<sha>` fallback is intentionally no longer accepted: this job requires a passkey comment, tightening rather than weakening enforcement.

Default-branch re-evaluator has actions:write but never checks:write. It imports only pinned-image API helpers, never checks out PR source, and POSTs only the matching grant job's rerun endpoint for the latest matching PR-head pull_request run. **Only completed `failure` or `cancelled` grant jobs are retried. A successful job is NEVER requeued, even on a grant comment or cron, so scheduled reconciliation cannot reset a valid required check to in_progress.** Grant comments (created/edited/deleted) are filtered only by a workflow expression containing `sdlc-grant-v2 `; hidden/raw grants work, comment bodies are never interpolated or read by script code, and author identity conveys no authority. A comment selects only its PR, never the open-PR list. Non-comment triggers may inspect open main PRs, but leave successes, running jobs and other conclusions untouched. First-attempt workflow completion and five-minute reconciliation recover races for failed/cancelled jobs. Rerun completion (`run_attempt > 1`) is ignored to prevent feedback loops.

**Expiry/deletion policy:** no success revalidation timer and no unverified expiry parsing. The verifier checks signature and expiry whenever a real `pull_request` run executes (opened/synchronize/reopened/edited). An already successful result remains until that next PR event; expiry, deletion, or a new comment alone does not requeue success. This explicit trade-off avoids recurring pending windows. No expiry value is read from unsigned comment text or attributed to a comment author.

No `pull_request_target` is used: public-repo refusal is respected. PR job has read-only permissions; only default-branch code can request reruns. Jobs rerun with their original pull_request permissions/event, not the re-evaluator's actions:write permission. Fork comments/reruns remain subject to GitHub's workflow approval rules.

## Delivery update: own branch lease and re-attestation

`bin/push-from-container.sh <own-branch> --lease <expected-remote-head-sha> --body-file <body> --proof <proof>` forwards an optional exact 40-hex lease only to `sdlc pr open` inside the app recipe container. The CLI requires the existing matching PR head to equal that lease, then applies an atomic `--force-with-lease=refs/heads/<own-branch>:<expected-sha>` to that one feature ref; default/proof branches remain refused and other refs are never forced. Privacy checks still run first. A stale lease fails rather than overwriting someone else's branch update. Normal callers without `--lease` retain non-forced behavior. Opening/updating through this route regenerates the container attestation for the new head. This is publication only, never a merge or an admin bypass.

## Apply order — admin only, never worker workflow edits

1. Review/land this tests/docs/patch delivery PR through normal review. Worker must never merge it. Both workflow patches target the captured current workflow definitions; refresh context if main drifted, do not force hunks.
2. **In the same agent-tools admin push that applies `agent-tools.patch`, include these regression-test updates from this delivery branch:**
   - `test/grant-job-workflow.test.js`, `package.json`, `package-lock.json` (`yaml` parser dev dependency).
   - `test/s3b-trigger.test.js` and `test/cp2b-grant-valid.test.js`: historical workflow patch tests now use frozen `base/agent-tools/.../grant-valid.yml.txt`, never the replacement live workflow.
   - `test/ci.test.js`: assert the current live-event gate invocation introduced by main commit 24f9422.
   - `test/fixtures/unlayer.js`, `test/grant-valid.test.js`, `test/mergefix-grant-valid.test.js`: historical reconstruction accounts for already-landed success-idempotency tightening without modifying the live verifier; completed-only behavioral tests use landed code rather than insisting a superseded patch reverses byte-for-byte.
   - Entire `patches/grant-job/` fixture bundle needed by those tests.
   If the delivery PR already landed, keep these files present; do not revert them when applying the admin patch. **Patches that land must also update or remove the tests that git-apply them.** Do not reintroduce historical git-apply tests against active workflows.
3. Agent-tools admin: run `git apply --check patches/grant-job/agent-tools.patch`, then `git apply patches/grant-job/agent-tools.patch` on reviewed main. Commit workflows and the test updates above atomically. Apply both workflow changes together: leaving the old publisher enabled would create a second producer. Never apply any earlier cp2b/s3b/mergefix workflow patch afterward.
4. Blog admin: obtain this exact reviewed bundle, then in blog run `git apply --check /path/to/agent-tools/patches/grant-job/blog.patch` and `git apply /path/to/agent-tools/patches/grant-job/blog.patch`. Commit both workflow files **and `scripts/release/sdlc-workflow.test.mjs` atomically**. The completed audit found exactly one workflow-text test file and zero test files applying/reverting patches; the blog patch itself updates that one file to assert landed native/retry state. See `BLOG-TEST-AUDIT.md` for scope and commands; re-audit if blog main changes. The blog YAML contract is tested from the agent-tools checkout via `SDLC_BLOG_ROOT` below. Do not remove either repository's existing required checks or 15368 binding.
5. Validate actual landed definitions, not patch applicability alone:

```sh
# From agent-tools; YAML parser tests run under normal npm test too.
npm ci --ignore-scripts
SDLC_ASSERT_LANDED_GRANT_JOB=1 SDLC_BLOG_ROOT=/path/to/blog \
  npx vitest run test/grant-job-workflow.test.js test/s3b-trigger.test.js test/cp2b-grant-valid.test.js
npm test
(cd /path/to/blog && node --test scripts/release/*.test.mjs)
# Lint each repo's real changed workflows (actionlint installed separately).
actionlint .github/workflows/self-gate.yml .github/workflows/grant-valid.yml
(cd /path/to/blog && actionlint .github/workflows/sdlc.yml .github/workflows/grant-valid.yml)
```

New tests never git-apply this patch. They parse desired snapshots before landing, automatically assert live agent-tools state once the native job exists, and support forced landed assertions above. Blog fixture assertions cover regular, release, queue, and fork branches; live blog assertions run when `SDLC_BLOG_ROOT` is supplied. Parser duplicate-key errors fail tests. YAML is parsed; runtime glue is exercised with mocked read-only API and the existing verifier. Local tests do not prove GitHub merge acceptance.

## Existing granted PR migration — unchanged head

After both workflow patches land, Patricia closes then reopens each granted open PR, without pushing any commit. Both caller workflows explicitly list `pull_request.types: [opened, synchronize, reopened, edited]`, so reopening starts a fresh pull_request run containing the native job on the **same head SHA**. Existing unexpired passkey grants stay SHA-bound and are read live. The gate's live-PR step compares live head with event head; equality is not superseded merely because action is reopened. Tests execute that live-PR step and the S0 gate on a reopened event with unchanged head, as well as native grant verification with the existing signed comment.

Verify old and new head SHAs equal, then verify the new run contains actual native grant job; do not reuse the synthetic check from an older run. Expired grants need a fresh signature. Other gate rules still apply, including a valid container attestation; refresh attestation through the app route if needed. Never work around a failing rule with admin merge bypass.

## Manual acceptance — throwaway PR in BOTH repos, no merge

1. Publish trivial docs-only throwaway PR from recipe container **as the app**, with valid container attestation and real Summary/Verification/Risks; use a fresh PR after admin workflows land. Existing granted PRs migrate by close/reopen on the unchanged head as described above; never infer new job from an old run.
2. With no current-head grant, verify one native `sdlc / grant-valid` job is FAILURE, app id 15368, actual Actions job URL `/actions/runs/<id>/job/<id>`, and receiving suite belongs to `sdlc` pull_request run with `head_sha == PR head`. No new synthetic `/runs/<id>` grant publisher should appear. Check there is only one workflow producer (rerun attempts are expected, not competing producers).
3. Provide current-head passkey grant via existing grant UI/relay or paste comment. Observe default-branch re-evaluator request rerun for **grant job only**, then successful job reads that comment live. Gate/tests are not rerun by this trigger. Check no workflow_run feedback loop and, after cron runs, confirm successful grant job ID/attempt stays unchanged.
4. Wait for all other required checks and conversation rules to pass. Read GitHub merge box and GraphQL `mergeStateStatus`: require **CLEAN**, not merely rollup SUCCESS. Confirm Squash and merge enabled. For blog, outstanding required conversations can independently prevent CLEAN. Record PR/head/run/job ids, time, actual status and command exits. Do not click merge.
5. Negative control: push another trivial docs head without a new grant; grant job must fail. Expiry/deletion is revalidated only on the next real PR event, never by cron requeuing a success; test an expired/deleted grant with an edited or reopened PR event. Close throwaway PR only through authorized app recipe route. If any native success still shows Expected, retain evidence and stop: proposed repair falsified; do not weaken rules or pinning.

## Residual risks

Merge-box cause and real-GitHub acceptance remain unproven until manual acceptance. Schedules retry only failure/cancelled results. Successful grant expiry/deletion is not revoked until the next real PR event, an explicit accepted trade-off; no periodic success reruns occur. Small check-to-merge race exists as before. Repo maintainers must keep image pin and fixture expectations aligned. Existing blog release/queue bypass policy is unchanged; grant job itself never bypasses those branches. This patch does not repair unrelated failing tests, missing external checks, workflow approvals or required conversation rules.
