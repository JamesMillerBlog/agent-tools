# JAM-394 Native `sdlc / grant-valid` Job Admin Patches

Admin patch bundle moving the required `sdlc / grant-valid` check from a REST `POST /check-runs`
synthetic producer to a native GitHub Actions job, fixing
[JAM-394](https://linear.app/james-miller-home-lab/issue/JAM-394) and the merge-box regression it
targets ([JAM-387](https://linear.app/james-miller-home-lab/issue/JAM-387)).

**Proven cause (JAM-387):** `POST /repos/{repo}/check-runs` has no `check_suite_id` parameter, so
GitHub attaches a synthetic check run to the *oldest* Actions suite on the head SHA. After a PR is
closed and reopened (or otherwise gains a newer suite), the synthetic `sdlc / grant-valid` run is
stranded in a superseded suite and the merge box ignores it, flipping `mergeStateStatus` from
`CLEAN` to `BLOCKED` despite every required check reporting `SUCCESS`.

**Fix:** `sdlc / grant-valid` becomes an unconditional native job in `.github/workflows/self-gate.yml`
(the `sdlc` workflow, triggered on `pull_request: [opened, synchronize, reopened, edited]`), so it
always lives in the *newest* `sdlc` suite. `.github/workflows/grant-valid.yml` is converted to a
rerun-only workflow (`actions: write`, **no** `checks: write`, no `POST /check-runs`) that requeues
failed or cancelled native grant jobs. `bin/merge-pr.mjs` accepts native Actions job runs alongside
legacy synthetic runs while still rejecting spoofed runs. Ruleset `30002657`, `image.lock`, and
`bin/grant-valid.mjs` are untouched — no image rebuild is required to unblock merges.

## Files in this bundle

- **`agent-tools-workflows.patch`** — applies to `main` (`f82668f`) and touches exactly two locked files:
  - `.github/workflows/self-gate.yml`: adds the unconditional `grant-valid` job (name `sdlc / grant-valid`,
    read-only permissions `contents: read`, `packages: read`, `pull-requests: read`, `image.lock`-pinned
    container, no checkout, no npm, no Checks API write). The inline job script imports the existing
    verifier (`evaluatePasskeyGrant`, `touchedExceptionPaths`, `evaluateExceptionGrant`,
    `checkContractGateEnrolled` from `/opt/agent-tools/bin/grant-valid.mjs`, plus `classifyEnrollment`
    from `/opt/agent-tools/src/lib/contract-binding.js`) and fails closed on: superseded event head,
    non-open/non-main PR, missing credential, comment truncation, invalid/expired/tampered passkey
    grant, missing exception grant for exception paths, 3000-file truncation, missing or non-15368
    `contract-gate-enrolled` for enrolled (incl. fork `sdlc/`) PRs, ambiguous shared head, mid-run PR
    mutation, and mid-run grant expiry.
  - `.github/workflows/grant-valid.yml`: converted to `SDLC grant job recheck` — rerun-only triggers
    (`issue_comment` for `sdlc-grant-v2 ` and `sdlc-grant-exception-v1 ` incl. `edited` removal,
    `workflow_run` on `['sdlc', 'SDLC contract gate']` guarded by `run_attempt == 1`, 5-minute `schedule`,
    `workflow_dispatch`), per-PR concurrency with `cancel-in-progress: false`, and a runtime script
    that only ever calls `POST /repos/{repo}/actions/jobs/{jobId}/rerun` on `completed` +
    `failure`/`cancelled` native grant jobs (never `success`/`in_progress`; legacy heads with no
    native grant job are skipped).
- **`bin-merge-pr.patch`** — applies to `main` (`f82668f`) and touches one exception-route file:
  - `bin/merge-pr.mjs`: `hasCompetingGrantRuns()` now accepts a native Actions job CheckRun
    (`html_url` matching `https://github.com/<owner>/<repo>/actions/runs/<runId>/job/<jobId>` AND a
    UUID `external_id`) in addition to the legacy `grant-valid:<pr>:<head>` `external_id`. Any other
    `sdlc / grant-valid` run from app `15368` (including a spoofed UUID on a synthetic `/runs/<id>`
    URL) is still rejected as competing, so `bin/merge-pr.sh` stays fail-closed against
    `POST /check-runs` spoofing.
- **Rerun budget note:** GitHub limits each workflow run to a fixed number of re-runs (50, and
  individual job re-runs count against it). An ungranted PR burns one re-run per 5-minute sweep
  while its native grant job stays failed, so grants should be posted promptly. If the budget is
  exhausted before a grant arrives, any new `pull_request` event creates a fresh `sdlc` run with a
  fresh budget: push a commit, or close and reopen the PR, then post the grant; the stuck-PR
  fallback below (merge `main`, re-attest, re-grant) also covers this case.

## Admin apply (Patricia, on `main` in ONE atomic commit)

```sh
git apply --check patches/grant-native/agent-tools-workflows.patch
git apply --check patches/grant-native/bin-merge-pr.patch
git apply patches/grant-native/agent-tools-workflows.patch
git apply patches/grant-native/bin-merge-pr.patch
npm test
actionlint .github/workflows/self-gate.yml .github/workflows/grant-valid.yml
git add .github/workflows/self-gate.yml .github/workflows/grant-valid.yml bin/merge-pr.mjs
git commit -m "admin: land native sdlc / grant-valid job (JAM-394)"
```

## Post-landing verification

1. `npm test` (dual-mode tests stay green both before and after landing) and
   `actionlint .github/workflows/self-gate.yml .github/workflows/grant-valid.yml`.
2. Live throwaway PR acceptance (below).
3. Close and reopen the stuck PRs (below).

## Live throwaway PR acceptance (after landing)

1. Open a trivial throwaway PR (valid attestation and body sections). The newest `sdlc` suite must
   contain a native `sdlc / grant-valid` job (URL `/actions/runs/<runId>/job/<jobId>`, app `15368`)
   that fails before any grant.
2. Post a passkey grant. The recheck workflow must rerun ONLY `sdlc / grant-valid` (not
   `sdlc / gate` or `test`), and GraphQL `mergeStateStatus` must become `CLEAN`.
3. **Close and reopen the throwaway PR with no new commit and no new grant.** The new `sdlc` suite
   must run the native `sdlc / grant-valid` job, read the existing live grant, pass, and keep
   `mergeStateStatus === CLEAN` — this directly disproves the JAM-387 reopen regression.
4. Push a trivial commit without a new grant: `sdlc / grant-valid` must fail (`BLOCKED`). Close the
   throwaway PR.

## Stuck-PR migration (PRs 135, 136, 141)

For each of [PR 135](https://github.com/JamesMillerBlog/agent-tools/pull/135),
[PR 136](https://github.com/JamesMillerBlog/agent-tools/pull/136), and
[PR 141](https://github.com/JamesMillerBlog/agent-tools/pull/141) after the admin commit lands:

1. Close and reopen the PR on its **unchanged head SHA** (no new commit, no re-attestation, no
   re-grant while the existing passkey grant is unexpired).
2. `self-gate.yml` subscribes to `pull_request: [reopened]`, so GitHub builds a fresh merge ref with
   the newly landed workflow and the native `sdlc / grant-valid` job executes in the newest `sdlc`
   suite, reads the existing live grant, and passes: `mergeStateStatus === CLEAN`.
3. Merge via `bin/merge-pr.sh` (it re-verifies the grant, exception grant, and
   `contract-gate-enrolled` live from `main`, and now accepts the native job run).
4. *Fallback* (only if GitHub reuses a stale merge ref without the new workflow on reopen): merge
   `main` into the PR branch via the container route, re-attest, and re-grant the new head.

## Overlap with PR 145 (JAM-391 `patches/revert-exception-grant/agent-tools.patch`)

[PR 145](https://github.com/JamesMillerBlog/agent-tools/pull/145) carries
`patches/revert-exception-grant/agent-tools.patch`, which also touches
`.github/workflows/grant-valid.yml` and `bin/merge-pr.mjs` (plus `bin/grant-valid.mjs`). Both
bundles were generated against the same `main` (`f82668f`) and were checked by applying both to a
temp copy in both orders:

- **`.github/workflows/grant-valid.yml` (CONFLICTS):** PR 145's hunk edits the `sdlc-grant-exception-v1 `
  markers inside the current `concurrency.group` / `jobs.recheck.if` expressions, which this bundle
  fully rewrites (new name, rerun-only triggers, `actions: write`). Neither order applies cleanly:
  JAM-394 first makes PR 145's grant-valid.yml hunks fail `git apply --check` (context gone), and
  PR 145 first makes this bundle's grant-valid.yml hunks fail (context gone). If both land, the
  surviving file must be reconciled by hand: after JAM-394's rewrite, delete the three
  `sdlc-grant-exception-v1 ` `contains(...)` matches (concurrency group and `if`) and keep the
  `sdlc-grant-v2 ` ones; the runtime script is untouched by PR 145.
- **`bin/merge-pr.mjs` (no textual conflict):** PR 145 removes the exception-grant imports,
  `verifiedExceptionGrantExists()` and its `doMerge()` call; this bundle only adds
  `isNativeActionsJobRun()` and one condition inside `hasCompetingGrantRuns()`. The hunks do not
  overlap and both orders apply cleanly to a temp copy.
- **Recommended order:** land JAM-394 first (it is the merge-box fix; PR 145's PR itself is
  currently BLOCKED by JAM-387), then rebase PR 145's grant-valid.yml cleanup onto the rewritten
  file as above. `bin/grant-valid.mjs` (PR 145 only) is untouched by this bundle, but note PR 145
  removes `touchedExceptionPaths`/`evaluateExceptionGrant` from the image on its rebuild, while the
  native job script imports them — coordinate the two landings so the image and workflows stay in
  sync.

## Rollback

Single admin commit revert; no external state (ruleset, image, `bin/grant-valid.mjs`) changes:

```sh
git revert <admin-commit-sha>
# or, before committing:
git apply -R patches/grant-native/agent-tools-workflows.patch
git apply -R patches/grant-native/bin-merge-pr.patch
npm test
```

After rollback, `bin/merge-pr.mjs` accepts only the legacy `grant-valid:<pr>:<head>` synthetic
runs again (the native-job acceptance is reverted with everything else), and the retired
`grant-valid.yml` producer is restored. A head that already carries a native `sdlc / grant-valid`
job run is then rejected as a competing run by the reverted merger, so affected PRs recover by
moving to a fresh head: push a new commit (or merge `main` via the container route), re-attest,
and re-grant the new head. Heads that only ever had legacy synthetic runs keep working unchanged.
