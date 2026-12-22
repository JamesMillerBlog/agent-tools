# JAM-373 Design: Waiting (`in_progress`) State for `sdlc / grant-valid` & Already-Granted Display

**Status:** Design only (no locked paths edited, no runtime changes yet)
**Ticket:** JAM-373
**Repositories:** `JamesMillerBlog/agent-tools` (`main`) and `JamesMillerBlog/blog` (`main`)
**Required check name (MUST NOT CHANGE):** `sdlc / grant-valid` (GitHub Actions app `integration_id: 15368`)

## Problem Statement

Today, both repositories run a native `pull_request` job named `sdlc / grant-valid` inside `.github/workflows/self-gate.yml` (`agent-tools`) and `.github/workflows/sdlc.yml` (`blog`). When no passkey grant exists yet for the current head commit, that job exits non-zero and reports **`failure`**, even though nothing is broken — the PR is simply waiting for James to approve it.

This causes three problems:
1. **Noisy red CI:** Every open PR looks broken before anyone has even asked for a grant.
2. **Real problems look identical to "waiting":** A bad signature, expired grant, stale-head grant, malformed/forged grant comment, shared-head ambiguity, or API error all produce the same red `failure` state (and `evaluatePasskeyGrant()` currently collapses every failure reason into `'no current-head grant'`).
3. **Grant page lacks already-granted awareness:** The grant page does not verify existing `sdlc-grant-v2` comments against `rules/grant-credential.json`, so it can re-offer PRs that already have a valid current-head grant.

### Requirements (Fail Closed)

- Before a grant exists for the current head, `sdlc / grant-valid` must show **waiting / pending**, not failed.
- It must become **`success`** **only** when a valid, unexpired, head-bound `sdlc-grant-v2` passkey grant exists for the current PR head SHA (and no ambiguity/API failure occurred).
- It must become **`failure`** **only** on a real problem: bad signature, expired grant, head SHA mismatch (stale grant for an older head), malformed/forged grant comment, missing/invalid credential on the default branch, shared-head ambiguity, or API error.
- While pending/waiting, `sdlc / grant-valid` must **BLOCK merge**.
- Missing or unreachable data must **never** yield `success` (fail closed).
- The required check name `sdlc / grant-valid` and its `integration_id: 15368` pin in both rulesets must stay **identical**.

---

## Current Baseline (Verified Read-Only, 2026-12-22)

### Active Rulesets (`gh api` read-only, 2026-12-22T11:47Z)

| Repo | Ruleset ID | Name | Enforcement | `sdlc / grant-valid` Rule | Strict Up-to-Date | Bypass Actor |
|---|---:|---|---|---|---|---|
| `JamesMillerBlog/agent-tools` | `30002657` | `agentic-sdlc` | `active` | Required, `integration_id: 15368` | `false` | RepositoryRole `5` (`always`) |
| `JamesMillerBlog/blog` | `29987160` | `agentic-sdlc` | `active` | Required, `integration_id: 15368` | `false` | RepositoryRole `5` (`always`) |
| `JamesMillerBlog/blog` | `14477645` | `standard` | `active` | (none — PR/thread/code quality rules) | n/a | RepositoryRole `5` (`always`) |

Other required contexts remain unchanged:
- `agent-tools`: `sdlc / gate`, `test`, `GitGuardian Security Checks`, `sdlc / grant-valid` (`integration_id: 15368`).
- `blog`: `sdlc / gate`, `Dependency Audit`, `Secret Scan`, `GitGuardian Security Checks`, `sdlc / grant-valid` (`integration_id: 15368`).

### Current Workflow & Verifier Layout

- **`.github/workflows/self-gate.yml`** (`agent-tools`) / **`.github/workflows/sdlc.yml`** (`blog`):
  - `pull_request` (`opened`, `synchronize`, `reopened`, `edited`), read-only permissions (`contents: read`, `packages: read`, `pull-requests: read`).
  - Runs native job `grant-valid` (`name: sdlc / grant-valid`) inside pinned container image `ghcr.io/jamesmillerblog/agent-tools/sdlc@sha256:7c006650...` (`agent-tools`) / `...@sha256:c803f144...` (`blog`).
  - Imports `githubClient`, `loadCredential`, `paginated`, `evaluatePasskeyGrant`, `MAX_COMMENT_PAGES` from `/opt/agent-tools/bin/grant-valid.mjs`.
  - Throws `Error('No valid current-head passkey grant')` on any invalid/absent result → job concludes `failure`.
- **`.github/workflows/grant-valid.yml`** (both repos — "SDLC grant job recheck"):
  - Runs from default branch on `issue_comment` (`created`, `edited`, `deleted`), `workflow_run` (`workflows: ['sdlc']`, `types: [completed]`), `schedule` (`*/5 * * * *`), `workflow_dispatch`.
  - Permissions: `contents: read`, `packages: read`, `pull-requests: read`, `actions: write` (no `checks: write`).
  - Only reruns completed `failure`/`cancelled` native `sdlc / grant-valid` jobs; never touches `success`.
- **`bin/grant-valid.mjs`** (locked in both repos):
  - Already contains `checkPullRequest()`, `newestRun()`, `githubClient()`, `loadCredential()`, `evaluatePasskeyGrant()`, and `main()`.
  - Currently `evaluatePasskeyGrant()` returns `{ valid: false, reason: 'no current-head grant' }` for **every** failure (missing comment, expired, bad signature, SHA mismatch, malformed payload). It discards `result.reason` and `result.detail` from `src/lib/grant.js`.
  - Currently `checkPullRequest()` explicitly avoids creating `in_progress` check runs (a prior design choice from `patches/mergefix/`).
