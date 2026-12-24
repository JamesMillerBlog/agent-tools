# JAM-391 / JAM-419 Revert Exception-Grant Admin Patch

Admin patch bundle reverting the protected-files exception-grant mechanism (`sdlc-grant-exception-v1`) per
[JAM-391](https://linear.app/james-miller-home-lab/issue/JAM-391), refreshed against `main` (`ee804ce`, post-JAM-394) by
[JAM-419](https://linear.app/james-miller-home-lab/issue/JAM-419) (superseding [PR #145](https://github.com/JamesMillerBlog/agent-tools/pull/145)), and `docs/grant-valid-waiting-design.md` / `docs/ticket-scope-lock-design.md` (both marked reverted).

- Ticket: JAM-419 (supersedes PR #145 / JAM-391; builder PR contains unlocked tests/docs/patch files only; this patch is the locked/exception-route part).
- The builder PR that carries this patch is a **review record**: Patricia lands the patch as admin and closes both the refresh PR and PR #145; neither PR is ever merged by an agent.

## Files in this bundle

- **`agent-tools.patch`** — The only patch in this bundle. Applies cleanly to a checkout of `JamesMillerBlog/agent-tools` `main` (`ee804ce`, post-JAM-394) and touches exactly four locked/exception-route files:
  - `bin/grant-valid.mjs`: removes `EXCEPTION_GRANT_PREFIX`, `MAX_EXCEPTION_PATHS`, `MAX_EXCEPTION_BYTES`, `MAX_EXCEPTION_LINE_BYTES`, `GATE_GRANT_EXCEPTION_PATHS`, `isExceptionPath`, `touchedExceptionPaths`, `extractExceptionGrantLines`, `exceptionGrantChallenge`, `verifyExceptionGrant`, `evaluateExceptionGrant`, the `exception_grant_missing` title case, and the exception-set check block in `checkPullRequest` (including its file-list pagination and `files_truncated` guard). Keeps `evaluatePasskeyGrant`, `evaluateGrant`, `checkContractGateEnrolled`, `orderCommentsWithPriority`, `compareUtf16`, `MAX_FILE_PAGES`, and `MAX_PR_FILES` (the latter two remain exported for the JAM-390 contract-as-grant file-list truncation guard and `self-gate.yml`).
  - `bin/merge-pr.mjs`: removes the `touchedExceptionPaths` / `extractExceptionGrantLines` / `verifyExceptionGrant` / `compareUtf16` / `MAX_FILE_PAGES` / `MAX_PR_FILES` imports, the `verifiedExceptionGrantExists()` function, and its call in `doMerge()`. Keeps `verifiedGrantExists()` and `checkContractGateEnrolledForMerge()` exactly as before.
  - `.github/workflows/grant-valid.yml`: refreshed for the JAM-394 rerun-only companion workflow (`sdlc-grant-job-recheck-`, `permissions: actions: write`, no `checks: write`). Removes `contains(..., 'sdlc-grant-exception-v1 ')` from `concurrency.group` and `jobs.recheck.if` while preserving `sdlc-grant-v2 `, `edited` `changes.body.from`, `run_attempt == 1`, and `actions: write`.
  - `.github/workflows/self-gate.yml`: removes the `touchedExceptionPaths` and `evaluateExceptionGrant` imports from `/opt/agent-tools/bin/grant-valid.mjs`, the `exceptionPaths`/`exceptionVerdict` evaluation block, and the `if (exceptionVerdict ...)` mid-validation expiry check so the native `sdlc / grant-valid` job will not crash with `SyntaxError` after the image rebuild. Preserves every other guard (`pull_request` event check, repo regex, integer PR & 40-hex head SHA, live PR fetch, default-branch `loadCredential`, `commentsTruncated`, `evaluatePasskeyGrant`, 3000-file truncation guard `MAX_FILE_PAGES`/`MAX_PR_FILES`/`pr.changed_files > files.length`, `checkContractGateEnrolled`, shared-head ambiguity guard, post-validation live PR re-read, and passkey expiry re-check).
  - **Not touched by this patch:** `.sdlc/protected-paths`, `src/commands/ci.js`, `src/lib/protected.js`, and `LOCKED` in `src/lib/contract-format.js` — locked-path enforcement stays intact (verified by `REQ-NOEXC-5`).

## Landing order (for Patricia)

1. Do **not** merge the builder PR directly as an agent; treat it as a review record.
2. In **one combined admin commit** on `JamesMillerBlog/agent-tools` `main` (Decision D4/D5):
   - Apply `patches/revert-exception-grant/agent-tools.patch` (updating `bin/grant-valid.mjs`, `bin/merge-pr.mjs`, `.github/workflows/grant-valid.yml`, and `.github/workflows/self-gate.yml`).
   - Simultaneously apply the **Decision D4 protected-paths expansion**, adding all six formerly exception-only security-critical path groups to `.sdlc/protected-paths` and `LOCKED` (`src/lib/contract-format.js`) so nothing is left unprotected when `GATE_GRANT_EXCEPTION_PATHS` disappears:
     - `bin/merge-pr.mjs`
     - `bin/merge-pr.sh`
     - `image/**`
     - `relay/**`
     - `grant-page-src/**`
     - `grant-page/**`
   - If JAM-390 `patches/contract-as-grant/agent-tools.patch` is ready, include it in the same admin commit.
   - Include the cleaned `test/grant-native-logic.test.js`, `test/grant-native-workflow.test.js`, and PR #145's unlocked test/doc updates (plus `test/revert-exception-grant.test.js` and `test/fix-pr145-refresh.test.js`).
3. Rebuild the pinned `sdlc` container image **once** and bump `image.lock` plus all workflow image digest pins once.
4. Mirror the `grant-valid.yml` / `sdlc.yml` trigger and native-job cleanup into `JamesMillerBlog/blog` with the same rebuilt image digest.
5. Close PR #145 and the JAM-419 refresh PR once the combined admin commit lands.

**Which exception-only paths are NOT added to `.sdlc/protected-paths` / `LOCKED`, on purpose (Decision D4):** the remaining formerly exception-listed non-locked code — `src/lib/contract-*.js`, `src/lib/proof-*.js`, `src/lib/grant*.js`, `src/lib/pr-threads.js`, `src/cli.js`, `bin/sdlc`, `bin/grant-verify.mjs`, `bin/grant-post.mjs`, `bin/grant-request*`, `package.json`, `package-lock.json`, `templates/**`, `recipes/mac-docker/**`, `skills/worker/sdlc-build/SKILL.md`, and other non-locked entries of the old `GATE_GRANT_EXCEPTION_PATHS` — is **intentionally** left to the contract `allowed-files` scope (which every enrolled PR must match) plus the normal per-PR `sdlc-grant-v2` passkey grant, as the approved JAM-390/391 plan assigns them. This is the plan's single-mechanism split: only the six genuinely security-critical groups above become strictly admin-patch-only; everything else keeps exactly the protection every other unlocked repo file already has. The companion `patches/contract-as-grant/agent-tools.patch` (JAM-390) additionally re-verifies at grant/merge time that no changed file (including `previous_filename`) overlaps `.sdlc/protected-paths` ∪ `LOCKED` and that planner tests are unchanged for opted-in contracts, so contract-scope coverage is enforced live, not just at gate time.

## Rollback

Revert the single admin commit on `main` (restoring the previous `image.lock` digest and workflow files). Existing `sdlc-grant-v2` grants keep working on both old and new code; no wire-format change is involved in this revert.
