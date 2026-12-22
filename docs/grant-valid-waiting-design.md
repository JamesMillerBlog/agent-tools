# JAM-373 Design: Waiting (`in_progress`) State for `sdlc / grant-valid` & Already-Granted Display

**Status:** Design revision 2 (addresses all 6 MUST and 6 NICE findings from PR #122 review at `6392dd0`; awaiting re-review before build)
**Ticket:** JAM-373
**Repositories:** `JamesMillerBlog/agent-tools` (`main`) and `JamesMillerBlog/blog` (`main`)
**Required check name (MUST NOT CHANGE):** `sdlc / grant-valid` (GitHub Actions app `integration_id: 15368`)
**Cross-PR dependency:** PR #123 (`docs/ticket-scope-lock-design.md`, JAM-374) must widen `GATE_GRANT_EXCEPTION_PATHS` to **all** of `.github/workflows/**` (and consider adding `bin/merge-pr.mjs`). See MUST-1 and NICE-3.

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

- **Third-party apps** (CodeRabbit `347564`, GitGuardian `46505`, Mergify `10562`) and **`sdlc-grant-relay`** (`6317207`, `issues: write` only): **Blocked.** Both rulesets pin `sdlc / grant-valid` to `integration_id: 15368`.
- **Worker GitHub App (`agent-sdlc-tools`):** **Blocked today.** It is a different app ID from `15368`, and its permission contract (`docs/worker-token.md:10-20`) is `{ contents: write, pull_requests: write, metadata: read, checks: read, statuses: read, actions: read }` — **no `checks: write` and no `workflows` permission**. This invariant is enforced and tested by `REQ-GV-10`.
- **Any same-repo `pull_request` workflow using `GITHUB_TOKEN`:** **FORGEABLE (app `15368`).** A PR that adds `.github/workflows/spoof.yml` (or edits `test.yml` / `pr-artifacts.yml`) with `permissions: { checks: write }` can emit a separate-suite `completed/success` check run named `sdlc / grant-valid` as app `15368`. Per PR #121 below, a newer separate-suite `success` turned `mergeStateStatus` to `CLEAN` even alongside an earlier `failure`.
- **Defense (required together):**
  1. Keep `agent-sdlc-tools` without `workflows` or `checks: write` permission (`REQ-GV-10`).
  2. Put **all** of `.github/workflows/**` — not just 7 named workflow files — in JAM-374's `GATE_GRANT_EXCEPTION_PATHS` (dependency on PR #123 / `docs/ticket-scope-lock-design.md`), so adding or editing *any* workflow requires the admin patch or James's second-signal approval.
  3. Assert in `REQ-GV-8` that **no** workflow in `.github/workflows/*.yml` other than `grant-valid.yml` requests `checks: write` or emits a job/check named `sdlc / grant-valid`.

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
- Therefore, **designing Option A requires mandatory live throwaway-PR acceptance** (no merge) verifying both `in_progress` → `CLEAN` (after `success`) **and** `completed/success` → new `in_progress` → `BLOCKED` (MUST-3) before building/rolling out to `blog`.

### GitHub Docs References

- [Troubleshooting required status checks](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/collaborating-with-repositories-with-code-quality-features/troubleshooting-required-status-checks) — `success`, `skipped`, and `neutral` pass; `in_progress`/`queued` block; skipped workflow (path/branch filter) stays pending forever; commit status + check run with same name must both pass.
- [About status checks](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/collaborating-with-repositories-with-code-quality-features/about-status-checks) — check runs attach to commit SHAs and are pinned to `integration_id` in rulesets.

---

## (2) Candidate Designs & Evaluation

### Candidates

- **Option A — Trusted default-branch workflow writes a Checks API run `sdlc / grant-valid` (`in_progress` while waiting, `completed/success` or `completed/failure` otherwise); PR job removed.**
  - Default-branch workflow `.github/workflows/grant-valid.yml` runs on:
    - `workflow_run: { workflows: ['sdlc'], types: [requested, completed] }` (**MUST-6:** `requested` avoids waiting until `sdlc` finishes to show "Waiting for grant"; target PRs are ALWAYS resolved by enumerating open `main`-targeting PRs by `head_sha`, **never** relying on `workflow_run.pull_requests`, which is often empty).
    - `issue_comment: { types: [created, edited, deleted] }` — trigger filter matches `contains(github.event.comment.body, 'sdlc-grant-v2 ') || contains(github.event.changes.body.from, 'sdlc-grant-v2 ')` (**MUST-6:** catches edits that *remove* a grant line, not just edits that keep it).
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
| Expiry (`exp`) before merge | **Decision 2:** `POST` new `in_progress` run (fallback: `completed/failure` `expired`) **AND** `bin/merge-pr.mjs` re-verifies `exp > now` inside `doMerge()` even when `CLEAN` | Same | Same | Unsafe |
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
    Success --> Pending: Grant expired before merge (POST new in_progress; fallback Failure code=expired — Decision 2 / MUST-3)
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
   - **Decision 2 (locked with fallback):** Treat as `state: 'pending'`, `code: 'expired'`, `title: 'Waiting for grant'`, `summary: 'Waiting for grant: previous grant expired at <exp>.'` — **using `POST` (not `PATCH`)** when flipping from `completed/success`.
   - **Fallback (MUST-3):** If the mandatory live throwaway-PR experiment shows that an older `completed/success` + newer `in_progress` on the same SHA still reports `mergeStateStatus === 'CLEAN'`, switch expiry transition to **`POST` `status: 'completed', conclusion: 'failure'`, `code: 'expired'`**.
5. **Real errors** (`bad_signature`, `malformed`, `credential_id_mismatch`, `origin_mismatch`, `challenge_mismatch`, `rpid_hash_mismatch`, `user_not_present`, `user_not_verified`, `repo_mismatch`, `pr_mismatch`, `exp_too_far`, `duplicate_entries`, `unsorted_entries`, `input_too_large`, `too_many_entries`, `ambiguous_head`, `credential_unavailable`, `api_error`, `verification_limit`) → `state: 'invalid'`, `conclusion: 'failure'` with exact structured reason code.

### Junk-Comment DoS Protection (MUST-5)

In current `bin/grant-valid.mjs:33, 70-79`, comments are sorted newest-first and verified up to `MAX_VERIFY_ATTEMPTS = 500`. An attacker who posts 100 comments containing 5 junk `sdlc-grant-v2 ` lines each (500 attempts) *newer* than James's valid grant comment can exhaust `MAX_VERIFY_ATTEMPTS` and flip a validly granted PR to `failure` (`verification_limit`).

**Fix:**
1. **Priority ordering (hint only, never authority):** Partition candidate comments into two buckets before iterating:
   - Bucket 1: comments authored by `sdlc-grant-relay[bot]` (App ID `6317207`, `performed_via_github_app?.id === 6317207`).
   - Bucket 2: all other comments.
   - Within each bucket, newest first. **Every** candidate still undergoes full WebAuthn signature verification — the app identity is strictly a verification-order hint so spam cannot starve a valid relayed grant.
2. **Per-author/per-comment cap for Bucket 2:** Cap verification attempts at a bounded budget per non-relay author (e.g., `MAX_PER_AUTHOR_ATTEMPTS = 10` per PR evaluation) so a single spamming account cannot consume the global `MAX_VERIFY_ATTEMPTS = 500` budget.
3. Valid grant still wins over unrelated junk comments anywhere within the buckets.

### Check-Run Lifecycle & Concurrency Race Mitigation (MUST-3, MUST-4, NICE-2)

GitHub's Checks API treats `completed` check runs as **terminal**: you can `PATCH` an `in_progress` run to `completed`, or update an `in_progress` run's output, but transitioning `completed` → `in_progress` **MUST use `POST`** to create a new check run on the same SHA.

**Operations table:**

| Existing Latest Run (`app.id === 15368`) | New Computed State | API Operation |
|---|---|---|
| None | `pending` | `POST` `status: 'in_progress'`, `output: { title: 'Waiting for grant', summary }` |
| `in_progress` | `pending` | `PATCH` output only if summary changed; else no-op |
| `completed/success` | `pending` (expiry — Decision 2) | **`POST`** new `status: 'in_progress'` (or `POST completed/failure` `code: 'expired'` under MUST-3 fallback) |
| `completed/failure` | `pending` (new head / cleared bad comment) | `POST` new `status: 'in_progress'` |
| None | `valid` | `POST` `status: 'completed', conclusion: 'success'` |
| `in_progress` | `valid` | `PATCH` to `status: 'completed', conclusion: 'success'` |
| `completed/success` | `valid` | No-op |
| `completed/failure` | `valid` | `POST` `status: 'completed', conclusion: 'success'` |
| None | `invalid` | `POST` `status: 'completed', conclusion: 'failure'` |
| `in_progress` | `invalid` | `PATCH` to `status: 'completed', conclusion: 'failure'` |
| `completed/failure` | `invalid` | `POST` only if summary changed; else no-op |
| `completed/success` | `invalid` | Re-read comments & `newestRun()` first; only `POST` failure if grant truly invalid/missing/expired |

**Concurrency (`pr-<n>` vs `sweep` — MUST-4):**
Because `issue_comment` runs in slot `pr-<n>` while `schedule`/`workflow_run`/`workflow_dispatch` run in slot `sweep`, both can execute concurrently on the same PR:
1. Immediately before **any** `POST` or `PATCH`, re-read `GET /pulls/{n}` (confirm `head.sha`, `state === 'open'`, `base.ref === 'main'`) and `newestRun(api, root, head)`.
2. If a concurrent run already wrote a newer `completed/success` run since our read started, **abort the write** (re-verify comments first if `sweep` is checking expiry). Never let a stale `sweep` that saw "no grant" overwrite a fresh `pr-<n>` `completed/success` with `in_progress`.
3. Prefer a single check-run mutation path keyed by `external_id: grant-valid:${number}:${sha}` so `bin/grant-valid.mjs` detects any unexpected competing run on the same SHA.
4. **Crashed/cancelled workflow recovery (NICE-2):** If `grant-valid.yml` crashes or is cancelled after creating `in_progress`, the check remains `in_progress` (fail-closed, blocks merge) until the next 5-minute `schedule` sweep completes it.

### MUST-3 Mandatory Live Throwaway-PR Experiment (BLOCKED — Required Before Build)

**Status as of 2026-12-22T11:55Z: BLOCKED (cannot be executed by worker without prohibited actions).**

- **What must be proved live before build:** On a throwaway PR against `main` with ruleset `30002657` active and all other required checks green, verify what GitHub reports for GraphQL `mergeStateStatus` when commit SHA `X` has:
  1. An **older** `completed / success` check run named `sdlc / grant-valid` (`app.id = 15368`), AND
  2. A **newer** `in_progress` check run named `sdlc / grant-valid` (`app.id = 15368`) created via `POST /repos/.../check-runs`.
  - If `mergeStateStatus === 'BLOCKED'`: Decision 2 (`POST in_progress` on expiry) is **confirmed**.
  - If `mergeStateStatus === 'CLEAN'`: Decision 2 **fails closed rule** → must use the **fallback**: `POST completed / failure` with `code: 'expired'`.
- **Why this worker could NOT run it now:**
  - Ruleset `30002657` requires `sdlc / grant-valid` from **`integration_id: 15368` (GitHub Actions)**. Only a GitHub Actions workflow using `GITHUB_TOKEN` with `checks: write` can emit a check run with `app.id === 15368`.
  - `agent-sdlc-tools` intentionally has **no `workflows` permission** and **no `checks: write` permission** (`docs/worker-token.md`), so a worker cannot push a throwaway workflow branch in `agent-tools` via `bin/push-from-container.sh` / `sdlc pr open`.
  - Creating check runs with a personal token outside GitHub Actions is prohibited and would not match `integration_id: 15368`.
- **Exact experiment for James / Patricia (admin) to run before build:**
  1. On a throwaway branch in `JamesMillerBlog/agent-tools` (e.g., `sdlc/JAM-373/gv-check-experiment`, never merge), add a temporary workflow using `GITHUB_TOKEN` (`checks: write`) on `workflow_dispatch` that:
     - Step 1: `POST /repos/.../check-runs` (`name: 'sdlc / grant-valid'`, `status: 'completed'`, `conclusion: 'success'`, `head_sha`). Record check run ID + timestamp + GraphQL `mergeStateStatus`.
     - Step 2: `POST /repos/.../check-runs` (`name: 'sdlc / grant-valid'`, `status: 'in_progress'`, `head_sha`). Record check run ID + timestamp + GraphQL `mergeStateStatus`.
     - Step 3 (optional cleanup): `PATCH` step 2 to `completed / failure`.
  2. Delete the throwaway branch / close the PR without merging and record observed results with timestamps in this doc.

### Files to Change (Locked / Grant Code per JAM-374 vs Normal)

> **JAM-374 Note (Grant Code & Exception Set):** Under JAM-374, gate and grant-check code requires an **admin patch step** (under `patches/grant-waiting/`) or a **second signal** (James explicitly approving that PR). **Dependency with PR #123 (`docs/ticket-scope-lock-design.md`):** PR #123 must place **all of `.github/workflows/**`** (not just 7 named workflow files) in `GATE_GRANT_EXCEPTION_PATHS` (MUST-1), and should consider adding `bin/merge-pr.mjs` as the final human-merge guard (NICE-3).

| File | Repo | Classification | Change |
|---|---|---|---|
| `.github/workflows/**` | both | **LOCKED / Exception set (all workflows — MUST-1)** | PR #123 dependency: cover every workflow file so no PR can add a `checks: write` spoofing workflow without admin patch / second signal. |
| `src/lib/grant.js` | `agent-tools` | **Grant code** (admin patch / second signal) | No breaking change (already returns structured reason codes). Optional export of reason constants. |
| `src/lib/grant-comment.js` | `agent-tools` | **Grant code** (admin patch / second signal) | Shared extractor (`extractGrantLines`), no breaking change. |
| `bin/grant-valid.mjs` | `agent-tools` | **LOCKED / Grant code** (admin patch under `patches/grant-waiting/`) | Extend `evaluatePasskeyGrant()` (`state: 'pending' | 'valid' | 'invalid'`, `code`, `detail`, `commentId`, `commentCreatedAt`, `grantExp`), add relay-app priority hint + per-author junk cap (MUST-5), re-read PR + `newestRun()` before writing (MUST-4), POST/PATCH lifecycle with no-op idempotency (MUST-3). |
| `.github/workflows/self-gate.yml` | `agent-tools` | **LOCKED / Gate workflow** (admin patch under `patches/grant-waiting/`) | Remove native `grant-valid` job so only **one** check named `sdlc / grant-valid` exists. |
| `.github/workflows/grant-valid.yml` | `agent-tools` | **LOCKED / Grant workflow** (admin patch under `patches/grant-waiting/`) | Restore `checks: write` (remove `actions: write`); `workflow_run: [requested, completed]` resolving open PRs by `head_sha`; `issue_comment` matching `comment.body` **or** `changes.body.from` (MUST-6); keep `pr-<n>`, `skip-<run_id>`, `sweep` slots. |
| `bin/merge-pr.mjs` | `agent-tools` | **Recommended in exception set (NICE-3)** | **MUST-2:** Call `verifiedGrantExists()` (signature + `exp > now`) inside `doMerge()` right before `gh pr merge`, even when `mergeStateStatus === 'CLEAN'`. Also exit `BLOCKED` immediately on `Waiting for grant` instead of spinning to `--timeout`. |
| `.github/workflows/sdlc.yml` | `blog` | **LOCKED / Gate workflow** (admin patch under `patches/grant-waiting/`) | Remove native `grant-valid` job so only one check named `sdlc / grant-valid` exists. |
| `.github/workflows/grant-valid.yml` | `blog` | **LOCKED / Grant workflow** (admin patch under `patches/grant-waiting/`) | Restore `checks: write`; update pinned image digest to match rebuilt `agent-tools` image (Decision 3 / NICE-6). |
| `scripts/release/sdlc-workflow.test.mjs` | `blog` | Normal (atomic with blog patch) | Update assertions from native `grant-valid` job to trusted `checks: write` publisher workflow. |
| `test/grant-waiting*.test.js` | `agent-tools` | Normal | Failing-first tests for `REQ-GV-1..10`, `REQ-GP-1..8`, concurrency race, >500 junk DoS, `edited` removal, stuck `in_progress` recovery, and Decision 4 tests (a)–(f). |
| `patches/grant-waiting/*` | `agent-tools` | Normal | Admin patches + expected YAML fixtures + README. |

### Test Plan (One Failing-First Test Per Requirement)

Each test is written **before** implementation and must fail against current `main`.

| ID | Requirement | Failing-First Test | Proof Format |
|---|---|---|---|
| **REQ-GV-1** | Pending without grant | `checkPullRequest()` with zero grant comments POSTs `status: 'in_progress'`, no `conclusion`, `output.title === 'Waiting for grant'`. | `vitest run` failure before patch, pass after + throwaway PR API JSON (`status: "in_progress"`, `conclusion: null`). |
| **REQ-GV-2** | Success with valid grant | `checkPullRequest()` with existing `in_progress` run and valid current-head grant comment PATCHes that run to `status: 'completed'`, `conclusion: 'success'`. | `vitest run` pass + throwaway PR API JSON (`conclusion: "success"`, same check run ID). |
| **REQ-GV-3** | Failure on bad signature | `checkPullRequest()` with tampered signature and no other valid grant produces `completed / failure` with `code: 'bad_signature'`. | `vitest run` pass + output summary containing `bad_signature`. |
| **REQ-GV-4** | Expired grant handling + merge-time guard (MUST-2, MUST-3) | (a) Expired `completed/success` triggers **`POST`** of new `in_progress` run (or `completed/failure` `code: 'expired'` under MUST-3 fallback). (b) `bin/merge-pr.mjs` **refuses** to merge a PR with `mergeStateStatus === 'CLEAN'` when `verifiedGrantExists()` reports expired. | `vitest run` pass for both (a) and (b). |
| **REQ-GV-5** | Older-head grant shows waiting (Decision 1) | Valid grant for SHA `A`, PR pushed to SHA `B` → `in_progress` with `"Waiting for grant: PR changed since grant"`. Test also documents/asserts behavior for wrong-SHA grant posted *after* `B`. | `vitest run` pass + throwaway PR API JSON. |
| **REQ-GV-6** | Stays blocking while pending (incl. MUST-3) | Throwaway PR with `sdlc / grant-valid` `in_progress` (and separately: older `completed/success` + newer `in_progress`) reports GraphQL `mergeStateStatus === 'BLOCKED'`; `bin/merge-pr.mjs` exits `1`. | Timestamped `gh api graphql` output + `bin/merge-pr.mjs` exit code `1`. |
| **REQ-GV-7** | Name, app ID & image digest alignment (Decision 3, NICE-6) | `CONTEXT === 'sdlc / grant-valid'`, no duplicate producer in `self-gate.yml`/`sdlc.yml`, `app.id === 15368`, rulesets untouched, and `blog`'s `grant-valid.yml` digest matches rebuilt `agent-tools` image digest. | `vitest run` + `gh api` ruleset diff empty. |
| **REQ-GV-8** | Cannot be forged by PR workflow + competing run detection (MUST-1) | Scans **every** `.github/workflows/*.yml` (not just 3 files): asserts only `grant-valid.yml` requests `checks: write` or emits `sdlc / grant-valid`; no `pull_request_target` in `grant-valid.yml`; failing-first test verifies behavior of `bin/grant-valid.mjs` and `bin/merge-pr.mjs` when a competing same-name `sdlc / grant-valid` run exists (different suite / non-matching `external_id`). | `vitest run` YAML scan + `actionlint`. |
| **REQ-GV-9** | New head resets to pending | Push of new commit SHA with no grant for new SHA produces `in_progress` ("Waiting for grant") on the new SHA while old SHA remains untouched; GraphQL `mergeStateStatus === 'BLOCKED'`. | `vitest run` + throwaway PR negative-control API JSON. |
| **REQ-GV-10** | `agent-sdlc-tools` lacks `workflows` & `checks: write` (MUST-1) | (a) Read-only installation permissions API audit asserts `workflows` and `checks: write` are absent from `agent-sdlc-tools`. (b) Unit test asserts `sdlc` worker / `pr-open` path never writes under `.github/workflows/**`. | Audit JSON (no secrets) + `vitest run` pass. |

**Additional targeted unit tests required:**
- **Concurrency race (MUST-4):** Simulate `sweep` reading no grant while `pr-<n>` writes `completed/success` → `sweep` re-reads `newestRun()` and does **not** overwrite `completed/success` with `in_progress`.
- **>500 junk-comment DoS (MUST-5):** 100 junk comments × 5 lines newer than a valid relayed grant → valid relayed grant is still verified first and returns `state: 'valid'`.
- **`edited` comment removing grant line (MUST-6):** Event where `comment.body` has no grant line but `changes.body.from` contains `sdlc-grant-v2 ` triggers `grant-valid.yml`.
- **Stuck `in_progress` recovery (NICE-2):** Cancelled/crashed run leaving `in_progress` is resolved by the next `schedule` sweep.

### Migration / Rollout Order & Rollback

1. **Resolve prerequisites:**
   - Complete the MUST-3 live throwaway-PR experiment (`completed/success` + newer `in_progress` → `BLOCKED` or `CLEAN`) and record timestamped results.
   - Coordinate PR #123 (JAM-374) so **all** of `.github/workflows/**` (and ideally `bin/merge-pr.mjs`) are in `GATE_GRANT_EXCEPTION_PATHS`.
2. **Merge design PR** (this document) after fresh re-review.
3. **Build PR (normal paths + patches):** Update `bin/merge-pr.mjs`, tests (`REQ-GV-1..10`, `REQ-GP-1..8`, Decision 4 (a)–(f)), and admin patches under `patches/grant-waiting/`.
4. **Rebuild pinned `sdlc` image** and record the single new digest for **both** `agent-tools` (currently `7c006650...`) and `blog` (currently `c803f144...`).
5. **Pre-cutover open PR inventory (MUST-6):** List all open PRs in `agent-tools` and `blog` whose branch predates the cutover commit (they still carry the old native `grant-valid` job in `self-gate.yml`/`sdlc.yml`). Either rebase them onto `main` or skip creating a synthetic run while a native `sdlc / grant-valid` job is running or completed on that SHA.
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
2. **Decision 2 — Expiry before merge → waiting + merge-time check + fallback:** Flip back to `in_progress` via **`POST`** (not `PATCH`), add mandatory `verifiedGrantExists()` check inside `bin/merge-pr.mjs` `doMerge()` even when `CLEAN` (MUST-2), and use `POST completed/failure` (`code: 'expired'`) as fallback if the live MUST-3 experiment shows older `success` + newer `in_progress` stays `CLEAN`.
3. **Decision 3 — `blog` uses pinned image:** Track both digests explicitly (`agent-tools` `7c006650...`, `blog` `c803f144...`) and enforce alignment with a digest-drift test (`REQ-GV-7`).
4. **Decision 4 — Worker endpoint for grant status:** Use `relay/private-page.mjs` with the installation token, never browser → GitHub directly; cover acceptance tests (a)–(f).

### Remaining Blockers Before Implementation

1. **PR #123 coordination (MUST-1):** Confirm `GATE_GRANT_EXCEPTION_PATHS` in `docs/ticket-scope-lock-design.md` (JAM-374) covers **all** of `.github/workflows/**` (and consider `bin/merge-pr.mjs`).
2. **MUST-3 live throwaway-PR experiment:** Admin (James/Patricia) runs the 2-step `POST completed/success` → `POST in_progress` workflow test on a throwaway PR against ruleset `30002657` and records whether `mergeStateStatus` is `BLOCKED` or `CLEAN`.
3. **PR #69 merge-box quirk:** Still requires throwaway-PR acceptance after build before rolling out to `blog`.