- **`src/lib/grant.js`** (normal path):
  - Already returns distinct structured failure reasons: `malformed`, `input_too_large`, `too_many_entries`, `duplicate_entries`, `unsorted_entries`, `repo_mismatch`, `pr_mismatch`, `sha_mismatch`, `expired`, `exp_too_far`, `unknown_key`, `credential_id_mismatch`, `unsupported_key`, `bad_signature`, `bad_type`, `cross_origin`, `origin_mismatch`, `challenge_mismatch`, `rpid_hash_mismatch`, `user_not_present`, `user_not_verified`.
- **`src/lib/grant-comment.js`** (normal path):
  - `extractGrantLines(body, max)` extracts both hidden `<!-- sdlc-grant-v2 <b64url> -->` and raw `sdlc-grant-v2 <b64url>` lines. Visible text is cosmetic only.
- **Grant posting:**
  - `relay/worker.js` posts `formatGrantComment(...)` as the GitHub App after verifying via `verifyGrant()`.
  - `bin/grant-post.mjs` posts via recipe container as the GitHub App after re-verifying against `rules/grant-credential.json` on `main` and live PR heads.
- **Grant page:**
  - `grant-page-src/grant.js` loads PR metadata and check runs via `relay/private-page.mjs` (`/api/github/...`), which uses an installation token minted per request and projects only whitelisted fields (currently `pulls/:n` and `commits/:sha/check-runs?per_page=100`).
  - `patches/proofs-activation-v3/grant-page-contract-check.patch` adds contract-gate enrollment and ticket verification to `grant-page-src/grant.js`.

---

## (1) How GitHub Treats Each Candidate for a Required Check

Evidence combines official GitHub Docs behavior and live read-only API observations from this repository.

| Candidate | GitHub Ruleset / Merge Behavior | Blocks Merge? | Satisfies `integration_id: 15368`? | Verdict |
|---|---|---|---|---|
| Check run with `status: 'in_progress'` or `'queued'` and no `conclusion` | Non-completed check run is treated as pending; ruleset keeps PR `BLOCKED` until a `completed` passing run exists. | **Yes** | **Yes** (when created via `GITHUB_TOKEN` in Actions) | **Allowed** |
| Check run / job concluding `neutral` | Per GitHub Docs ("Troubleshooting required status checks"), GitHub treats `success`, `skipped`, and `neutral` as **passing** for required checks. | **No** | Yes | **FORBIDDEN** |
| Job concluding `skipped` (job-level `if:`) | A job skipped via an `if:` condition inside a workflow reports `skipped`, which GitHub treats as **passing** for required checks. | **No** | Yes | **FORBIDDEN** |
| Whole workflow skipped (path/branch filter or `[skip ci]`) | No check run is created at all; required check stays `Expected`/pending indefinitely. Cannot transition to `failure` on invalid grant. | Yes | N/A | **Unsuitable** |
| Commit Status API `state: 'pending'`, context `sdlc / grant-valid` | Pending commit status blocks merge. However, commit statuses do not belong to a check suite / GitHub App `integration_id` check-run pin in the same way, and per GitHub Docs, if both a commit status and a check run share the same name, **both** must pass. | Yes (if unpinned) | **No / fragile** with `integration_id: 15368` | **Rejected** |
| Two check runs with the same name (`sdlc / grant-valid`) | See live evidence below: behavior differs between same-suite reruns and separate suites. Never intentionally emit two check runs with the same name. | Depends on suite/attempt | Yes (if both 15368) | **Must avoid** |

### Live Repository Evidence (Observed 2026-12-22T11:47–11:48Z, Read-Only)

On `JamesMillerBlog/agent-tools` PR #121 (head `bcaaa706e6bc765521fba7c3ab7a53969de4a60e`), fetched via `gh api`:

- REST `commits/bcaaa706.../check-runs?check_name=sdlc%20%2F%20grant-valid&filter=all&per_page=100` at `2026-12-22T11:47:59Z`:
  - `157560301493` (suite `137873971011`, run `51032633754`, `10:20:53Z`–`10:21:14Z`): `completed / failure`, app `15368`
  - `157561407117` (suite `137874017596`, run `51032651447`, `10:22:18Z`–`10:22:41Z`): `completed / failure`, app `15368`
  - `157562833398` (suite `137874017596`, run `51032651447`, `10:24:25Z`–`10:24:42Z`): `completed / failure`, app `15368`
  - `157617489071` (suite `137874017596`, run `51032651447`, `11:47:02Z`–`11:47:23Z`): `completed / success`, app `15368`
- GraphQL `statusCheckRollup` + `mergeStateStatus` at `2026-12-22T11:48Z`:
  - Returned **both** `157560301493` (`COMPLETED / FAILURE`, `isRequired: true`, suite `137873971011`) and `157617489071` (`COMPLETED / SUCCESS`, `isRequired: true`, suite `137874017596`).
  - `mergeStateStatus` was **`CLEAN`**.

**Historical caution (`patches/grant-job/README.md`, 2026-12-21 & `docs/pr-blocked-investigation.md`):**
- On 2026-12-21, PR #69 had an API-created synthetic `sdlc / grant-valid` check run appended into the `pr-artifacts` Actions suite after suite completion. GraphQL reported rollup `SUCCESS`, yet GitHub's merge box reported `mergeStateStatus=BLOCKED` with `sdlc / grant-valid: Expected`. The root cause of that GitHub merge-box discrepancy was **unproven**.
- On PR #61, two failed `sdlc / gate` runs in separate suites blocked merge despite a third passing suite.
- Therefore, **designing Option A requires mandatory throwaway-PR acceptance** (no merge) verifying `mergeStateStatus=BLOCKED` while `in_progress`, and `mergeStateStatus=CLEAN` once updated to `completed/success` — before rolling out to `blog` or removing the fallback.

