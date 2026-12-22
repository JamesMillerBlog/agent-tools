# JAM-373 Grant-Valid Waiting State Patches

Admin patch bundle implementing `docs/grant-valid-waiting-design.md` (Option A) and `REQ-GV-11` alignment with `docs/ticket-scope-lock-design.md`.

## Files in this bundle

- **`agent-tools.patch`** — Applies cleanly to `bin/` + `src/` + `rules/` (used directly by the `REQ-GV-1` and `REQ-GV-9` inline proof checks):
  - `bin/grant-valid.mjs`:
    - Waiting state (`status: 'in_progress'`, no `conclusion` key, `output.title: 'Waiting for grant'`) when no grant exists or only an older-head grant exists (`sha_mismatch`).
    - Same-run `PATCH` from `in_progress` to `completed/success` on valid current-head grant; `eval_id=<run_id>:<iso>` stamp.
    - `bad_signature` (and other real errors) -> `completed/failure` with exact `code=`.
    - `expired` -> `completed/failure` with `code=expired` (`POST` on `completed/success`, `PATCH` on `in_progress`); fresh valid grant afterward `POST`s a new `completed/success` run.
    - Junk-comment DoS protection: relay app (`performed_via_github_app.id === 6317207` or `sdlc-grant-relay[bot]`) priority bucket + `MAX_PER_AUTHOR_ATTEMPTS = 10` per author in bucket 2 (skip, never abort); pagination bound without valid grant fails closed to `pending`.
    - Pre-write `newestRun()` race guard (aborts stale `success` if another run completed as `failure`).
    - Competing run detection (`external_id` mismatch on `app.id === 15368`).
    - Exception-set enforcement (`GATE_GRANT_EXCEPTION_PATHS` + `sdlc-grant-exception-v1`, UTF-16 code-unit sort, NFC check, strict domain separation; failure code `exception_grant_missing`).
    - Enrolled PR contract-gate enforcement (`classifyEnrollment(pr)` -> newest `contract-gate-enrolled` run for current head must be `completed/success`; missing/failed/skipped/older-head fails closed with `contract_gate_failed`).
  - `bin/merge-pr.mjs`:
    - Exits `1` immediately on non-completed (`in_progress` / `Waiting for grant`) `sdlc / grant-valid` run instead of spinning to `--timeout`.
    - Checks competing `app.id === 15368` `sdlc / grant-valid` runs.
    - Inside `doMerge()` (even when `mergeStateStatus === 'CLEAN'`): re-verifies live `sdlc-grant-v2` (expiry/signature), `sdlc-grant-exception-v1` (for exception-set PRs), and `contract-gate-enrolled` = `success` (for enrolled PRs).
- **`agent-tools-workflows.patch`** — Companion workflow patch for `JamesMillerBlog/agent-tools`:
  - `.github/workflows/self-gate.yml`: removes native `grant-valid` job (single producer rule); keeps `cancel-in-progress` scoped to `synchronize && run_attempt == 1` so `sdlc / gate` is never skipped or cancelled on `edited`.
  - `.github/workflows/grant-valid.yml`: restores `checks: write` (removes `actions: write`), triggers on `workflow_run: [requested, completed]`, matches both `sdlc-grant-v2 ` and `sdlc-grant-exception-v1 ` in `comment.body` and `action == 'edited' && changes.body.from` (in both `concurrency.group` and `jobs.recheck.if`), and invokes `checkPullRequest()`.
  - `.github/workflows/pr-artifacts.yml`: adds job-level `if:` guard for non-body `edited` events (`changes.body.from != null`) plus a `body-guard` step comparing attest block, `Ticket:` lines, and `sdlc-proofs` links before running subsequent steps.
- **`blog.patch`** — Separate patch for **`JamesMillerBlog/blog`** (**not** part of the `agent-tools` proof contract):
  - `.github/workflows/sdlc.yml`: removes native `grant-valid` job.
  - `.github/workflows/grant-valid.yml`: switches to `checks: write`, `workflow_run: [requested, completed]`, `edited` `changes.body.from` + `sdlc-grant-exception-v1 ` filter, invoking `checkPullRequest()`.
  - *Note*: Before landing on `blog`, bump the pinned `sdlc` container image digest to match the rebuilt `agent-tools` image digest containing `bin/grant-valid.mjs`.
- **`expected/.github/workflows/*.yml.txt`** — Expected post-patch YAML fixtures for `agent-tools`.

## Landing order (for Patricia)

1. Rebuild the pinned `sdlc` image once (containing `bin/grant-valid.mjs` and JAM-374 changes if ready).
2. In `JamesMillerBlog/agent-tools`: apply `agent-tools.patch`, `agent-tools-workflows.patch`, and (if needed) updated apply-tests patch `agent-tools-tests.patch` atomically.
3. Verify throwaway PR shows `in_progress` ("Waiting for grant") -> `completed/success` -> `CLEAN`.
4. Separately, in `JamesMillerBlog/blog`: apply `blog.patch` with the matching image digest.

## Review follow-up notes

- **Declined NICE #10 (import from `src/lib/exception-paths.js`):** `src/lib/exception-paths.js` does not exist on `main` yet (ships in JAM-374); `bin/grant-valid.mjs` keeps the embedded `GATE_GRANT_EXCEPTION_PATHS` copy with ASCII case-folded matching until JAM-374 lands.
