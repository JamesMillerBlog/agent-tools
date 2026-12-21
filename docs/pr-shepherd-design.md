# Deterministic PR shepherd — Keith item 83 (SPEC ONLY)

Status: design and executable acceptance specification; no updater implemented.

## Current implementation

- `src/commands/pr.js:231-281`, `sdlc pr shepherd <n>`: polls head check runs (`filter=latest`), commit statuses, reviews and review threads; rejects conflicts, unresolved/unreplied threads and changes requested; rechecks head before reporting readiness. Sleeps until timeout for pending checks/unknown mergeability. It never fetches main, merges/rebases a branch, pushes, lists all open PRs, or wakes a conflict worker.
- Its `READY` result is not GitHub `mergeStateStatus=CLEAN`: `mergeable=true, mergeable_state=blocked` can still pass. It does not enumerate required checks/apps, and does not compare base SHAs. This is a separate readiness gap, not evidence of automatic synchronization.
- `bin/sync-main.sh` fast-forwards a clean local **main** checkout only. It intentionally exits 1 to skip an Orca precheck's model invocation. It does not update PR branches.
- `src/commands/push-from-container.js` / `bin/push-from-container.sh` transfers a committed local branch by git bundle/stdin into a fresh recipe container. `sdlc pr open` performs privacy scanning, pushes as the repository-scoped App, and updates the PR body/attestation. Host GitHub credentials are stripped. It supports publication, not an automatic update loop.
- `bin/lib/container.mjs` already provides credential-stripping and disposable recipe-container plumbing. `bin/lib/pr-ready-app.mjs` supplies App-authenticated readiness reads, excluding grant-valid when preparing approval.
- `bin/grant-request.mjs` resolves heads, checks readiness, then constructs/displays the grant URL. It currently has no base synchronization barrier, and does not re-resolve heads between readiness and displaying the URL. The receiver later rejects a grant whose head changed; rejection is defensive, not the requested pre-link synchronization.
- `bin/merge-pr.mjs` waits/checks and can request a fresh grant-valid evaluation; it is not a PR branch updater. It must not be used to merge in this task.

## Proposed execution boundary

Run one deterministic host supervisor per repository from a trusted checkout: proposed `bin/shepherd-prs.mjs --repo OWNER/REPO --once` and scheduled reconciliation mode. An Orca automation precheck or host launchd/systemd timer invokes it without an LLM; a main-push event can enqueue immediate reconciliation through an existing external scheduler. Poll/reconcile is the fallback after restart or missed events. No GitHub workflow edits needed. Installing/enabling the host schedule is an explicit operator step, not delivered here.

Proposed CLI surface inside the container: `sdlc pr shepherd <n> --sync-base` and `sdlc pr shepherd --all --sync-base`; retain today's read-only behavior without the new flag. The host entry point wraps this fixed code, never an agent prompt. Test seam `notifyConflict` carries a deduplicated conflict event to the owning-agent notifier; it is not a model call inside the synchronizer.

Host supervisor does read-only discovery, orchestration, bounded retry and redacted journals. All fetch/merge/commit/privacy scan/push/attest operations run as `agent` in a recipe container with repository-scoped App authentication. Reuse existing `withContainer`/recipe provisioning and the same privacy-gated `sdlc pr open` publication path used by `push-from-container.sh`; do not introduce host `git push`, host `gh` writes, personal credentials, REST merge, or a second credential route. For remote branches, fetch directly inside the container; the host bundle helper is for local commits, not a requirement to copy remote branches through the host. Reuse PR prose and ticket/REQ metadata; never replace human-authored body text with synthetic placeholders.

## State machine