### GitHub Docs References

- [Troubleshooting required status checks](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/collaborating-with-repositories-with-code-quality-features/troubleshooting-required-status-checks) — `success`, `skipped`, and `neutral` pass; `in_progress`/`queued` block; skipped workflow (path/branch filter) stays pending forever; commit status + check run with same name must both pass.
- [About status checks](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/collaborating-with-repositories-with-code-quality-features/about-status-checks) — check runs attach to commit SHAs and are pinned to `integration_id` in rulesets.

---

## (2) Candidate Designs & Evaluation

### Candidates

- **Option A — Trusted default-branch workflow writes a Checks API run `sdlc / grant-valid` (`in_progress` while waiting, `completed/success` or `completed/failure` otherwise); PR job renamed or removed.**
  - Default-branch workflow `.github/workflows/grant-valid.yml` runs on `workflow_run` (when `sdlc` finishes or is requested), `issue_comment` (`created`/`edited`/`deleted`), `schedule` (`*/5 * * * *`), and `workflow_dispatch` with `checks: write`.
  - No `pull_request_target` (GitHub restricts it on public repos by default; `contract-gate.yml` is a separate narrow exception).
  - PR workflow (`self-gate.yml` / `sdlc.yml`) does **not** emit a check run named `sdlc / grant-valid` — so there is **exactly one** check run with that name.
  - While no grant comment exists for the head SHA, `grant-valid.yml` creates (or keeps) a check run named `sdlc / grant-valid` with `status: 'in_progress'`, `output: { title: 'Waiting for grant', summary: 'No sdlc-grant-v2 comment found for head <short>. Approve on the grant page to continue.' }`.
  - When a grant exists and is valid, it PATCHes that same check run (if `in_progress`) to `status: 'completed', conclusion: 'success'`.
  - When any real problem exists (bad signature, expired, SHA mismatch, malformed/forged grant comment, credential error, ambiguous head, API error), it creates/PATCHes the check run to `status: 'completed', conclusion: 'failure'` with the exact structured reason.

- **Option B — Commit Status API (`POST /repos/{repo}/statuses/{sha}` with `state: 'pending'`, `context: 'sdlc / grant-valid'`).**
  - Rejected: incompatible with `integration_id: 15368` check-run pinning in rulesets 30002657 and 29987160 without weakening the ruleset; also lacks structured `output.title`/`output.summary` and risks double-context collision with any Actions job.

- **Option C — Native `sdlc / grant-valid` job stays running (polls/sleeps) until a grant arrives.**
  - Rejected: GitHub-hosted runner max job timeout is 6 hours (current workflow `timeout-minutes: 10`). PRs routinely wait hours or days for human approval. Consumes runner minutes continuously while idle, hits timeout → flips to `failure` anyway, and still fails to distinguish waiting from errors cleanly.

- **Option D — Native job concludes `neutral` (or `skipped` via `if:`).**
  - **FORBIDDEN:** GitHub treats `neutral` and `skipped` as **passing** required status checks. Any PR without a grant would immediately become mergeable.

### Evaluation Matrix

| Criterion | Option A (Checks API `in_progress`) | Option B (Commit Status `pending`) | Option C (Sleep/Wait Job) | Option D (`neutral` / `skipped`) |
|---|---|---|---|---|
| Blocks merge while waiting? | **Yes** (`status: in_progress` blocks ruleset) | Yes (if unpinned) | Yes (until timeout) | **NO (FORBIDDEN)** |
| Required check name `sdlc / grant-valid` unchanged? | **Yes** | Yes | Yes | Yes |
| Preserves `integration_id: 15368` pin? | **Yes** (`GITHUB_TOKEN` = Actions app 15368) | **No / fragile** | Yes | Yes |
| Writer permissions / forgery resistance | **Strong**: `checks: write` only in default-branch workflow; `pull_request` jobs stay `contents:read, pull-requests:read` | Same as A | Read-only (no `checks: write`) | Read-only |
| `pull_request_target` needed? | **No** (`workflow_run` + `issue_comment` + `schedule`) | No | No | No |
| Re-run on grant comment (`created`/`edited`/`deleted`)? | **Yes** (seconds via `issue_comment` + per-PR concurrency slot) | Yes | Needs external cancel/poll | Yes |
| New head SHA after success | **Resets to `in_progress`** (new SHA has no valid grant) | Resets to `pending` | Resets on new run | Unsafe |
| Expiry (`exp`) after success | Cron / `issue_comment` / `workflow_run` can transition an expired `success` to `completed/failure` (see §5 decision) | Same | Same | Unsafe |
| Races / concurrency | Per-PR concurrency slot for `issue_comment`; `sweep` slot for cron/dispatch/`workflow_run`; PATCH existing `in_progress` run instead of spawning duplicates; re-read PR head before writing | POST appends new status | High contention | Unsafe |
| Stale success on old head | Check runs attach to commit SHA; old head's `success` never applies to new head | Same | Same | Unsafe |
| Runner cost / timeouts | **Low** (job exits in ~10s leaving check run `in_progress`) | Low | **Unacceptable** (6h max, billed idle) | Low |
| Interaction with `bin/merge-pr.sh` / Patricia | **Needs small update**: `bin/merge-pr.mjs` currently loops waiting on any non-completed `grant-valid` check run (lines 195–204); must detect `output.title === 'Waiting for grant'` and exit `BLOCKED` immediately instead of timing out | Needs update | Blocks | Breaks safety |
| Interaction with `contract-gate` (enrolled PRs) | Orthogonal: `contract-gate` uses `pull_request_target` and emits `contract-gate-enrolled` / `contract-gate-not-enrolled` | Orthogonal | Orthogonal | Orthogonal |
| Interaction with grant page | Compatible: grant page should NOT rely on check-run text anyway (see §4) | Compatible | Compatible | Unsafe |
| `blog` deployment pattern | Uses pinned image OR `base-tools` checkout at `ref: ${{ github.sha }}` (JAM-369 / `proof-replay.yml` pattern); see below | Same | Same | N/A |

