# JAM-391 / JAM-419 Revert Exception-Grant Admin Patch Bundle

Admin patch bundle reverting the protected-files exception-grant mechanism (`sdlc-grant-exception-v1`) per
[JAM-391](https://linear.app/james-miller-home-lab/issue/JAM-391) and refreshed against `main` (`ee804ce`, post-[JAM-394](https://linear.app/james-miller-home-lab/issue/JAM-394)) per
[JAM-419](https://linear.app/james-miller-home-lab/issue/JAM-419) (superseding [PR #145](https://github.com/JamesMillerBlog/agent-tools/pull/145)).

- Ticket: [JAM-419](https://linear.app/james-miller-home-lab/issue/JAM-419) (builder PR: unlocked tests/docs/patch files only; these patches are the locked/exception-route part).
- The builder PR that carries this bundle is a **review record**: Patricia lands both patches as admin and closes the PR (and PR #145); the PR itself must never be merged by an agent.

## Files in this bundle

1. **`agent-tools.patch`** — Applies cleanly to `JamesMillerBlog/agent-tools` `main` (post-JAM-394) and touches four locked/exception-route files:
   - `bin/grant-valid.mjs`: removes `EXCEPTION_GRANT_PREFIX`, `MAX_EXCEPTION_PATHS`, `MAX_EXCEPTION_BYTES`, `MAX_EXCEPTION_LINE_BYTES`, `GATE_GRANT_EXCEPTION_PATHS`, `isExceptionPath`, `touchedExceptionPaths`, `extractExceptionGrantLines`, `exceptionGrantChallenge`, `verifyExceptionGrant`, `evaluateExceptionGrant`, the `exception_grant_missing` title case, and the exception-set check block in `checkPullRequest`. Keeps `evaluatePasskeyGrant`, `evaluateGrant`, `checkContractGateEnrolled`, `orderCommentsWithPriority`, `compareUtf16`, `MAX_FILE_PAGES`, and `MAX_PR_FILES`.
   - `bin/merge-pr.mjs`: removes the exception-grant imports, `verifiedExceptionGrantExists()`, and its call in `doMerge()`. Keeps `verifiedGrantExists()` and `checkContractGateEnrolledForMerge()` intact.
   - `.github/workflows/grant-valid.yml`: removes the `contains(..., 'sdlc-grant-exception-v1 ')` trigger matches from `concurrency.group` (`sdlc-grant-job-recheck-`) and `jobs.recheck.if`, preserving `sdlc-grant-v2 `, `edited` `changes.body.from`, `run_attempt == 1`, and `permissions: actions: write` (zero `checks: write`).
   - `.github/workflows/self-gate.yml`: removes the `touchedExceptionPaths` and `evaluateExceptionGrant` imports, the `exceptionPaths`/`exceptionVerdict` evaluation block, and the `if (exceptionVerdict ...)` expiry line from the native `sdlc / grant-valid` job so it does not crash on `SyntaxError` after the image rebuild. Preserves every other fail-closed guard (`pull_request` event check, repo regex, live PR fetch, default-branch `loadCredential`, `commentsTruncated`, `evaluatePasskeyGrant`, 3000-file truncation guard, `checkContractGateEnrolled`, shared-head ambiguity guard, post-validation live PR re-read, and passkey expiry re-check).

2. **`d4-protected-paths-and-locked.patch`** — Apply-only Decision D4 expansion patch so landing requires zero hand-edits:
   - `.sdlc/protected-paths`: inserts the six Decision D4 path groups (`bin/merge-pr.mjs`, `bin/merge-pr.sh`, `image/**`, `relay/**`, `grant-page-src/**`, `grant-page/**`) immediately after `src/lib/plan-record.js` and BEFORE the trailing three lines (`rules/attest-ca.pub`, `image.lock`, `patches/cp5/**`), keeping `patches/ts-gate-s2/01-protected-paths.patch` applying cleanly.
   - `src/lib/contract-format.js`: adds the same six Decision D4 entries to `export const LOCKED`.

## Landing order (for Patricia)

1. Do **not** merge the builder PR directly as an agent; treat it as a review record.
2. In **ONE combined admin commit** on `JamesMillerBlog/agent-tools` `main` (strictly apply-only, zero hand-edits):
   - Apply both admin patches in order:
     1. `git apply patches/revert-exception-grant/agent-tools.patch`
     2. `git apply patches/revert-exception-grant/d4-protected-paths-and-locked.patch`
   - (If JAM-390 `patches/contract-as-grant/agent-tools.patch` is ready, include it in the same admin commit.)
   - Include the cleaned `test/grant-native-logic.test.js`, `test/grant-native-workflow.test.js`, PR #145's byte-identical `test/revert-exception-grant.test.js`, and PR #145's unlocked test/doc updates (including deleting `test/grant-waiting-exception.test.js`).
   - This eliminates any protection gap window when `GATE_GRANT_EXCEPTION_PATHS` disappears by locking all six security-critical Decision D4 groups atomically:
     - `bin/merge-pr.mjs`
     - `bin/merge-pr.sh`
     - `image/**`
     - `relay/**`
     - `grant-page-src/**`
     - `grant-page/**`
3. Rebuild the pinned `sdlc` container image **once** and bump `image.lock` plus all workflow image digest pins once.
4. Mirror the `grant-valid.yml` / `sdlc.yml` trigger and native-job cleanup into `JamesMillerBlog/blog` with the same rebuilt image digest.
5. Close PR #145 and the refresh PR once the combined admin commit lands.

**Which exception-only paths are NOT added to `.sdlc/protected-paths` / `LOCKED`, on purpose (Decision D4):** the remaining formerly exception-listed non-locked code — `src/lib/contract-*.js`, `src/lib/proof-*.js`, `src/lib/grant*.js` (except `src/lib/grant.js`, which stays locked), `src/lib/pr-threads.js`, `src/cli.js`, `bin/sdlc`, `bin/grant-post.mjs`, `bin/grant-request*`, `package.json`, `package-lock.json`, `templates/**`, `recipes/mac-docker/**`, `skills/worker/sdlc-build/SKILL.md`, and other non-locked entries of the old `GATE_GRANT_EXCEPTION_PATHS` — is **intentionally** left to the contract `allowed-files` scope (which every enrolled PR must match) plus the normal per-PR `sdlc-grant-v2` passkey grant. `bin/grant-verify.mjs` and `src/lib/grant.js` remain in `LOCKED` and still require the admin-patch route; never list them in `allowed-files`.

## Rollback

Revert the single admin commit on `main` (restoring the previous `image.lock` digest and workflow files). Existing `sdlc-grant-v2` grants keep working on both old and new code; no wire-format change is involved in this revert.
