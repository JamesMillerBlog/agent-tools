# JAM-373 Design: Waiting (`in_progress`) State for `sdlc / grant-valid` & Already-Granted Display

> **REVERTED by JAM-391 (see ticket https://linear.app/james-miller-home-lab/issue/JAM-391).** The protected-files exception-grant mechanism described throughout this document — `sdlc-grant-exception-v1`, `EXCEPTION_GRANT_PREFIX`, `GATE_GRANT_EXCEPTION_PATHS`, `touchedExceptionPaths`, `extractExceptionGrantLines`, `verifyExceptionGrant`, `evaluateExceptionGrant`, the `exception_grant_missing` failure code, and the `'sdlc-grant-exception-v1 '` triggers in `.github/workflows/grant-valid.yml` — is removed by the admin patch `patches/revert-exception-grant/agent-tools.patch` (builder PR carrying the patch is a review record; Patricia lands it together with the mandatory `patches/revert-exception-grant/d4-protected-paths-and-locked.patch` (and JAM-390 only if it is ready) as one admin commit and one image rebuild, following `patches/revert-exception-grant/README.md`). **The reversion takes effect only after that combined admin landing and image rollout: until then the live validator and workflow still enforce the exception grant, and both a normal `sdlc-grant-v2` grant and a `sdlc-grant-exception-v1` grant are still required for exception-set PRs.** After the landing, gate-and-grant files are protected again by the single locked-path mechanism (`.sdlc/protected-paths` / `LOCKED`, admin-patch only); a normal `sdlc-grant-v2` per-PR passkey grant is the only grant flow, and `sdlc-grant-exception-v1` comments are ignored. REQ-GV-11 and every `sdlc-grant-exception-v1` reference below are retained for history only.

**Status:** Design revision 7 (approved; cleaned up PR #123 references, `exception-grant-recheck.yml` permissions wording, and shared image rebuild note)
**Ticket:** JAM-373
**Repositories:** `JamesMillerBlog/agent-tools` (`main`) and `JamesMillerBlog/blog` (`main`)
**Required check name (MUST NOT CHANGE):** `sdlc / grant-valid` (GitHub Actions app `integration_id: 15368`)
**Cross-PR alignment:** PR #123 (`docs/ticket-scope-lock-design.md`, JAM-374) defines `GATE_GRANT_EXCEPTION_PATHS` (in `src/lib/exception-paths.js`, covering **all** of `.github/workflows/**` plus `bin/merge-pr.mjs`), the `sdlc-grant-exception-v1` payload format, and separate pinned `.github/workflows/exception-grant-recheck.yml` for `contract-gate-*` reruns. **Ownership split:** PR #122 owns the `sdlc / grant-valid` state machine and `REQ-GV-1..11` (including `bin/grant-valid.mjs` invoking `verifyExceptionGrant()`); PR #123 references `REQ-GV-11` rather than duplicating that state machine.

## Problem Statement

Today, both repositories run a native `pull_request` job named `sdlc / grant-valid` inside `.github/workflows/self-gate.yml` (`agent-tools`) and `.github/workflows/sdlc.yml` (`blog`). When no passkey grant exists yet for the current head commit, that job exits non-zero and reports **`failure`**, even though nothing is broken — the PR is simply waiting for James to approve it.

This causes three problems:
1. **Noisy red CI:** Every open PR looks broken before anyone has even asked for a grant.
2. **Real problems look identical to "waiting":** A bad signature, expired grant, stale-head grant, malformed/forged grant comment, shared-head ambiguity, or API error all produce the same red `failure` state (and `evaluatePasskeyGrant()` currently collapses every failure reason into `'no current-head grant'`).
3. **Grant page lacks already-granted awareness:** The grant page does not verify existing `sdlc-grant-v2` comments against `rules/grant-credential.json`, so it can re-offer PRs that already have a valid current-head grant.

### Requirements (Fail Closed)

- Before a grant exists for the current head, `sdlc / grant-valid` must show **waiting / pending**, not failed.
- It must become **`success`** **only** when a valid, unexpired, head-bound `sdlc-grant-v2` passkey grant exists for the current PR head SHA (and no ambiguity/API failure occurred).
- It must become **`failure`** **only** on a real problem: bad signature, expired grant, malformed/forged grant comment, missing/invalid credential on the default branch, shared-head ambiguity, or API error. (Per Decision 1, an older-head grant after a new commit shows waiting, not failure.)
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

### Current Workflow, Image Digests & Verifier Layout

- **`.github/workflows/self-gate.yml`** (`agent-tools`) / **`.github/workflows/sdlc.yml`** (`blog`):
  - `pull_request` (`opened`, `synchronize`, `reopened`, `edited`), read-only permissions (`contents: read`, `packages: read`, `pull-requests: read`).
  - Runs native job `grant-valid` (`name: sdlc / grant-valid`) inside pinned container images (currently **distinct digests**):
    - `agent-tools`: `ghcr.io/jamesmillerblog/agent-tools/sdlc@sha256:7c006650b978973786c973e53a36127d79d629e09e3cc814fcfc4bf138fb48cf`
    - `blog`: `ghcr.io/jamesmillerblog/agent-tools/sdlc@sha256:c803f1446fc1528ef53e6339f0fcb34f88af848bd2bf70fe4620167fcf99fe20`
  - Imports `githubClient`, `loadCredential`, `paginated`, `evaluatePasskeyGrant`, `MAX_COMMENT_PAGES` from `/opt/agent-tools/bin/grant-valid.mjs`.
  - Throws `Error('No valid current-head passkey grant')` on any invalid/absent result → job concludes `failure`.
- **`.github/workflows/grant-valid.yml`** (both repos — "SDLC grant job recheck"):
  - Runs from default branch on `issue_comment` (`created`, `edited`, `deleted`), `workflow_run` (`workflows: ['sdlc']`, `types: [completed]`), `schedule` (`*/5 * * * *`), `workflow_dispatch`.
  - Permissions: `contents: read`, `packages: read`, `pull-requests: read`, `actions: write` (no `checks: write`).
  - Only reruns completed `failure`/`cancelled` native `sdlc / grant-valid` jobs; never touches `success`.
- **`bin/grant-valid.mjs`** (locked / grant code in both repos):
  - Already contains `checkPullRequest()`, `newestRun()`, `githubClient()`, `loadCredential()`, `evaluatePasskeyGrant()`, and `main()`.
  - Currently `evaluatePasskeyGrant()` returns `{ valid: false, reason: 'no current-head grant' }` for **every** failure (missing comment, expired, bad signature, SHA mismatch, malformed payload). It discards `result.reason` and `result.detail` from `src/lib/grant.js`.
  - Currently `checkPullRequest()` explicitly avoids creating `in_progress` check runs (a prior design choice from `patches/mergefix/`).
- **`src/lib/grant.js`** (grant code — admin patch / second signal per JAM-374):
  - Already returns distinct structured failure reasons: `malformed`, `input_too_large`, `too_many_entries`, `duplicate_entries`, `unsorted_entries`, `repo_mismatch`, `pr_mismatch`, `sha_mismatch`, `expired`, `exp_too_far`, `unknown_key`, `credential_id_mismatch`, `unsupported_key`, `bad_signature`, `bad_type`, `cross_origin`, `origin_mismatch`, `challenge_mismatch`, `rpid_hash_mismatch`, `user_not_present`, `user_not_verified`.
- **`src/lib/grant-comment.js`** (grant code — admin patch / second signal per JAM-374):
  - `extractGrantLines(body, max)` extracts both hidden `<!-- sdlc-grant-v2 <b64url> -->` and raw `sdlc-grant-v2 <b64url>` lines. Visible text is cosmetic only.
- **Grant posting:**
  - `relay/worker.js` (`sdlc-grant-relay`, App ID `6317207`, `issues: write` only) posts `formatGrantComment(...)` as the GitHub App after verifying via `verifyGrant()`.
  - `bin/grant-post.mjs` posts via recipe container as `agent-sdlc-tools` after re-verifying against `rules/grant-credential.json` on `main` and live PR heads.
- **Grant page:**
  - `grant-page-src/grant.js` loads PR metadata and check runs via `relay/private-page.mjs` (`/api/github/...`), which uses an installation token minted per request and projects only whitelisted fields (currently `pulls/:n` and `commits/:sha/check-runs?per_page=100`).
  - `patches/proofs-activation-v3/grant-page-contract-check.patch` (grant code / exception set per JAM-374) adds contract-gate enrollment and ticket verification to `grant-page-src/grant.js`.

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

### Who Can Forge a Competing `sdlc / grant-valid` Success? (MUST-1)

- **Third-party apps** (CodeRabbit `347564`, GitGuardian `46505`) and **`sdlc-grant-relay`** (`6317207`, `issues: write` only): **Blocked.** Both rulesets pin `sdlc / grant-valid` to `integration_id: 15368`.
- **Worker GitHub App (`agent-sdlc-tools`):** **Blocked today.** It is a different app ID from `15368`, and its permission contract (`docs/worker-token.md:10-20`) is `{ contents: write, pull_requests: write, metadata: read, checks: read, statuses: read, actions: read }` — **no `checks: write` and no `workflows` permission**. This invariant is enforced and tested by `REQ-GV-10`.
- **Any same-repo `pull_request` workflow using `GITHUB_TOKEN`:** **FORGEABLE (app `15368`).** A PR that adds `.github/workflows/spoof.yml` (or edits `test.yml` / `pr-artifacts.yml`) with `permissions: { checks: write }` can emit a separate-suite `completed/success` check run named `sdlc / grant-valid` as app `15368`. Per PR #121 below, a newer separate-suite `success` turned `mergeStateStatus` to `CLEAN` even alongside an earlier `failure`.
- **Defense (required together):**
  1. Keep `agent-sdlc-tools` without `workflows` or `checks: write` permission (`REQ-GV-10`).
  2. **All** of `.github/workflows/**` — not just 7 named workflow files — is in JAM-374's `GATE_GRANT_EXCEPTION_PATHS` (aligned with PR #123 / `docs/ticket-scope-lock-design.md`), so adding or editing *any* workflow requires the admin patch or James's second-signal approval.
  3. Assert in `REQ-GV-8` that **no** workflow in `.github/workflows/*.{yml,yaml}` other than `grant-valid.yml` requests `checks: write` or emits a job/check named `sdlc / grant-valid`, and fail closed on any competing same-name run.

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
- Therefore, **after build**, rollout still includes throwaway-PR acceptance (no merge) verifying `in_progress` → `CLEAN` (after `success`) before rolling out to `blog`. **No build step is blocked on a pre-build experiment** (see Decision 2 record in §3).

### GitHub Docs References

- [Troubleshooting required status checks](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/collaborating-with-repositories-with-code-quality-features/troubleshooting-required-status-checks) — `success`, `skipped`, and `neutral` pass; `in_progress`/`queued` block; skipped workflow (path/branch filter) stays pending forever; commit status + check run with same name must both pass.
- [About status checks](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/collaborating-with-repositories-with-code-quality-features/about-status-checks) — check runs attach to commit SHAs and are pinned to `integration_id` in rulesets.

---

## (2) Candidate Designs & Evaluation

### Candidates

- **Option A — Trusted default-branch workflow writes a Checks API run `sdlc / grant-valid` (`in_progress` while waiting, `completed/success` or `completed/failure` otherwise); PR job removed.**
  - Default-branch workflow `.github/workflows/grant-valid.yml` runs on:
    - `workflow_run: { workflows: ['sdlc'], types: [requested, completed] }` (**MUST-6:** `requested` avoids waiting until `sdlc` finishes to show "Waiting for grant"; target PRs are ALWAYS resolved by enumerating open `main`-targeting PRs by `head_sha`, **never** relying on `workflow_run.pull_requests`, which is often empty).
    - `issue_comment: { types: [created, edited, deleted] }` — **both** `concurrency.group` **and** `jobs.recheck.if` match `'sdlc-grant-v2 '` **or** `'sdlc-grant-exception-v1 '` in `github.event.comment.body`, **or** when `github.event.action == 'edited'` in `github.event.changes.body.from`, so creating, editing, or removing either grant routes to the PR's concurrency slot (never `skip-<run_id>`) and re-evaluates `sdlc / grant-valid` immediately.
    - `schedule: [{ cron: '*/5 * * * *' }]` (recovers missed events, crashed runs stuck `in_progress`, and expired grants).
    - `workflow_dispatch`.
  - Permissions: `contents: read`, `packages: read`, `pull-requests: read`, `checks: write` (removes `actions: write`).
  - No `pull_request_target` (GitHub restricts it on public repos by default; `contract-gate.yml` is a separate narrow exception).
  - PR workflow (`self-gate.yml` / `sdlc.yml`) does **not** emit a check run named `sdlc / grant-valid` — so there is **exactly one** check run with that name once pre-cutover open PRs migrate.
  - While no grant exists (or only an older-head grant exists, per Decision 1), `grant-valid.yml` creates (or keeps) a check run named `sdlc / grant-valid` with `status: 'in_progress'`, `output: { title: 'Waiting for grant', summary: ... }`.
  - When a valid unexpired grant exists for the current head, it PATCHes an existing `in_progress` run (or POSTs if none) to `status: 'completed', conclusion: 'success'`.
  - When any real problem exists (`bad_signature`, `malformed`, `credential_unavailable`, `ambiguous_head`, `api_error`, etc.), it creates/PATCHes to `status: 'completed', conclusion: 'failure'` with the structured reason code.

- **Option B — Commit Status API (`POST /repos/{repo}/statuses/{sha}` with `state: 'pending'`, `context: 'sdlc / grant-valid'`).**
  - Rejected: incompatible with `integration_id: 15368` check-run pinning in rulesets 30002657 and 29987160 without weakening the ruleset; lacks structured `output.title`/`output.summary` and risks double-context collision with any Actions job.

- **Option C — Native `sdlc / grant-valid` job stays running (polls/sleeps) until a grant arrives.**
  - Rejected: GitHub-hosted runner max job timeout is 6 hours (current workflow `timeout-minutes: 10`). PRs routinely wait hours or days for human approval. Consumes runner minutes continuously while idle, hits timeout → flips to `failure` anyway.

- **Option D — Native job concludes `neutral` (or `skipped` via `if:`).**
  - **FORBIDDEN:** GitHub treats `neutral` and `skipped` as **passing** required status checks. Any PR without a grant would immediately become mergeable.

### Evaluation Matrix

| Criterion | Option A (Checks API `in_progress`) | Option B (Commit Status `pending`) | Option C (Sleep/Wait Job) | Option D (`neutral` / `skipped`) |
|---|---|---|---|---|
| Blocks merge while waiting? | **Yes** (`status: in_progress` blocks ruleset) | Yes (if unpinned) | Yes (until timeout) | **NO (FORBIDDEN)** |
| Required check name `sdlc / grant-valid` unchanged? | **Yes** | Yes | Yes | Yes |
| Preserves `integration_id: 15368` pin? | **Yes** (`GITHUB_TOKEN` = Actions app 15368) | **No / fragile** | Yes | Yes |
| Writer permissions / forgery resistance | **Strong** once ALL `.github/workflows/**` are in JAM-374 exception set + `REQ-GV-10` enforces no `workflows`/`checks: write` on `agent-sdlc-tools` | Same as A | Read-only | Read-only |
| `pull_request_target` needed? | **No** (`workflow_run` + `issue_comment` + `schedule`) | No | No | No |
| Re-run on grant comment (`created`/`edited`/`deleted`)? | **Yes** (matches both `comment.body` and `changes.body.from`) | Yes | Needs external cancel/poll | Yes |
| New head SHA after success | **Resets to `in_progress`** (Decision 1: waiting) | Resets to `pending` | Resets on new run | Unsafe |
| Expiry (`exp`) before merge | **Decision 2:** `POST` `completed/failure` (`code: 'expired'`) **AND** `bin/merge-pr.mjs` re-verifies `exp > now` inside `doMerge()` even when `CLEAN` | Same | Same | Unsafe |
| Races / concurrency | Explicit re-read before mutation + precedence rule (MUST-4) | POST appends new status | High contention | Unsafe |
| Stale success on old head | Check runs attach to commit SHA; old head's `success` never applies to new head | Same | Same | Unsafe |
| Runner cost / timeouts | **Low** (job exits in ~10s leaving check run `in_progress`) | Low | **Unacceptable** (6h max, billed idle) | Low |
| Interaction with `bin/merge-pr.sh` / Patricia | **Required update (MUST-2):** `bin/merge-pr.mjs` calls `verifiedGrantExists()` inside `doMerge()` even when `CLEAN`, and exits `BLOCKED` immediately on `Waiting for grant` | Needs update | Blocks | Breaks safety |
| Interaction with `contract-gate` (enrolled PRs) | Orthogonal: `contract-gate` uses `pull_request_target` and emits `contract-gate-enrolled` / `contract-gate-not-enrolled` | Orthogonal | Orthogonal | Orthogonal |
| Interaction with grant page | Compatible: Worker endpoint uses shared verifier (Decision 4) | Compatible | Compatible | Unsafe |
| `blog` deployment pattern | **Decision 3:** Pinned immutable `sdlc` image with digest-drift test (both repos aligned on rebuilt digest) | Same | Same | N/A |

---

## (3) Recommended Design: Option A

### State Machine

```mermaid
stateDiagram-v2
    [*] --> Evaluating: workflow_run (requested/completed) / comment (created/edited/deleted) / cron / dispatch
    Evaluating --> Pending: No grant candidates OR only older-head grant (Decision 1)
    Evaluating --> Success: Valid unexpired grant matching repo, PR, head SHA (unique head)
    Evaluating --> Failure: Real problem (bad_signature, malformed, ambiguous_head, credential_unavailable, api_error, verification_limit)

    Pending --> Evaluating: issue_comment / workflow_run / cron
    Pending --> Pending: New head SHA (old SHA stays untouched)
    Success --> Pending: New head SHA pushed (evaluated on new SHA)
    Success --> Failure: Grant expired before merge (POST completed/failure code=expired — Decision 2)
    Failure --> Success: New valid grant comment posted (POST new completed/success)
    Failure --> Evaluating: New grant comment posted/edited/deleted or cron
    Failure --> Pending: New head SHA pushed (if no bad grant candidates for new head)
```

### Classification Rules (Fail Closed)

Today `evaluatePasskeyGrant()` returns `{ valid: false, reason: 'no current-head grant' }` for everything. We extend it to return `{ valid, state: 'pending' | 'valid' | 'invalid', code, reason, detail, commentId, commentCreatedAt, grantExp }`:

1. **Valid grant found for `(repo, pr, head)`** (unexpired, unique open PR at `head`) → `state: 'valid'`, `conclusion: 'success'`, `title: 'Human grant valid'`, `summary: 'Passkey grant verified from comment <id>, expires <ISO>.'`.
2. **No `sdlc-grant-v2` lines found** in any comment on the PR → `state: 'pending'`, `title: 'Waiting for grant'`, `summary: 'No passkey grant found for head <short>. Approve on the grant page.'`.
3. **Decision 1 — Grant exists for an older head SHA (`sha_mismatch` only, valid signature for `(repo, pr)`):**
   - **Recommended / locked (Decision 1):** Treat as `state: 'pending'`, `title: 'Waiting for grant'`, `summary: 'Waiting for grant: PR changed since grant for older head <old7>.'` (fail-closed: still blocks merge).
   - *Trade-off noted:* A wrong-SHA grant explicitly posted *after* a new commit looks identical to a normal `synchronize` waiting state rather than flagging `sha_mismatch` as `failure`. Still blocks merge.
4. **Expired grant (`expired`) with no newer valid grant:**
   - **Decision 2 (locked):** Treat as `state: 'invalid'`, `conclusion: 'failure'`, `code: 'expired'`, `title: 'Grant expired'`, `summary: 'Passkey grant expired at <exp>. Approve again on the grant page.'`
   - When the existing run is `completed/success` (or no run exists), **POST** a new `completed/failure` run; when the existing run is `in_progress`, **PATCH** it to `completed/failure`.
   - When a **new valid grant** is posted later, `issue_comment` triggers `grant-valid.yml`, which **POSTs** a new `completed/success` check run on the same SHA (a `completed` run is terminal and cannot be `PATCH`ed).
   - **No `completed` → `in_progress` transition is ever used after success.** `in_progress` is strictly reserved for (a) no grant comment exists yet, and (b) only an older-head grant exists (Decision 1).
5. **Real errors** (`bad_signature`, `malformed`, `credential_id_mismatch`, `origin_mismatch`, `challenge_mismatch`, `rpid_hash_mismatch`, `user_not_present`, `user_not_verified`, `repo_mismatch`, `pr_mismatch`, `exp_too_far`, `duplicate_entries`, `unsorted_entries`, `input_too_large`, `too_many_entries`, `ambiguous_head`, `credential_unavailable`, `api_error`, `verification_limit`) → `state: 'invalid'`, `conclusion: 'failure'` with exact structured reason code.

### Junk-Comment DoS Protection (`MAX_PER_AUTHOR_ATTEMPTS` — R2 MUST-3)

In current `bin/grant-valid.mjs:33, 70-79`, comments are sorted newest-first and verified up to `MAX_VERIFY_ATTEMPTS = 500`. An attacker who posts 100 comments containing 5 junk `sdlc-grant-v2 ` lines each (500 attempts) *newer* than James's valid grant comment can exhaust `MAX_VERIFY_ATTEMPTS` and flip a validly granted PR to `failure` (`verification_limit`).

**Exact rules:**
1. **Priority ordering (hint only, never authority):** Partition candidate comments into two buckets before iterating:
   - Bucket 1: comments posted by `sdlc-grant-relay[bot]` (App ID `6317207`). Verify against a real relayed comment fixture whether GitHub REST returns `performed_via_github_app?.id === 6317207` or `user?.login === 'sdlc-grant-relay[bot]'` (`user?.type === 'Bot'`) (**R2 NICE-1**).
   - Bucket 2: all other comments (including `bin/grant-post.mjs` / `agent-sdlc-tools` and human comments).
   - Within each bucket, iterate newest-first. **Every** candidate undergoes full WebAuthn signature verification — the app identity is strictly a verification-order hint.
2. **Per-author cap (`MAX_PER_AUTHOR_ATTEMPTS = 10`):** When an author in Bucket 2 hits `MAX_PER_AUTHOR_ATTEMPTS`, **skip all remaining comments from that author and continue scanning other authors** (incrementing a skipped counter for diagnostics). Hitting the per-author cap **never** aborts evaluation or turns a validly granted PR into `failure` / `verification_limit`.
   - *Sybil note:* 50 distinct accounts × 10 junk lines = 500 attempts can still exhaust Bucket 2's global budget; Bucket 1 (relayed `6317207` grants) remains immune.
3. **Selection rule:** Selection is strictly by cryptographic signature validity over the comment set (**newest-valid-wins**). A valid grant is always returned if found anywhere within the scanned set, even among > `MAX_PER_AUTHOR_ATTEMPTS` junk comments (before or after the grant, by owner or non-owner).
4. **Bounded pagination (fail closed):** Comment fetching is bounded to `MAX_COMMENT_PAGES = 20`. If that pagination bound is hit **without** finding a valid grant, fail closed to `state: 'pending'` (`in_progress`, `"Waiting for grant: comment scan limit reached without a valid grant"`) — never `success`.

**Required unit tests (flood matrix):**
- **Flood before grant:** > `MAX_PER_AUTHOR_ATTEMPTS` junk comments older than a valid grant → `state: 'valid'`.
- **Flood after grant:** > `MAX_PER_AUTHOR_ATTEMPTS` junk comments newer than a valid grant (both Bucket 1 relay grant and Bucket 2 `bin/grant-post.mjs` grant) → `state: 'valid'`.
- **Flood by non-owner:** 11+ junk comments from an external user → skipped after cap, valid grant still found (`state: 'valid'`).
- **Flood by owner:** 11+ junk comments from the PR/repo owner (including before/after a valid grant) → skipped after cap, valid grant still found (`state: 'valid'`).
- **Pagination bound without valid grant:** > `MAX_COMMENT_PAGES` pages with no valid grant → fail closed to `state: 'pending'`.

### Check-Run Lifecycle & Concurrency Race Mitigation (MUST-3, MUST-4, NICE-2)

GitHub's Checks API treats `completed` check runs as **terminal**: you can `PATCH` an `in_progress` run to `completed` (or update its output), but you cannot `PATCH` a `completed` run back to `in_progress` or re-open it — any transition out of `completed` **MUST use `POST`**. Under Decision 2, we **never** transition `completed/success` back to `in_progress`: expiry completes as `completed/failure` (`code: 'expired'`), and a new valid grant later `POST`s a new `completed/success` run.

**Operations table:**

| Existing Latest Run (`app.id === 15368`) | New Computed State | API Operation |
|---|---|---|
| None | `pending` (no grant or older-head grant only) | `POST` `status: 'in_progress'`, `output: { title: 'Waiting for grant', summary }` |
| `in_progress` | `pending` | `PATCH` output only if summary changed; else no-op |
| `completed/success` | `pending` (new head SHA only — never same SHA) | N/A (new head has no runs yet; `POST` `in_progress` on new SHA) |
| `completed/failure` | `pending` (new head / cleared bad comment) | `POST` new `status: 'in_progress'` |
| None | `valid` | `POST` `status: 'completed', conclusion: 'success'` |
| `in_progress` | `valid` | `PATCH` to `status: 'completed', conclusion: 'success'` |
| `completed/success` | `valid` | No-op |
| `completed/failure` (`expired` or other) | `valid` (new valid grant posted) | **`POST`** new `status: 'completed', conclusion: 'success'` |
| None | `invalid` (incl. `expired`) | `POST` `status: 'completed', conclusion: 'failure'` |
| `in_progress` | `invalid` (incl. `expired`) | `PATCH` to `status: 'completed', conclusion: 'failure'` |
| `completed/failure` | `invalid` (incl. `expired`) | `POST` only if summary changed; else no-op |
| `completed/success` | `invalid` (incl. `expired`) | Re-read comments & `newestRun()` first; **`POST`** new `status: 'completed', conclusion: 'failure'` |

**Concurrency & Reverse-Race Serialization (R2 MUST-2, NICE-2):**
1. **Single writer per PR+head:** Use a `concurrency.group` keyed per PR+head (`cancel-in-progress: false`) so `issue_comment` and targeted evaluations serialize rather than cancelling or interleaving. (Keep `sweep` for multi-PR cron/`workflow_run`/`workflow_dispatch`, and apply the re-evaluation guard below before every mutation.)
   - **Check both `comment.body` and `changes.body.from` for both prefixes in `concurrency.group` and `jobs.recheck.if`:** Match `'sdlc-grant-v2 '` **or** `'sdlc-grant-exception-v1 '` (guarded with `github.event.action == 'edited'` for `changes.body.from`) so creating, editing, or removing either grant routes to `pr-<n>`, never `skip-<run_id>`.
2. **Monotonic evaluation ID/timestamp in check output:** Every run records `eval_id=<run_id>:<eval_started_iso>` in the check run `output.summary` so concurrent writers and auditors can order evaluations deterministically.
3. **Pre-write re-evaluation (closes reverse race):** Immediately before **any** `POST` or `PATCH`:
   - Re-read `GET /pulls/{n}` (confirm `head.sha`, `state === 'open'`, `base.ref === 'main'`) and `newestRun(api, root, head)`.
   - If `newestRun()?.id` **changed at all** since evaluation started (whether `success`, `failure`/`expired`, or `in_progress`), **abort the write and re-evaluate once**.
   - Before posting `completed/success`, **re-evaluate the grant state at post time** (`exp > Date.now()`, head SHA unchanged, comment set still contains the valid grant) and **refuse to post `success`** if a `failure`/`expired` run for that head was already recorded after `eval_started_iso`.
4. **Final read-after-write verification:** After writing, call `newestRun(api, root, head)` once more to verify the latest run for that head matches the intended state. If a concurrent write clobbered it (GitHub Checks API has no `If-Match`/CAS), re-evaluate once and post a corrective run; the next 5-minute `schedule` sweep reconciles any remaining duplicates.
5. **Crashed/cancelled workflow recovery (NICE-2):** If `grant-valid.yml` crashes or is cancelled after creating `in_progress`, the check remains `in_progress` (fail-closed, blocks merge) until the next 5-minute `schedule` sweep completes it.
6. **Defense in depth at merge time (and residual raw-`gh` caveat):** `bin/merge-pr.mjs` `doMerge()` always re-verifies grant signature, `exp > now`, and (for exception-set PRs) `sdlc-grant-exception-v1` right before `gh pr merge`, even when `mergeStateStatus === 'CLEAN'`. *Residual window:* because `sweep` uses a separate `concurrency.group` from `pr-<n>` and GitHub's Checks API has no `If-Match`/CAS, two simultaneous writes can still race briefly (milliseconds between `newestRun()` read and `POST`), leaving a stale `completed/success` as latest until the read-after-write corrective run or next 5-minute `schedule` sweep lands. A human running raw `gh pr merge` (bypassing `bin/merge-pr.mjs`) in that window would see `CLEAN`.

### Decision Record (MUST-3): Why Expiry Uses `completed/failure` (`code: 'expired'`) Instead of Flipping Back to `in_progress`

**Decision (Patricia / James, 2026-12-22): Skip the live `completed/success` → `in_progress` experiment. No build step is blocked on an experiment.**

- **Rationale:**
  1. An expired passkey grant is a **real problem** (not normal "waiting for first grant"), so reporting `completed/failure` with `code: 'expired'` is clearer and accurate.
  2. Avoiding any `completed/success` → `in_progress` transition on the same SHA eliminates the unproven GitHub Checks API semantics question (whether an older `completed/success` + newer `in_progress` stays `CLEAN` or turns `BLOCKED`).
  3. It keeps `in_progress` strictly for **two cases**: (a) no grant exists yet, and (b) only an older-head grant exists (Decision 1).
  4. When James approves again after expiry, `issue_comment` triggers `grant-valid.yml`, which **`POST`s** a new `completed/success` check run on the same SHA (matches the already-observed PR #121 behavior where a newer `completed/success` overrode an older `completed/failure` to produce `CLEAN`).
  5. `bin/merge-pr.mjs` continues to run `verifiedGrantExists()` inside `doMerge()` right before `gh pr merge` even when `mergeStateStatus === 'CLEAN'` (MUST-2), closing the 5-minute cron window on expiry.

### Files to Change (Locked / Grant Code per JAM-374 vs Normal)

> **JAM-374 Note (Grant Code & Exception Set — aligned with PR #123):** Under JAM-374, gate and grant-check code requires an **admin patch step** (under `patches/grant-waiting/`) or a **second signal** (James explicitly approving that PR). PR #123 (`docs/ticket-scope-lock-design.md`) widened `GATE_GRANT_EXCEPTION_PATHS` to **all of `.github/workflows/**`** plus `bin/merge-pr.mjs`, and moved `contract-gate-enrolled` / `contract-gate-not-enrolled` reruns into a separate pinned `.github/workflows/exception-grant-recheck.yml` (`actions: write` + `pull-requests: read` only, no `LINEAR_READ_KEY`, no `checks: write`, no PR checkout), keeping `grant-valid.yml` focused on `sdlc / grant-valid` (`checks: write` only).

| File | Repo | Classification | Change |
|---|---|---|---|
| `.github/workflows/**` | both | **LOCKED / Exception set (all workflows — PR #123)** | Covered in full so no PR can add a `checks: write` spoofing workflow without admin patch / second signal. |
| `src/lib/grant.js` | `agent-tools` | **Grant code** (admin patch / second signal) | No breaking change (already returns structured reason codes). Optional export of reason constants. |
| `src/lib/grant-comment.js` | `agent-tools` | **Grant code** (admin patch / second signal) | Shared extractor (`extractGrantLines`), no breaking change. |
| `bin/grant-valid.mjs` | `agent-tools` | **LOCKED / Grant code** (admin patch under `patches/grant-waiting/`) | Extend `evaluatePasskeyGrant()` (`state: 'pending' \| 'valid' \| 'invalid'`, `code`, `detail`, `commentId`, `commentCreatedAt`, `grantExp`), invoke `verifyExceptionGrant` for exception-set PRs (`REQ-GV-11`), add relay-app priority hint + per-author junk cap (MUST-5), re-read PR + `newestRun()` before writing (MUST-4), POST/PATCH lifecycle with no-op idempotency (MUST-3). |
| `.github/workflows/self-gate.yml` | `agent-tools` | **LOCKED / Gate workflow** (admin patch under `patches/grant-waiting/`) | Remove native `grant-valid` job so only **one** check named `sdlc / grant-valid` exists. |
| `.github/workflows/grant-valid.yml` | `agent-tools` | **LOCKED / Grant workflow** (admin patch under `patches/grant-waiting/`) | Restore `checks: write` (remove `actions: write`); `workflow_run: [requested, completed]` resolving open PRs by `head_sha`; `issue_comment` matching `comment.body` **or** `changes.body.from` (MUST-6); keep `pr-<n>`, `skip-<run_id>`, `sweep` slots. |
| `bin/merge-pr.mjs` | `agent-tools` | **LOCKED / Exception set (PR #123)** | **MUST-2:** Call `verifiedGrantExists()` (signature + `exp > now`) and `verifyExceptionGrant()` (when exception-set files change, `REQ-GV-11`) inside `doMerge()` right before `gh pr merge`, even when `mergeStateStatus === 'CLEAN'`. Also exit `BLOCKED` immediately on `Waiting for grant` instead of spinning to `--timeout`. |
| `.github/workflows/sdlc.yml` | `blog` | **LOCKED / Gate workflow** (admin patch under `patches/grant-waiting/`) | Remove native `grant-valid` job so only one check named `sdlc / grant-valid` exists. |
| `.github/workflows/grant-valid.yml` | `blog` | **LOCKED / Grant workflow** (admin patch under `patches/grant-waiting/`) | Restore `checks: write`; update pinned image digest to match rebuilt `agent-tools` image (Decision 3 / NICE-6). |
| `scripts/release/sdlc-workflow.test.mjs` | `blog` | Normal (atomic with blog patch) | Update assertions from native `grant-valid` job to trusted `checks: write` publisher workflow. |
| `test/grant-waiting*.test.js` | `agent-tools` | Normal | Failing-first tests for `REQ-GV-1..11`, `REQ-GP-1..8`, concurrency race, >500 junk DoS, `edited` removal, stuck `in_progress` recovery, and Decision 4 tests (a)–(f). |
| `patches/grant-waiting/*` | `agent-tools` | Normal | Admin patches + expected YAML fixtures + README. |

### Test Plan (One Failing-First Test Per Requirement)

Each test is written **before** implementation and must fail against current `main`.

| ID | Requirement | Failing-First Test | Proof Format |
|---|---|---|---|
| **REQ-GV-1** | Pending without grant | `checkPullRequest()` with zero grant comments POSTs `status: 'in_progress'`, no `conclusion`, `output.title === 'Waiting for grant'`. | `vitest run` failure before patch, pass after + throwaway PR API JSON (`status: "in_progress"`, `conclusion: null`). |
| **REQ-GV-2** | Success with valid grant | `checkPullRequest()` with existing `in_progress` run and valid current-head grant comment PATCHes that run to `status: 'completed'`, `conclusion: 'success'`. | `vitest run` pass + throwaway PR API JSON (`conclusion: "success"`, same check run ID). |
| **REQ-GV-3** | Failure on bad signature | `checkPullRequest()` with tampered signature and no other valid grant produces `completed / failure` with `code: 'bad_signature'`. | `vitest run` pass + output summary containing `bad_signature`. |
| **REQ-GV-4** | Expired grant → `completed/failure` (`code: 'expired'`), re-grant → `POST` `completed/success`, + merge-time guard (MUST-2) | (a) Expired `completed/success` triggers **`POST`** of `status: 'completed', conclusion: 'failure'` with `code: 'expired'`. (b) Posting a new valid grant comment after `completed/failure` (`expired`) triggers **`POST`** of a new `status: 'completed', conclusion: 'success'` run (not `PATCH`). (c) `bin/merge-pr.mjs` **refuses** to merge a PR with `mergeStateStatus === 'CLEAN'` when `verifiedGrantExists()` reports expired. | `vitest run` pass for (a), (b), and (c). |
| **REQ-GV-5** | Older-head grant shows waiting (Decision 1) | Valid grant for SHA `A`, PR pushed to SHA `B` → `in_progress` with `"Waiting for grant: PR changed since grant"`. Test also documents/asserts behavior for wrong-SHA grant posted *after* `B`. | `vitest run` pass + throwaway PR API JSON. |
| **REQ-GV-6** | Stays blocking while pending | Throwaway PR with `sdlc / grant-valid` `in_progress` reports GraphQL `mergeStateStatus === 'BLOCKED'`; `bin/merge-pr.mjs` exits `1` (does not merge, does not spin to timeout). | Timestamped `gh api graphql` output + `bin/merge-pr.mjs` exit code `1`. |
| **REQ-GV-7** | Name, app ID & image digest alignment (Decision 3, NICE-6) | `CONTEXT === 'sdlc / grant-valid'`, no duplicate producer in `self-gate.yml`/`sdlc.yml`, `app.id === 15368`, rulesets untouched, and `blog`'s `grant-valid.yml` digest matches rebuilt `agent-tools` image digest. | `vitest run` + `gh api` ruleset diff empty. |
| **REQ-GV-8** | Cannot be forged by PR workflow + competing run fails closed (R2 MUST-1) | Scans **every** `.github/workflows/*.{yml,yaml}`: asserts only `grant-valid.yml` requests `checks: write` or emits `sdlc / grant-valid`; no `pull_request_target` in `grant-valid.yml`. Competing-run test asserts `bin/grant-valid.mjs` detects non-matching `external_id` and **fails closed**, and `bin/merge-pr.mjs` **refuses to merge** if >1 `app.id === 15368` `sdlc / grant-valid` run exists with conflicting state or unexpected `external_id`. | `vitest run` YAML scan + competing-run fail-closed test + `actionlint`. |
| **REQ-GV-9** | New head resets to pending | Push of new commit SHA with no grant for new SHA produces `in_progress` ("Waiting for grant") on the new SHA while old SHA remains untouched; GraphQL `mergeStateStatus === 'BLOCKED'`. | `vitest run` + throwaway PR negative-control API JSON. |
| **REQ-GV-10** | `agent-sdlc-tools` exact permission invariant (R2 MUST-1, non-vacuous) | **(a) Live API audit (App JWT, scheduled/pre-release gate):** reads the real `agent-sdlc-tools` installation permissions via `GET /app/installations/{id}` (read-only), asserts the exact allowed set `{ contents: 'write', pull_requests: 'write', metadata: 'read', checks: 'read', statuses: 'read', actions: 'read' }` with **NO `workflows`** and **NO `checks: write`**, **fails closed** (never skips) if the endpoint is unreachable/non-200, and is proven **non-vacuous** by a negative test fixture adding `workflows: 'write'` or `checks: 'write'`. **(b) CI static check:** validates checked-in manifest / `docs/worker-token.md` contract matches that exact set, and unit test asserts `sdlc` worker / `pr-open` never writes under `.github/workflows/**`. | Negative-fixture test + real API audit JSON (no secrets) + `vitest run`. |
| **REQ-GV-11** | Exception-set enforcement (`sdlc-grant-exception-v1`, PR #123 alignment) | For PRs that change any file in `GATE_GRANT_EXCEPTION_PATHS` (defined in PR #123 `docs/ticket-scope-lock-design.md`, single source of truth `src/lib/exception-paths.js`), **`bin/grant-valid.mjs` (`sdlc / grant-valid`)** — and `bin/merge-pr.mjs` at merge time — must verify a head-bound, domain-separated **`sdlc-grant-exception-v1`** grant via `verifyExceptionGrant()` whose signed `exceptionPaths` list **exactly** names those changed files in **UTF-16 code-unit order** (`a < b ? -1 : a > b ? 1 : 0`, matching `Array.prototype.sort()` with no comparator — **never** `localeCompare`, per PR #123's `src/lib/exception-paths.js` rule). Strict domain separation: a normal `sdlc-grant-v2` grant **never** satisfies the exception check, and a `sdlc-grant-exception-v1` grant **never** satisfies the normal merge grant check; missing/mismatched/expired exception grant fails closed with failure code **`exception_grant_missing`** (no ruleset change needed). **Failing-first tests:** (a) normal `sdlc-grant-v2` grant presented for a PR touching exception-set files fails with `exception_grant_missing`; (b) `sdlc-grant-exception-v1` grant whose `exceptionPaths` mismatches (missing, extra, or non-UTF-16 order such as `localeCompare`) fails with `exception_grant_missing`; (c) valid head-bound `sdlc-grant-exception-v1` grant with exact UTF-16 sorted `exceptionPaths` succeeds (and alone does not satisfy the normal `sdlc-grant-v2` check); (d) `grant-valid.yml` `issue_comment` trigger filter **and** `concurrency.group` both match `'sdlc-grant-exception-v1 '` in `comment.body` and `action == 'edited' && changes.body.from` (routing to `pr-<n>`, not `skip-<run_id>`). **Ownership:** PR #122 owns `grant-valid` (`REQ-GV-11`); PR #123 owns the `sdlc-grant-exception-v1` payload format and `GATE_GRANT_EXCEPTION_PATHS`. | `vitest run` pass for (a)–(d) + `bin/merge-pr.mjs` test. |

**Additional targeted unit tests required:**
- **Reverse concurrency race (R2 MUST-2):** `pr-<n>` evaluates grant `G1` as `valid` at `exp - 1s`, `sweep` evaluates `G1` at `exp + 1s` and posts `completed/failure (code: 'expired')` → `pr-<n>` sees `newestRun()?.id` changed, re-evaluates at post time, and **refuses to post stale `completed/success`**. Read-after-write verification detects any clobber and posts a corrective run; `bin/merge-pr.mjs` also refuses at merge time.
- **Junk-comment flood matrix (R2 MUST-3):** Tests for **flood-before-grant**, **flood-after-grant**, **flood by non-owner**, **flood by owner** (> `MAX_PER_AUTHOR_ATTEMPTS`, verifying extra comments are skipped without aborting and valid grant still wins), and **bounded pagination** (> `MAX_COMMENT_PAGES` without valid grant → fail closed to `state: 'pending'`).
- **`edited` comment removing grant line (R2 NICE-2):** Event where `comment.body` has no grant line but `action == 'edited'` and `changes.body.from` contains `sdlc-grant-v2 ` routes to `pr-<n>` (not `skip-<run_id>`) and triggers `grant-valid.yml`.
- **Stuck `in_progress` recovery (NICE-2):** Cancelled/crashed run leaving `in_progress` is resolved by the next `schedule` sweep.

### Migration / Rollout Order & Rollback

1. **Resolve prerequisites:**
   - Coordinate PR #123 (JAM-374) so **all** of `.github/workflows/**` (and ideally `bin/merge-pr.mjs`) are in `GATE_GRANT_EXCEPTION_PATHS`.
   - **No build step is blocked on a live experiment** (see Decision 2 record in §3).
2. **Merge design PR** (this document) after fresh re-review.
3. **Build PR (normal paths + patches):** Update `bin/merge-pr.mjs`, tests (`REQ-GV-1..11`, `REQ-GP-1..8`, Decision 4 (a)–(f)), and admin patches under `patches/grant-waiting/`.
4. **Rebuild pinned `sdlc` image (shared with PR #123 Step 2):** Rebuild once so the image contains both JAM-373 (`bin/grant-valid.mjs`) and JAM-374 (`src/commands/ci.js`, `src/lib/exception-paths.js`), and record the **single** new digest for **both** `agent-tools` (currently `7c006650...`) and `blog` (currently `c803f144...`).
5. **Pre-cutover open PR inventory (MUST-6, R2 NICE-3):** List all open PRs in `agent-tools` and `blog` whose branch predates the cutover commit (they still carry the old native `grant-valid` job in `self-gate.yml`/`sdlc.yml`). **Prefer rebasing or closing/reopening** those PRs onto `main`; if a temporary skip guard is used during rollout so a synthetic run isn't added alongside a native run, verify it cannot be tricked by a spoofed same-name check run and **remove the guard after cutover** (never make it permanent).
6. **Apply `agent-tools` admin patch atomically** (`self-gate.yml`, `grant-valid.yml`, `bin/grant-valid.mjs`).
7. **Run throwaway-PR acceptance on `agent-tools`** (no merge): verify `REQ-GV-1`, `REQ-GV-2`, `REQ-GV-6`, `REQ-GV-9`, and confirm `mergeStateStatus=CLEAN` after valid grant. **Stop if `Expected` reproduces PR #69.**
8. **Apply `blog` admin patch atomically** (`sdlc.yml`, `grant-valid.yml` with matching image digest, `scripts/release/sdlc-workflow.test.mjs`).
9. **Run throwaway-PR acceptance on `blog`** (no merge).
10. **Deploy private grant page / relay** (`relay/deploy.sh`) with already-granted display (Decision 4).
11. **Rollback (NICE-5):** Revert the atomic admin commit in each repo. Rulesets (`30002657`, `29987160`) never changed. For any PR left with an orphaned `in_progress` synthetic run, complete it to `failure` via admin API (or close/reopen the PR) **and explicitly verify `mergeStateStatus`** afterward because PR #121 showed multi-suite interactions can surprise.

---

## (4) Scope Addition: Already-Granted Display on the Grant Page

The grant page must show PRs that **already have a valid grant for their current head commit** as **"Already granted"** (with when it was granted and expiry) instead of offering them for approval again.

### Single Source of Truth & Transport (Decision 4 — Locked)

- **Transport (Decision 4):** Grant status comes from a **Worker endpoint** in `relay/private-page.mjs` (`GET /api/github/repos/JamesMillerBlog/(agent-tools|blog)/pulls/:n/grant-status`) using the Worker's request-scoped installation token — **never** browser → `api.github.com` directly.
- The Worker endpoint runs the **exact same verification code** as `sdlc / grant-valid`:
  - `src/lib/grant.js` (`verifyGrant` / `parseGrantLine`)
  - `src/lib/grant-comment.js` (`extractGrantLines`)
  - `rules/grant-credential.json` from the repo's **default branch** (`main`) — with a drift check against `env.CREDENTIAL_JSON` in `relay/wrangler.toml`.
- **The page MUST NOT trust check-run text/summary or visible comment text alone.**
- **Display + dedupe only:** Showing "Already granted" never skips enforcement. `sdlc / grant-valid` remains the merge gate.

### Per-PR UI States

| State | Condition (verified by Worker endpoint against `main` credential) | Displayed Info | Included in Sign Batch? |
|---|---|---|---|
| **Not granted** | Open, non-draft, contract gate ok, no valid/expired/stale grant for this PR | `State: open. Will be granted.` | **Yes** |
| **Already granted** | Valid, unexpired `sdlc-grant-v2` grant matching `(repo, pr, head.sha)` | Badge: `Already granted` + head short SHA + granted-at timestamp (UTC & local TZ) + expiry (`grant.exp` in UTC & local TZ) + informational author note (signature is authority). **No sign option.** | **No** (excluded from batch challenge) |
| **Granted but head changed** | Valid signature matching `(repo, pr)`, but `entry.sha !== head.sha` | Warning: `Grant for older head <old7> is void (current head is <new7>).` Offer to sign again. | **Yes** (if eligible) |
| **Expired** | Matching `(repo, pr, head.sha)`, signature valid, but `exp <= now` | Warning: `Previous grant expired at <exp>.` Offer to sign again. | **Yes** (if eligible) |
| **Check pending / failed / draft / closed / error** | Contract gate not green, PR closed/draft, head unreadable, credential unreadable, or comments truncated/unavailable | `REFUSED: <reason>` | **No** (refused) |

**Batch rules:**
- **Mixed batch** (some `Already granted`, some `Not granted`): Sign button reads `Approve N ungranted PR(s)` and the WebAuthn challenge covers **only** the ungranted entries.
- **All-granted batch**: Sign button is **hidden**; status reads `All pull requests already have a valid grant for their current head.`
- **Local request mode (`?entries=...` — NICE-4):** Because `grant-page-src/grant.js:173-179` pins exact entries for the loopback receiver, if **any** PR in an explicit `?entries=` request is already granted, **do not silently drop it** from the signed challenge — display it as `Already granted`, refuse signing the pinned batch (`state.fatal`), and render a convenience link containing only the ungranted PRs.
- **Pre-sign re-check:** Right before calling `credentials.get(...)`, the page re-fetches every PR's head, contract gate status, and `grant-status` so a concurrent grant or push aborts cleanly with nothing signed.

### Security, Size Caps & Rate-Limit Constraints

- **Cloudflare Access dependency:** `relay/private-page.mjs` does **not** verify the Cloudflare Access JWT itself; it relies on Access fronting `grant.jamesmiller.blog` (`workers_dev = false`, `preview_urls = false` in `relay/wrangler.toml:15-16`). Keep Access misconfiguration out of reach via `relay/access.json` tests and consider JWT verification as a future hardening item.
- **Response size cap:** `API_MAX_BYTES = 256 * 1024` (`relay/private-page.mjs:7`) can overflow on a single 100-comment page and fail closed unnecessarily. The Worker endpoint must project each comment down to `{ id, created_at, app_id, body }` (skipping comments without `sdlc-grant-v2 `) before accumulating, and still fail closed on truncation.
- **Rate limits:** `API_PER_IP = 90` / `API_GLOBAL = 300` per minute (`relay/private-page.mjs:8-9`) are per-isolate in-memory. One `grant-status` call per PR keeps a 10-PR batch to 10 Worker requests (and bounds upstream comment pagination to `MAX_COMMENT_PAGES = 20`).
- **XSS & timezone safety:** Render every string via `textContent` only. Format timestamps with explicit UTC (e.g., `2026-12-22 11:47 UTC`) plus local TZ via `Intl.DateTimeFormat`.
- **Forged comments:** Author login is never authority; invalid signatures are ignored.

### Where the Code Lives (Reconciled with JAM-374 — NICE-1)

| File | Classification (JAM-374) | Role |
|---|---|---|
| `src/lib/grant.js` | **Grant code** (admin patch / second signal) | Shared verifier (`verifyGrant`, `parseGrantLine`). |
| `src/lib/grant-comment.js` | **Grant code** (admin patch / second signal) | Shared extractor (`extractGrantLines`). |
| `relay/private-page.mjs` | **Grant code** (admin patch / second signal) | Aggregated `grant-status` endpoint using installation token + shared verifier, bounded projection, fail closed. |
| `grant-page-src/grant.js` | **Grant code** (admin patch / second signal) | Consumes Worker `grant-status`, renders 5 UI states, excludes already-granted PRs from batch signing, enforces `?entries=` refusal, re-checks before `credentials.get()`. |
| `patches/proofs-activation-v3/grant-page-contract-check.patch` | **Grant code / exception set** (`patches/proofs-activation-v3/**` in JAM-374) | Keep aligned when applying contract-check patch on top of `grant-page-src/grant.js`. |
| `bin/grant-valid.mjs` | **LOCKED / Grant code** (admin patch) | Imports the exact same `src/lib/grant.js` + `src/lib/grant-comment.js` so parity is guaranteed. |
| `rules/grant-credential.json` | **Grant code / config** (admin patch / second signal) | Trusted verifier public key on `main` (no change needed for JAM-373). |

### Requirement List (`REQ-GP-1..8` + Decision 4 Acceptance Tests)

| ID | Requirement | Failing-First Test | Proof Format |
|---|---|---|---|
| **REQ-GP-1** | Already-granted shown with time | PR with valid current-head grant renders `Already granted` with short head SHA, granted-at time, and `exp` via `textContent`; no sign button for that card. | `vitest run` DOM/state assertion. |
| **REQ-GP-2** | Stale-head grant not shown as granted | PR with valid grant for older SHA `aaa...` and current head `bbb...` shows `Grant for older head aaa... is void` and remains signable. | `vitest run` assertion. |
| **REQ-GP-3** | Expired grant not shown as granted | PR with validly signed expired grant (`exp <= now`) shows `Expired` and remains signable. | `vitest run` assertion. |
| **REQ-GP-4** | Forged comment ignored | Non-owner comment with fake visible text or invalid signature is ignored; PR stays `Not granted`. | `vitest run` assertion. |
| **REQ-GP-5** | Batch with mixed states | Batch of 1 `Already granted` + 1 `Not granted`: `sign()` invokes `credentials.get()` with a challenge containing **only** the ungranted entry. | `vitest run` checking decoded challenge. |
| **REQ-GP-6** | All-granted batch not signable | Batch where every PR is `Already granted`: Sign button `hidden === true`; `sign()` does not invoke `credentials.get()`. | `vitest run` assertion. |
| **REQ-GP-7** | Parity with `grant-valid` | Shared fixture table run through both `evaluatePasskeyGrant()` and the Worker `grant-status` endpoint produces identical verdicts for every fixture. | `vitest run` parity test table. |
| **REQ-GP-8** | No regression of refusal states | Closed, draft, unsupported repo, unreadable head, failing contract-gate PRs, and `?entries=` containing an already-granted PR remain refused and unsignable. | `vitest run` existing + new cases. |

**Decision 4 Worker endpoint acceptance tests (a)–(f):**
- **(a)** Wrong host rejected with `wrong_host`.
- **(b)** Non-allowlisted repo or path returns `404`.
- **(c)** Truncated or oversized comment response fails closed (never returns `already_granted`).
- **(d)** Rate limit exceeded returns `429`.
- **(e)** Browser makes **zero** direct `api.github.com` requests.
- **(f)** Parity test between Worker `grant-status` endpoint and `evaluatePasskeyGrant()` on shared fixtures (overlaps `REQ-GP-7`).

---

## (5) Locked Decisions & Remaining Blockers Before Build

### Locked Decisions (Patricia / James)

1. **Decision 1 — Older-head grant → waiting:** Valid grant for SHA `A`, PR pushed to `B` shows `in_progress` (`"Waiting for grant: PR changed since grant"`), not `failure`. `REQ-GV-5` updated to match.
2. **Decision 2 — Expiry before merge or after success → `completed/failure` (`code: 'expired'`) + merge-time check:** **POST** `status: 'completed', conclusion: 'failure'` (`code: 'expired'`) when a grant expires (or `PATCH` if currently `in_progress`), **no** `completed/success` → `in_progress` transition after success, new valid grant later **POSTs** a new `completed/success` run, and `bin/merge-pr.mjs` runs `verifiedGrantExists()` inside `doMerge()` even when `CLEAN` (MUST-2). **No live experiment required before build.**
3. **Decision 3 — `blog` uses pinned image:** Track both digests explicitly (`agent-tools` `7c006650...`, `blog` `c803f144...`) and enforce alignment with a digest-drift test (`REQ-GV-7`).
4. **Decision 4 — Worker endpoint for grant status:** Use `relay/private-page.mjs` with the installation token, never browser → GitHub directly; cover acceptance tests (a)–(f).

### Remaining Items & Follow-Ups

1. **PR #123 alignment (closed, keep in sync):** PR #123 (`docs/ticket-scope-lock-design.md`, JAM-374) already widened `GATE_GRANT_EXCEPTION_PATHS` to **all** of `.github/workflows/**` + `bin/merge-pr.mjs` and placed `contract-gate-enrolled` / `contract-gate-not-enrolled` reruns in a separate `.github/workflows/exception-grant-recheck.yml`. **Follow-up (R2 NICE-4):** display when an exception-set PR needs a second signal in the JAM-373 grant page UI without merging `actions: write` into `grant-valid.yml`.
2. **Post-build rollout check (PR #69 merge-box quirk):** Throwaway-PR acceptance after build (before rolling out to `blog`). **No pre-build experiment blocks implementation.**