### Note on `blog` Base-Tools Checkout vs Pinned Image

Currently both `agent-tools` and `blog` import `/opt/agent-tools/bin/grant-valid.mjs` from the pinned immutable container image (`ghcr.io/jamesmillerblog/agent-tools/sdlc@sha256:...`). For JAM-373, `blog` has two clean options:
1. **Recommended (matches existing `grant-valid.yml`):** Rebuild/pin the immutable `sdlc` image once the `agent-tools` changes land, and update `blog`'s digest pin in `blog`'s admin patch. Zero extra checkout step, verifier code comes from the signed/pinned image.
2. **Alternative (JAM-369 / `proof-replay.yml` pattern):** Check out `JamesMillerBlog/agent-tools` into `base-tools` at a pinned SHA with `persist-credentials: false` and import `./base-tools/bin/grant-valid.mjs`. Useful if `grant-valid` needs to iterate faster than image rebuilds, though it requires `contents: read` access to `agent-tools` if private (both repos are public today).

### Critical Risk Mitigation for Option A (PR #69 Regression Check)

Because PR #69 previously saw `mergeStateStatus=BLOCKED` with `sdlc / grant-valid: Expected` when a synthetic check run was appended to the `pr-artifacts` Actions suite, **Option A must NOT be rolled out blindly**. Its acceptance gate on a throwaway PR (never merged) MUST verify:
1. With no grant: `sdlc / grant-valid` is `in_progress`, `output.title = "Waiting for grant"`, `app.id = 15368`, and GraphQL `mergeStateStatus = BLOCKED`.
2. With a valid grant comment: the **same** check run transitions via `PATCH` to `completed / success`, and GraphQL `mergeStateStatus = CLEAN`.
3. Push a new commit without a grant: new head shows `in_progress` ("Waiting for grant") and `mergeStateStatus = BLOCKED`.
4. **If step 2 shows `Expected` / `BLOCKED` despite `completed / success`**, STOP — Option A hits the same GitHub suite-identity quirk as PR #69. Record the suite ID, check run ID, and timestamp; do not weaken rulesets. (Fallback: keep the native job and accept `failure` on no-grant until GitHub explains the suite discrepancy, or test whether running `grant-valid.yml` on `workflow_run` targeting `sdlc` attaches the suite cleanly.)

---

## (3) Recommended Design: Option A

### State Machine

```mermaid
stateDiagram-v2
    [*] --> Evaluating: PR opened / sync / reopened / edited / comment / cron
    Evaluating --> Pending: No sdlc-grant-v2 comment candidates for PR
    Evaluating --> Success: Valid unexpired grant matching repo, PR, head SHA (unique head)
    Evaluating --> Failure: Real problem (bad_signature, expired, sha_mismatch, malformed, ambiguous_head, credential_unavailable, api_error)

    Pending --> Evaluating: issue_comment (created/edited/deleted) or cron
    Pending --> Pending: New head SHA (old SHA stays untouched)
    Success --> Pending: New head SHA pushed (evaluated on new SHA)
    Success --> Failure: Grant expired or deleted/corrupted (if expiry re-check enabled — see §5)
    Failure --> Evaluating: New grant comment posted/edited/deleted or cron
    Failure --> Pending: New head SHA pushed (if no grant candidates exist for new head)
```

### Classification Rules (Fail Closed)

**Crucial distinction:** Today `evaluatePasskeyGrant()` returns `{ valid: false, reason: 'no current-head grant' }` for everything. We extend it (keeping backwards-compatible return shape, adding `state: 'pending' | 'valid' | 'invalid'` and `code` / `detail`):

1. **No `sdlc-grant-v2` lines found** in any comment on the PR → `state: 'pending'`, `title: 'Waiting for grant'`, `summary: 'No passkey grant found for head <short>. Approve on the grant page.'`
   - Wait: what about a *comment containing a grant for an OLD head SHA* (after a new commit is pushed)?
   - **Decision:** See §5 (Decision 1). Recommended behavior:
     - When a PR has **only** valid-signature grants targeting an *older* head SHA (and none targeting the current head SHA), treat it as **`pending`** ("Waiting for grant — previous grant was for older head `<old>`, now void") **or** **`failure`** ("Head SHA mismatch"). The task prompt says: *"fails only for a real problem: bad or expired grant, head SHA mismatch (stale grant for an older head), malformed/forged grant comment"* and *"REQ-GV-5 failure on head mismatch"* + *"REQ-GV-9 new head resets to pending"*.
     - **How to satisfy both cleanly:**
       - A **new head pushed** with **no** grant targeting the new head: if there is a grant comment whose `sha` does **not** match `pr.head.sha` *and* the grant comment was posted for the current PR (`repo` + `pr` match):
         - On `synchronize` (new head) with a grant for an older head: if we treat `sha_mismatch` as `failure` unconditionally, then pushing a fixup commit to an already-granted PR immediately goes red (`failure`) instead of `pending`!
         - **Recommended rule (for James to confirm in §5):**
           - **No candidate lines at all** → `pending` (`in_progress`, "Waiting for grant").
           - **Candidate line fails `sha_mismatch` only** → compare `comment.created_at` against `head_commit.committer.date` (or track whether a newer commit arrived after the grant):
             - **Stale grant posted *before* the new head** → `pending` ("Waiting for grant — grant for older head `<old7>` is superseded").
             - **Grant explicitly submitted *for this PR after* the head commit with a wrong SHA** (e.g., stale/mismatched grant posted against current head) → `failure` (`sha_mismatch`).
           - **Candidate line fails `expired`** → `failure` (`expired`).
           - **Candidate line fails `bad_signature`, `malformed`, `credential_id_mismatch`, `origin_mismatch`, `challenge_mismatch`, `rpid_hash_mismatch`, `user_not_present`, `user_not_verified`, `repo_mismatch`, `pr_mismatch`, `exp_too_far`, `duplicate_entries`, `unsorted_entries`, `input_too_large`, `too_many_entries`** → `failure` with that exact reason code.
           - **Multiple open PRs share `head.sha`** → `failure` (`ambiguous_head`).
           - **`rules/grant-credential.json` missing/invalid on default branch** → `failure` (`credential_unavailable`).
           - **Any API error / timeout / >`MAX_COMMENT_PAGES` / >`MAX_VERIFY_ATTEMPTS`** → `failure` (`api_error` / `verification_limit`).
   - **Valid grant found for `(repo, pr, head)`** (even if older comments on the PR were expired/superseded for older heads) → `state: 'valid'`, `conclusion: 'success'`, `title: 'Human grant valid'`, `summary: 'Passkey grant verified from comment <id>, expires <ISO>.'`.
   - **Edge case:** What if a valid grant exists AND a later attacker posts a forged/malformed comment?
     - Because `evaluatePasskeyGrant` checks newest comments first and ignores author identity, **if any valid unexpired signature for `(repo, pr, head)` exists**, the attacker must **not** be able to DoS a validly granted PR into `failure`! Valid grant wins over unrelated junk comments.
     - Conversely, if **no** valid grant exists for `(repo, pr, head)` and a malformed/forged/bad-signature/expired comment is present, the check reports `failure` with that reason.