1. Acquire per-repo process lock; paginate all open PRs targeting main. Select explicitly enrolled, same-repository agent PRs (App author plus recorded opt-in/ownership), never arbitrary human PRs, forks, drafts, main itself or protected branches. App identity alone must not authorize unrelated branches. Journal excluded PRs with reasons.
2. Snapshot main SHA and PR head/ref/repository. Acquire per-PR lock. Fetch both exact refs into isolated scratch checkout. Reject dirty state; do not stash/reset a user's workspace. If main is already ancestor of head, emit `CURRENT` without a commit or push.
3. Default **merge main into feature branch**, preserving head history and avoiding force-push. Use fixed trusted git argv, disable repository hooks and external merge drivers, never execute PR code. Treat PR metadata as data, not shell. Rebase is out of initial scope because published-head rewriting requires additional authority and concurrency safeguards.
4. If merge fails, inspect unmerged index entries. Only actual unmerged paths => `CONFLICT`. Abort scratch merge, publish no partial state, suppress grant and wake owning agent once per `(repo, PR, head, main)` conflict tuple. A command failure without unmerged paths => `ERROR`, not conflict: redacted operational report/retry, no model wake. Conflict path names go through privacy screening.
5. Privacy-scan new merge range and updated PR body; use existing App push path with **non-forced** ref update and fresh container attestation for resulting head. Main may change protected files legitimately: inherited main commits must not be misclassified as a worker modifying locked paths, but PR-relative-to-current-main changes remain checked. Never patch protected paths to make synchronization pass.
6. Re-read remote head immediately before publication; if another actor changed it, abandon scratch result and retry from new head, bounded. Normal non-fast-forward rejection is also a race, not conflict. Do not overwrite another worker's commits. Re-read main after publication; if it moved, reconcile again. Cap attempts/time and return `RACE`/pending without grant when convergence fails.
7. Wait for required current-head checks with app matching, unresolved reviews and threads. Evaluate all applicable required contexts/suites, not a globally collapsed name; do not let a newer success hide an independently required failure. Ignore neither missing checks nor unknown mergeability. Separate pre-grant readiness (excludes grant-valid) from post-grant GitHub merge readiness. No merge operation occurs.
8. Emit durable `{repo, pr, head, base, status, grantReady}` results. `UPDATED`/`CURRENT` alone do not imply grantReady. Pending/failed checks, conflict, API/auth/privacy errors, races or unresolved reviews suppress approval links. One conflicted PR must not prevent updating independent eligible PRs, but a batch approval request containing it must fail closed.

## Approval barrier

Before `grant-request` displays any URL, run the same reconciliation/readiness barrier for **every requested entry**. Proposed injectable test seam: `deps.synchronize(repo, prs)` returning a `Map<number, {status,head,base,grantReady,reasons}>`. Production default calls deterministic container supervisor; absence/failure of a verdict is refusal, never fallback to old polling.

Resolve actual heads **after** synchronization, compare them with returned verdicts, and recheck both head and base immediately before URL construction. A caller-pinned `@sha` that became stale must fail explicitly; never silently approve another SHA. Refuse link emission if either snapshot changed; bounded resync may retry. Persist/display only verified current heads; any previously minted approval is invalid for updated head. Existing grant verification and receiver head checks remain unchanged. This reduces but cannot eliminate a post-display race: retain receiver/merge-time exact-head validation, never auto-renew or reuse old signed grants.

No human grant should be requested simply to finish pre-grant readiness. A branch update after a grant requires a new explicit grant for the new head.

## Acceptance specification and execution

`test/pr-shepherd-spec.test.js` contains:

- passing characterization that today's shepherd only reads and can report READY while GitHub says blocked;
- passing characterization that `--sync-base` is currently unsupported;
- expected-red (`it.fails`) acceptance cases for automatic merge/push, idempotence, real conflict-only wake, operational failure, races, batch discovery and App-only execution;
- expected-red integration cases proving grant-request needs the barrier, new-head resolution and fail-closed conflict/error handling before displaying links;
- passing pending-readiness negative control.

Expected-red cases are deliberately explicit executable specification, not a claim that any updater exists. They stay visible in normal Vitest runs without making unrelated CI red. When implementation is authorized, remove `.fails` and satisfy assertions; an unexpected pass intentionally fails until the spec is promoted. First run records actual missing-feature reason (`UsageError` / exit 2 for unsupported sync flag), not an import/module failure. All network/git/receiver effects are injected, no real push, key, token, grant or model invocation occurs in tests.

Implementation follow-up must add real local-git integration tests: diverging branches cleanly merge; actual unmerged index produces exactly one wake; merge-driver/hooks are not executed; fresh post-merge attestation; normal push rejection after concurrent head change; lock/restart recovery; full pagination and conflict isolation; no old-head/base approval link. Test doubles here specify API ordering, but cannot prove those runtime mechanics.

## Authority / risks

No feature code, workflow edits, rule changes, merges or schedule deployment in this PR. New CLI support and grant-request integration are ordinary subsequent code work. Workflow trigger/concurrency fixes and any ruleset patch require separately authorized administrator work because those paths/settings are locked to this worker. Never weaken required checks to declare readiness. New branch heads invalidate existing grants and require fresh checks/attestation; automatic merges also consume CI and may hit API limits, so coalesce main events and cap retries.
