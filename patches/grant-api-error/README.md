# JAM-386: grant-valid must not post failure on transient API errors

Deliverable for [JAM-386](https://linear.app/james-miller-home-lab/issue/JAM-386):
`bin/grant-valid.mjs` `checkPullRequest()` published a `completed/failure` run
(`code=api_error`) whenever a transient GitHub API error (5xx, network failure,
invalid paginated response) hit during grant evaluation, then rethrew. On an
ungranted PR that turned "waiting for grant" into a red required check (see PR
#141, run 158190824903). Policy: ungranted means pending (no run at all);
`completed/failure` is reserved for real invalid states.

## Contents

- `bin-grant-valid.patch` — admin patch against `bin/grant-valid.mjs` (locked path; apply on `main`, never edit in a worker PR).
- `test-grant-valid.patch` — companion patch against `test/grant-valid.test.js`; updates the legacy `'API error publishes failure, never success'` assertion to the new behaviour (`expect(writes).toHaveLength(0)`). Note: after landing `bin-grant-valid.patch`, the `tools` case of `'internal error: one completed failure run, original error rethrown, never in_progress'` in `test/mergefix-grant-valid.test.js` also asserts the legacy `api_error` failure write and should be updated when landing on `main`.
- `test/grant-api-error.test.js` (already in the repo via this PR, not a patch) — the planner-written suite (REQ-GVAPI-1..4, 17 tests). It tests the live file once the admin patch has landed, and until then applies `bin-grant-valid.patch` to a temp copy.

## What `bin-grant-valid.patch` changes

1. **Removes the `catch` publish in `checkPullRequest()`.** The evaluation block
   is unwrapped from its `try { ... } catch (error) { publish({ ..., code:
   'api_error', ... }); throw error; }` wrapper; transient API errors now
   propagate with **zero writes**, so `main()` marks the sweep failed
   (`process.exitCode = 1`) and the Actions job visibly retries. A comment
   documents the invariant. Unchanged: `publish()` (expiry re-check, race guard,
   competing-run guard, revocation promotion, idempotent success, legacy
   `in_progress` retirement), `main()`, and every real invalid-state failure path
   (expired, revoked, pr_changed, ambiguous_head, files_truncated,
   credential_unavailable, contract_gate_failed, ...).
2. **Preserves `tryContractAsGrant` and other `main` paths.** The opt-in
   contract-as-grant evaluation (`if (!result.valid) { ... tryContractAsGrant(...) }`)
   and all other `main` changes stay exact.
3. **Minimal fail-closed `files_truncated` check.** Commit `28f1091` reverted
   exception grants on `main` and also removed the `/pulls/${number}/files`
   fetch and `files_truncated` guard (`pr.changed_files > files.length ||
   pr.changed_files >= MAX_PR_FILES`) from `checkPullRequest()`. This patch
   restores only that minimal fail-closed truncation guard (no exception grant
   code is reintroduced) so `checkPullRequest()` remains fail-closed on
   truncated file lists and the pinned planner suite (REQ-GVAPI-1/2) passes
   unchanged.

## How Patricia lands it (order matters)

This is a `bin/` change, so besides applying the patch it needs an **image
rebuild and digest bump** before GitHub Actions picks it up:

1. Merge this PR (it only adds `test/grant-api-error.test.js` and
   `patches/grant-api-error/**`; `bin/grant-valid.mjs` itself is untouched on
   the branch, so the suite passes via the temp-copy patch path).
2. On `main`, apply **both patches atomically** (same commit):
   ```sh
   git apply patches/grant-api-error/bin-grant-valid.patch
   git apply patches/grant-api-error/test-grant-valid.patch
   npm test   # test/grant-api-error.test.js now detects the landed change and tests the live file
   ```
3. Rebuild and push the `ghcr.io/jamesmillerblog/agent-tools/sdlc` image with
   the updated `/opt/agent-tools/bin/grant-valid.mjs`.
4. Bump the pinned `@sha256:...` digest in `.github/workflows/grant-valid.yml`
   (locked path — separately authorized change), and in any other repo pinning
   that image.
5. Verify on an ungranted PR that transient errors no longer post
   `code=api_error` failures; PR #141 self-heals with a fresh
   `completed/success` run once a valid head-bound grant exists.

## Self-healing and residual behaviour

- Existing `api_error` failure runs (e.g. PR #141) are left untouched while the
  PR is ungranted: `publish()` sees `pending` + newest run `failure` and writes
  nothing (no new failure, no neutral, no PATCH — a neutral would count as
  passing). A new commit or a valid head-bound grant clears it; on the first
  valid grant the producer POSTs a fresh `completed/success` run, which becomes
  the newest run.
- A transient error never overwrites an existing `completed/success` run.
- Residual staleness window: during an API outage a just-revoked or expired
  grant keeps its old `completed/success` until the first healthy sweep (which
  posts `code=revoked` / `code=expired`), because the sweep exits non-zero and
  retries every 5 minutes. `bin/merge-pr.mjs` re-verifies the live grant at
  merge time, so only a manual web-UI merge during the outage window could
  bypass it.