### Check-Run Lifecycle (Single Check Run, No Duplicates)

In `bin/grant-valid.mjs`:
- Query `GET /repos/{repo}/commits/{sha}/check-runs?check_name=sdlc%20%2F%20grant-valid&filter=all&per_page=100`.
- Filter to `name === 'sdlc / grant-valid' && app?.id === 15368`.
- **If `state === 'pending'`:**
  - If an `in_progress` run already exists on this SHA: **PATCH** only if `output.summary` changed (avoid noise/churn); otherwise **no-op**.
  - If no run exists (or latest is `completed/failure` and state transitioned back to `pending`): **POST** a new check run with `status: 'in_progress'`, `external_id: grant-valid:${number}:${sha}`, `output: { title: 'Waiting for grant', summary }`.
  - Never overwrite a `completed/success` run with `in_progress` unless the grant was explicitly revoked/expired (see §5 Decision 2).
- **If `state === 'valid'`:**
  - If latest run is already `completed/success`: **no-op**.
  - If an `in_progress` run exists: **PATCH** `/repos/{repo}/check-runs/{id}` to `status: 'completed', conclusion: 'success', completed_at, output`.
  - Else: **POST** a new check run with `status: 'completed', conclusion: 'success'`.
- **If `state === 'invalid'`:**
  - If latest run is already `completed/failure` with the same `output.summary`: **no-op**.
  - If an `in_progress` run exists: **PATCH** to `status: 'completed', conclusion: 'failure', completed_at, output`.
  - Else: **POST** a new check run with `status: 'completed', conclusion: 'failure'`.

**Why PATCH an existing `in_progress` run?** Keeps exactly one check run in the PR timeline when transitioning from "Waiting for grant" → "Human grant valid" or "Grant invalid".

### Files to Change (Locked / Grant Code vs Normal)

> **JAM-374 Note (Grant Code Policy):** Under the James-approved JAM-374 design, `protected-paths` will flag files rather than replace ticket `allowed-files`, **except** that gate and grant-check code itself — `relay/**`, `grant-page-src/**`, `bin/grant-valid.mjs`, `grant-valid.yml`, `self-gate.yml`/`sdlc.yml`, `contract-gate`, and `rules/**` — still requires an **admin patch step** (under `patches/grant-waiting/`) or a **second signal** (explicit approval of that PR by James).

| File | Repo | Classification | Change |
|---|---|---|---|
| `src/lib/grant.js` | `agent-tools` | Grant code (admin patch / second signal) | No breaking change (already returns structured reason codes). Optional export of reason constants. |
| `bin/grant-valid.mjs` | `agent-tools` | **LOCKED / Grant code** (admin patch under `patches/grant-waiting/`) | Extend `evaluatePasskeyGrant()` to return `state: 'pending' | 'valid' | 'invalid'`, structured `code`, `detail`, `commentId`, `commentCreatedAt`, `grantExp`. Update `checkPullRequest()` to manage `in_progress` → `completed` via POST/PATCH with no-op idempotency. |
| `.github/workflows/self-gate.yml` | `agent-tools` | **LOCKED / Gate workflow** (admin patch under `patches/grant-waiting/`) | Remove native `grant-valid` job (or rename to non-required `grant-eval` if diagnostics desired) so there is only **one** check named `sdlc / grant-valid`. |
| `.github/workflows/grant-valid.yml` | `agent-tools` | **LOCKED / Grant workflow** (admin patch under `patches/grant-waiting/`) | Restore `checks: write` (remove `actions: write`), run `bin/grant-valid.mjs` (from pinned image or `base-tools`) on `workflow_run` (`sdlc` completed/requested), `issue_comment` (`created`/`edited`/`deleted`), `schedule` (`*/5 * * * *`), `workflow_dispatch`. Keep per-PR concurrency slots (`pr-<n>`, `skip-<run_id>`, `sweep`). |
| `bin/merge-pr.mjs` | `agent-tools` | Normal | Treat `in_progress` check run with `output.title === 'Waiting for grant'` as "blocked waiting for grant" (exit 1 immediately with clear message) instead of polling until `--timeout`. |
| `.github/workflows/sdlc.yml` | `blog` | **LOCKED / Gate workflow** (admin patch under `patches/grant-waiting/`) | Remove native `grant-valid` job so only one check named `sdlc / grant-valid` exists. |
| `.github/workflows/grant-valid.yml` | `blog` | **LOCKED / Grant workflow** (admin patch under `patches/grant-waiting/`) | Restore `checks: write`, invoke updated `grant-valid.mjs` (pinned image bump or `base-tools` checkout at `ref: ${{ github.sha }}`). |
| `scripts/release/sdlc-workflow.test.mjs` | `blog` | Normal (atomic with blog patch) | Update assertions from native `grant-valid` job to trusted `checks: write` publisher workflow. |
| `test/grant-waiting*.test.js` | `agent-tools` | Normal | Failing-first tests for `REQ-GV-1..9` and `REQ-GP-1..8`. |
| `patches/grant-waiting/*` | `agent-tools` | Normal | Admin patches + expected YAML fixtures + README. |

