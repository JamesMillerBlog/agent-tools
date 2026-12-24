# JAM-391 Revert Exception-Grant Admin Patch

Admin patch bundle reverting the protected-files exception-grant mechanism (`sdlc-grant-exception-v1`) per
[JAM-391](https://linear.app/james-miller-home-lab/issue/JAM-391) and `docs/grant-valid-waiting-design.md` / `docs/ticket-scope-lock-design.md` (both marked reverted by this ticket).

- Ticket: JAM-391 (builder PR: unlocked tests/docs/patch files only; this patch is the locked/exception-route part).
- The builder PR that carries this patch is a **review record**: Patricia lands the patch as admin and closes the PR; the PR itself must never be merged by an agent.

## Files in this bundle

- **`agent-tools.patch`** — The only patch in this bundle. Applies cleanly to a checkout of `JamesMillerBlog/agent-tools` `main` and touches exactly three locked/exception-route files:
  - `bin/grant-valid.mjs`: removes `EXCEPTION_GRANT_PREFIX`, `MAX_EXCEPTION_PATHS`, `MAX_EXCEPTION_BYTES`, `MAX_EXCEPTION_LINE_BYTES`, `GATE_GRANT_EXCEPTION_PATHS`, `isExceptionPath`, `touchedExceptionPaths`, `extractExceptionGrantLines`, `exceptionGrantChallenge`, `verifyExceptionGrant`, `evaluateExceptionGrant`, the `exception_grant_missing` title case, and the exception-set check block in `checkPullRequest` (including its file-list pagination and `files_truncated` guard). Keeps `evaluatePasskeyGrant`, `evaluateGrant`, `checkContractGateEnrolled`, `orderCommentsWithPriority`, `compareUtf16`, `MAX_FILE_PAGES`, and `MAX_PR_FILES` (the latter two remain exported for the JAM-390 contract-as-grant file-list truncation guard).
  - `bin/merge-pr.mjs`: removes the `touchedExceptionPaths` / `extractExceptionGrantLines` / `verifyExceptionGrant` / `compareUtf16` / `MAX_FILE_PAGES` / `MAX_PR_FILES` imports, the `verifiedExceptionGrantExists()` function, and its call in `doMerge()`. Keeps `verifiedGrantExists()` and `checkContractGateEnrolledForMerge()` exactly as before.
  - `.github/workflows/grant-valid.yml`: removes the `contains(..., 'sdlc-grant-exception-v1 ')` trigger matches from both `concurrency.group` and `jobs.recheck.if` while preserving the `sdlc-grant-v2 ` matches.
  - **Not touched by this patch:** `.sdlc/protected-paths`, `src/commands/ci.js`, `src/lib/protected.js`, and `LOCKED` in `src/lib/contract-format.js` — locked-path enforcement stays exactly as-is (verified by `REQ-NOEXC-5`).

## Landing order (for Patricia)

1. Land the JAM-391 builder PR's unlocked files only as review-record context; do **not** merge it (Patricia closes it after landing).
2. Merge the JAM-390 builder PR's unlocked files (per `patches/contract-as-grant/` in that PR, if present).
3. In ONE combined admin commit on `JamesMillerBlog/agent-tools` `main` (per `order.md` and Decision D4/D5 in the JAM-390/391 plan): apply `patches/revert-exception-grant/agent-tools.patch`, apply `patches/contract-as-grant/agent-tools.patch`, and add the formerly exception-only security-critical paths (`bin/merge-pr.mjs`, `bin/merge-pr.sh`, `image/**`, `relay/**`, `grant-page-src/**`, `grant-page/**`) to `.sdlc/protected-paths` and `LOCKED` so nothing is silently unprotected when `GATE_GRANT_EXCEPTION_PATHS` disappears.
4. Rebuild the pinned `sdlc` container image ONCE and bump `image.lock` plus the workflow image digest pins once.
5. Mirror the `grant-valid.yml` trigger cleanup into `JamesMillerBlog/blog`'s matching workflow with the same rebuilt image digest.

**Which exception-only paths are NOT added to `.sdlc/protected-paths` / `LOCKED`, on purpose (Decision D4):** the remaining formerly exception-listed non-locked code — `src/lib/contract-*.js`, `src/lib/proof-*.js`, `src/lib/grant*.js`, `src/lib/pr-threads.js`, `src/cli.js`, `bin/sdlc`, `bin/grant-verify.mjs`, `bin/grant-post.mjs`, `bin/grant-request*`, `package.json`, `package-lock.json`, `templates/**`, `recipes/mac-docker/**`, `skills/worker/sdlc-build/SKILL.md`, and other non-locked entries of the old `GATE_GRANT_EXCEPTION_PATHS` — is **intentionally** left to the contract `allowed-files` scope (which every enrolled PR must match) plus the normal per-PR `sdlc-grant-v2` passkey grant, exactly as the approved JAM-390/391 plan assigns them. This is the plan's single-mechanism split: only the six genuinely security-critical groups above become strictly admin-patch-only; everything else keeps exactly the protection every other unlocked repo file already has. The companion `patches/contract-as-grant/agent-tools.patch` (JAM-390) additionally re-verifies at grant/merge time that no changed file (including `previous_filename`) overlaps `.sdlc/protected-paths` ∪ `LOCKED` and that planner tests are unchanged for opted-in contracts, so contract-scope coverage is enforced live, not just at gate time.

## Rollback

Revert the single admin commit on `main` (restoring the previous `image.lock` digest and workflow files). Existing `sdlc-grant-v2` grants keep working on both old and new code; no wire-format change is involved in this revert.
