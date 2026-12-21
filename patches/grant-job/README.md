# JAM-358: native PR-head grant job (admin-only landing)

**Cause of the merge-box `Expected` state is UNPROVEN.** This is a repair by correlation (receiving workflow identity), not a demonstrated fix for a diagnosed GitHub internal defect. Do not claim success until the throwaway-PR acceptance below passes.

## Evidence and confidence

On 2026-12-21 PR69 had GraphQL rollup SUCCESS, all required contexts SUCCESS, `mergeStateStatus=BLOCKED`, and a browser-reported `sdlc / grant-valid: Expected`. Its API-created grant check was inserted into the `pr-artifacts` Actions suite, not a real Actions job. Merged PR57/58 grants were inserted into `Tests` suites. Both patterns created grants **after** receiving suite completion; both surviving successes appear under `filter=latest`; PR58/69 each have five Actions suites and identical grant app/external-ID/output shapes. Suite updated_at did not advance with appended checks. No merge-ref checks exist for PR69, and its potential merge commit has no rollup. Rule-suite 5976725158 confirms PR58 passed ruleset 30002657 (not bypass). Current PR59/61 are not clean comparisons: their grant, gate and test results genuinely fail.

Confidence: moderate that replacing an API-created pseudo-Actions check with an actual Actions job removes the integration ambiguity; low on the exact reason GitHub's merge evaluator differs from Checks/GraphQL. Suite identity alone remains correlation. A successful native job still showing Expected with all other requirements met falsifies this repair; a counted synthetic check in `pr-artifacts`, or an uncounted one in `Tests`, falsifies suite-identity-only causation. Full investigation and real command exit codes: `/tmp/proof-gv.md` on the worker host (not a portable artifact).

## Contents

- `agent-tools.patch`: locked `.github/workflows/self-gate.yml` adds native job; `.github/workflows/grant-valid.yml` replaces synthetic publisher with rerun trigger.
- `blog.patch`: equivalent changes to locked `.github/workflows/sdlc.yml` and `.github/workflows/grant-valid.yml`; existing release/queue gate branches preserved.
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

Default-branch re-evaluator has actions:write but never checks:write. It imports only pinned-image API helpers, never checks out PR source, and POSTs only the matching grant job's rerun endpoint for the latest matching PR-head pull_request run. All comment events (created/edited/deleted) are eligible, so both hidden and raw grants work; event bodies are never put into scripts. Running runs are left alone. First-attempt `workflow_run` completion and five-minute scheduled reconciliation recover comment/run races. Rerun completion (`run_attempt > 1`) does not trigger another rerun, preventing a feedback loop. Schedule also revalidates expiry/deletion; GitHub schedule delays mean this is eventual revalidation, not exact expiry-time revocation.

No `pull_request_target` is used: public-repo refusal is respected. PR job has read-only permissions; only default-branch code can request reruns. Jobs rerun with their original pull_request permissions/event, not the re-evaluator's actions:write permission. Fork comments/reruns remain subject to GitHub's workflow approval rules.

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
4. Blog admin: obtain this exact reviewed bundle, then in blog run `git apply --check /path/to/agent-tools/patches/grant-job/blog.patch` and `git apply /path/to/agent-tools/patches/grant-job/blog.patch`. Commit both workflow files atomically. Blog test inventory was not audited; admin must check for tests that git-apply old workflow patches and update/remove any such test in that **same blog push**, not later. The blog YAML contract is tested from the agent-tools checkout via `SDLC_BLOG_ROOT` below. Do not remove either repository's existing required checks or 15368 binding.
5. Validate actual landed definitions, not patch applicability alone:

```sh
# From agent-tools; YAML parser tests run under normal npm test too.
npm ci --ignore-scripts
SDLC_ASSERT_LANDED_GRANT_JOB=1 SDLC_BLOG_ROOT=/path/to/blog \
  npx vitest run test/grant-job-workflow.test.js test/s3b-trigger.test.js test/cp2b-grant-valid.test.js
npm test
# Lint each repo's real changed workflows (actionlint installed separately).
actionlint .github/workflows/self-gate.yml .github/workflows/grant-valid.yml
(cd /path/to/blog && actionlint .github/workflows/sdlc.yml .github/workflows/grant-valid.yml)
```

New tests never git-apply this patch. They parse desired snapshots before landing, automatically assert live agent-tools state once the native job exists, and support forced landed assertions above. Blog fixture assertions cover regular, release, queue, and fork branches; live blog assertions run when `SDLC_BLOG_ROOT` is supplied. Parser duplicate-key errors fail tests. YAML is parsed; runtime glue is exercised with mocked read-only API and the existing verifier. Local tests do not prove GitHub merge acceptance.

## Manual acceptance — throwaway PR in BOTH repos, no merge

1. Publish trivial docs-only throwaway PR from recipe container **as the app**, with valid container attestation and real Summary/Verification/Risks; use a fresh head after admin workflows land. Existing PRs may need a new head/reopen to pick up changed workflow definitions; never infer new job from an old run.
2. With no current-head grant, verify one native `sdlc / grant-valid` job is FAILURE, app id 15368, actual Actions job URL `/actions/runs/<id>/job/<id>`, and receiving suite belongs to `sdlc` pull_request run with `head_sha == PR head`. No new synthetic `/runs/<id>` grant publisher should appear. Check there is only one workflow producer (rerun attempts are expected, not competing producers).
3. Provide current-head passkey grant via existing grant UI/relay or paste comment. Observe default-branch re-evaluator request rerun for **grant job only**, then successful job reads that comment live. Gate/tests are not rerun by this trigger. Check no workflow_run feedback loop; wait beyond one rerun completion.
4. Wait for all other required checks and conversation rules to pass. Read GitHub merge box and GraphQL `mergeStateStatus`: require **CLEAN**, not merely rollup SUCCESS. Confirm Squash and merge enabled. For blog, outstanding required conversations can independently prevent CLEAN. Record PR/head/run/job ids, time, actual status and command exits. Do not click merge.
5. Negative control: push another trivial docs head without a new grant; grant job must fail. Expired/deleted-grant reconciliation must fail on its next scheduled attempt. Close throwaway PR only through authorized app recipe route. If any native success still shows Expected, retain evidence and stop: proposed repair falsified; do not weaken rules or pinning.

## Residual risks

Merge-box cause and real-GitHub acceptance remain unproven until manual acceptance. GitHub Actions may delay schedules; comment deletion/expiry is not instantaneous revocation. Small check-to-merge race exists as before. Repo maintainers must keep image pin and fixture expectations aligned. Existing blog release/queue bypass policy is unchanged; grant job itself never bypasses those branches. This patch does not repair unrelated failing tests, missing external checks, workflow approvals or required conversation rules.