### Test Plan (One Failing-First Test Per Requirement)

Each test is written **before** implementation and must fail against current `main`.

| ID | Requirement | Failing-First Test | Proof Format |
|---|---|---|---|
| **REQ-GV-1** | Pending without grant | `checkPullRequest()` with zero grant comments POSTs `status: 'in_progress'`, no `conclusion`, `output.title === 'Waiting for grant'`. | `vitest run` output showing test failure before patch, pass after + throwaway PR API JSON (`status: "in_progress"`, `conclusion: null`). |
| **REQ-GV-2** | Success with valid grant | `checkPullRequest()` with existing `in_progress` run and valid current-head grant comment PATCHes that run to `status: 'completed'`, `conclusion: 'success'`. | `vitest run` pass + throwaway PR API JSON (`conclusion: "success"`, same check run ID). |
| **REQ-GV-3** | Failure on bad signature | `checkPullRequest()` with tampered signature and no other valid grant produces `completed / failure` with `code: 'bad_signature'`. | `vitest run` pass + output summary containing `bad_signature`. |
| **REQ-GV-4** | Failure on expired | `checkPullRequest()` with validly signed but expired grant (`exp <= now`) produces `completed / failure` with `code: 'expired'`. | `vitest run` pass + output summary containing `expired`. |
| **REQ-GV-5** | Failure on head mismatch | `checkPullRequest()` with a grant comment for a different SHA (when submitted against current head per §5 rule) produces `completed / failure` with `code: 'sha_mismatch'`. | `vitest run` pass + output summary containing `sha_mismatch`. |
| **REQ-GV-6** | Stays blocking while pending | Throwaway PR with `sdlc / grant-valid` `in_progress` and all other required checks `success` reports GraphQL `mergeStateStatus === 'BLOCKED'`; `bin/merge-pr.mjs` exits `1` (blocked, does not merge, does not spin to timeout). | Timestamped `gh api graphql` output + `bin/merge-pr.mjs` exit code `1`. |
| **REQ-GV-7** | Name & app ID unchanged | YAML + runtime test asserts `CONTEXT === 'sdlc / grant-valid'`, no duplicate producer in `self-gate.yml`/`sdlc.yml`, `app.id === 15368`, rulesets `30002657` & `29987160` untouched. | `vitest run` + `gh api` ruleset diff empty. |
| **REQ-GV-8** | Cannot be forged by PR workflow | Workflow test asserts `self-gate.yml`/`sdlc.yml` have `contents: read, packages: read, pull-requests: read` only (no `checks: write`), no `pull_request_target` in `grant-valid.yml`, and `grant-valid.yml` never checks out PR head. | `vitest run` YAML parse check + `actionlint`. |
| **REQ-GV-9** | New head resets to pending | Mocked/live push of new commit SHA with no grant for new SHA produces `in_progress` ("Waiting for grant") on the new SHA while old SHA remains untouched; GraphQL `mergeStateStatus === 'BLOCKED'`. | `vitest run` + throwaway PR negative-control API JSON. |

### Migration / Rollout Order & Rollback

1. **Merge design PR** (this document). Align with James on §5 decisions.
2. **Build PR (normal paths):** Update `src/lib/grant.js` (if needed), `bin/merge-pr.mjs`, `relay/private-page.mjs`, `grant-page-src/grant.js`, tests (`REQ-GV-1..9`, `REQ-GP-1..8`), and admin patches under `patches/grant-waiting/`.
3. **Rebuild pinned `sdlc` image** (if using pinned image rather than `base-tools` checkout) and record new digest.
4. **Apply `agent-tools` admin patch atomically** (all 3 locked files together so there is never a window with 0 or 2 producers).
5. **Run throwaway-PR acceptance on `agent-tools`** (no merge): verify `REQ-GV-1`, `REQ-GV-2`, `REQ-GV-6`, `REQ-GV-9`, and confirm `mergeStateStatus=CLEAN` after valid grant. **Stop if `Expected` reproduces PR #69.**
6. **Apply `blog` admin patch atomically** (`sdlc.yml`, `grant-valid.yml`, `scripts/release/sdlc-workflow.test.mjs`).
7. **Run throwaway-PR acceptance on `blog`** (no merge).
8. **Deploy private grant page / relay** (`relay/deploy.sh`) with already-granted display.
9. **Rollback:** Revert the atomic admin commit (`self-gate.yml` + `grant-valid.yml` in `agent-tools`, `sdlc.yml` + `grant-valid.yml` in `blog`). Existing rulesets (`30002657`, `29987160`) never changed, so rollback is instant and requires no ruleset edit. Close/reopen any PR left with an `in_progress` synthetic run so the native job runs on it.

---

## (4) Scope Addition: Already-Granted Display on the Grant Page

The grant page must show PRs that **already have a valid grant for their current head commit** as **"Already granted"** (with when it was granted and expiry) instead of offering them for approval again.

### Single Source of Truth

- The grant page and `sdlc / grant-valid` must use the **same verification rules**:
  - `src/lib/grant.js` (`verifyGrant` / `parseGrantLine`)
  - `src/lib/grant-comment.js` (`extractGrantLines`)
  - `rules/grant-credential.json` from the repo's **default branch** (`main`).
- **The page MUST NOT trust check-run text/summary alone** (and must not trust visible comment text — only the signed `sdlc-grant-v2` payload).
- Check runs remain informational badges on each card (and contract-gate verification remains unchanged via `verifyContractGateAndTicket`).
- **Display + dedupe only:** Showing "Already granted" never skips enforcement. `sdlc / grant-valid` remains the merge gate.

### Per-PR UI States

| State | Condition (verified client-side with `verifyGrant` against `main` credential) | Displayed Info | Included in Sign Batch? |
|---|---|---|---|
| **Not granted** | Open, non-draft, contract gate ok, no valid/expired/stale grant for this PR | `State: open. Will be granted.` | **Yes** |
| **Already granted** | Valid, unexpired `sdlc-grant-v2` grant matching `(repo, pr, head.sha)` | Badge: `Already granted` + head short SHA + granted-at timestamp (comment `created_at` in UTC & local TZ) + expiry (`grant.exp` in UTC & local TZ) + note on author (App/comment author is informational only — signature is authority). **No sign option.** | **No** (excluded from batch challenge) |
| **Granted but head changed** | A grant exists with valid signature matching `(repo, pr)`, but `entry.sha !== head.sha` | Warning: `Grant for older head <old7> is void (current head is <new7>).` Offer to sign again. | **Yes** (if eligible) |
| **Expired** | A grant exists matching `(repo, pr, head.sha)`, signature valid, but `exp <= now` | Warning: `Previous grant expired at <exp>.` Offer to sign again. | **Yes** (if eligible) |
| **Check pending / failed / draft / closed / error** | Contract gate not green, PR closed/draft, head unreadable, credential unreadable, or comments truncated/unavailable | `REFUSED: <reason>` | **No** (refused) |

**Batch rules:**
- **Mixed batch** (some `Already granted`, some `Not granted`): Sign button reads e.g. `Approve N ungranted PR(s)` and the WebAuthn challenge covers **only** the ungranted entries (never re-signs already-granted PRs).
- **All-granted batch** (every PR is `Already granted`): Sign button is **hidden**, status reads `All pull requests already have a valid grant for their current head.`
- **Local request mode (`?entries=...`)**: If a PR in an explicit pinned request is already granted, keep the existing strict behavior or clearly show it's already granted (see §5).
- **Pre-sign re-check:** Right before calling `credentials.get(...)`, the page re-fetches every PR's head, re-runs `verifyContractGateAndTicket()` (when enabled), AND re-fetches comments / re-evaluates grant status so a grant posted in another tab or a head push aborts cleanly with nothing signed.

### Security & Operational Constraints

- **XSS safety:** Every timestamp, SHA, PR title, repo name, and comment author string is rendered strictly via `textContent` (no `innerHTML`).
- **Timezone formatting:** Format timestamps explicitly with UTC (e.g., `2026-12-22 11:47 UTC`) plus local browser time if available via `Intl.DateTimeFormat`, never ambiguous bare local times.
- **Forged comments:** Author login is **never** trusted; comments from non-owners or bots with fake text or invalid signatures are ignored unless a valid `sdlc-grant-v2` signature verifies against `rules/grant-credential.json`.
- **Pagination:** `relay/private-page.mjs` currently caps responses at `API_MAX_BYTES = 256 KB` and only exposes `pulls/:n` and `commits/:sha/check-runs?per_page=100`. To inspect comments + credential without hitting browser CORS or GitHub's 60/h anonymous rate limit, extend `PUBLIC_READ` in `relay/private-page.mjs` with:
  1. `GET /repos/JamesMillerBlog/(agent-tools|blog)/contents/rules/grant-credential.json?ref=main` (projected to credential fields only, cached briefly per isolate)
  2. `GET /repos/JamesMillerBlog/(agent-tools|blog)/issues/:n/comments?per_page=100&page=:p` (projected to `{ id, created_at, user: { login }, body }` — only comments containing `sdlc-grant-v2 `, bounded to `MAX_COMMENT_PAGES = 20`).
  - **Rate limits:** Keep `API_PER_IP = 90` / `API_GLOBAL = 300` per minute, or pre-aggregate server-side in `relay/private-page.mjs` into one endpoint `/api/github/repos/:owner/:repo/pulls/:n/grant-status` so a 10-PR batch costs **10 requests** instead of 30–200. (Server-side projection in `relay/private-page.mjs` is recommended — see §5.)
  - **No regression of refusal states:** Missing/unreachable credential, truncated comments, or API 5xx must never show `Already granted`; fail closed to `Could not verify existing grant status` (refuse signing or warn clearly depending on §5).

### Where the Code Lives (Locked / Grant Code per JAM-374 vs Normal)

Per JAM-374, `relay/**`, `grant-page-src/**`, `bin/grant-valid.mjs`, `grant-valid.yml`, and `rules/**` are treated as **grant code**: changes must land via admin patches under `patches/grant-waiting/` (or with James's explicit second-signal approval on that PR).

| File | Classification | Role |
|---|---|---|
| `src/lib/grant.js` | Grant code (admin patch / second signal) | Shared verifier (`verifyGrant`, `parseGrantLine`). |
| `src/lib/grant-comment.js` | Grant code (admin patch / second signal) | Shared extractor (`extractGrantLines`). |
| `relay/private-page.mjs` | **Grant code** (admin patch / second signal) | Adds read-only installation-token routes for `grant-credential.json` + PR comments (or aggregated `grant-status` endpoint) with bounded JSON projection. |
| `grant-page-src/grant.js` | **Grant code** (admin patch / second signal) | Verifies existing comments using shared verifier, renders 5 UI states, excludes already-granted PRs from batch signing, re-checks before `credentials.get()`. |
| `patches/proofs-activation-v3/grant-page-contract-check.patch` | Normal (patch artifact) | Rebase/keep aligned if contract-check patch applies on top of `grant-page-src/grant.js`. |
| `bin/grant-valid.mjs` | **LOCKED / Grant code** (admin patch) | Imports the exact same `src/lib/grant.js` + `src/lib/grant-comment.js` so parity is guaranteed. |
| `rules/grant-credential.json` | **Grant code / config** (admin patch / second signal) | Trusted verifier public key on `main` (no change needed for JAM-373). |

### Requirement List (`REQ-GP-1..8`, One Failing-First Test Each)

| ID | Requirement | Failing-First Test | Proof Format |
|---|---|---|---|
| **REQ-GP-1** | Already-granted shown with time | PR with valid current-head grant comment renders `Already granted` with short head SHA, granted-at time, and `exp` via `textContent`; no sign button for that card. | `vitest run` DOM/state assertion. |
| **REQ-GP-2** | Stale-head grant not shown as granted | PR with valid grant for older SHA `aaa...` and current head `bbb...` shows `Grant for older head aaa... is void` and remains signable. | `vitest run` assertion. |
| **REQ-GP-3** | Expired grant not shown as granted | PR with validly signed expired grant (`exp <= now`) shows `Expired` and remains signable. | `vitest run` assertion. |
| **REQ-GP-4** | Forged comment ignored | Non-owner comment containing fake visible text (`Grant from James...`) or invalid signature is ignored; PR stays `Not granted`. | `vitest run` assertion. |
| **REQ-GP-5** | Batch with mixed states | Batch of 1 `Already granted` + 1 `Not granted`: `sign()` calls `credentials.get()` with a challenge containing **only** the ungranted entry. | `vitest run` checking decoded challenge. |
| **REQ-GP-6** | All-granted batch not signable | Batch where every PR is `Already granted`: Sign button is `hidden === true`, calling `sign()` does not invoke `credentials.get()`. | `vitest run` assertion. |
| **REQ-GP-7** | Parity with `grant-valid` | Shared fixture table run through both `evaluatePasskeyGrant()` (`bin/grant-valid.mjs`) and the grant page classifier produces identical `valid` / `expired` / `sha_mismatch` / `none` verdicts for every fixture. | `vitest run` parity test table. |
| **REQ-GP-8** | No regression of refusal states | Closed, draft, unsupported repo, unreadable head, and failing contract-gate PRs remain `REFUSED` and unsignable. | `vitest run` existing + new cases. |

---

## (5) Open Risks & Decisions for James

1. **Decision 1 — Grant for older head SHA after a new commit (`synchronize`):**
   - When James grants commit `A`, then a worker pushes commit `B` (no grant for `B` yet), should `sdlc / grant-valid` on `B` show **`pending` ("Waiting for grant — grant for older head A is void")** or **`failure` (`sha_mismatch`)**?
   - *Recommendation:* `pending` when the older grant predates `B`, `failure` only when a grant comment is explicitly submitted with a mismatched SHA after `B` (or invalid signature / expired / malformed). Note: if James prefers *all* `sha_mismatch` cases to be `failure`, REQ-GV-5 and REQ-GV-9 need clarification.
2. **Decision 2 — Grant expiry *after* `success`:**
   - Today (`patches/grant-job/README.md`), an already-successful `sdlc / grant-valid` is **never** revoked by cron when `exp` passes; it stays green until the next `pull_request` event.
   - With Option A (`checks: write` in `grant-valid.yml`), the 5-minute cron *can* transition an expired `success` back to `completed/failure` (`code: 'expired'`). Should we enable automatic post-expiry revocation (stricter security, small risk of flipping a PR red right before merge) or keep the current no-revoke-until-next-PR-event policy?
3. **Decision 3 — `blog` verifier delivery:**
   - Keep using the pinned immutable `sdlc` image digest (current pattern in both repos), or switch `blog` to a `base-tools` checkout of `agent-tools` at a pinned SHA (JAM-369 / `proof-replay.yml` pattern)?
4. **Decision 4 — Grant page comment verification transport:**
   - Expose read-only `grant-credential.json` + paginated `comments` routes in `relay/private-page.mjs` (browser verifies with WebCrypto), **or** expose one aggregated `GET /api/github/repos/:owner/:repo/pulls/:n/grant-status` endpoint in `relay/private-page.mjs` that runs the exact same `src/lib/grant.js` verifier on the Worker (fewer round-trips, zero risk of browser rate-limit amplification, simpler CSP).
5. **Risk — GitHub merge-box `Expected` quirk (PR #69):**
   - Option A re-introduces a Checks API check run written by `grant-valid.yml`. The throwaway-PR acceptance test (no merge) is **mandatory** before rolling out to `blog`. If `Expected` reproduces, stop and escalate with run/suite IDs rather than weakening rulesets.
6. **Risk — `bin/merge-pr.mjs` blocking behavior:**
   - Until `bin/merge-pr.mjs` is updated to treat `Waiting for grant` as an immediate `BLOCKED` exit rather than a transient in-flight check, running `merge-pr.sh` on an ungranted PR will wait `--timeout` seconds (default 300s) before exiting 1.
