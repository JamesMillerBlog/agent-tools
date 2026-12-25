# Opt-In Contract-as-Grant ([JAM-390](https://linear.app/james-miller-home-lab/issue/JAM-390))

## Overview

By default, every PR still requires a per-PR `sdlc-grant-v2` passkey grant. When James explicitly opts in on a contract approval by signing `mergeGrant: true` (along with a non-empty `plannerTests` list of `{ path, sha256 }` digests) inside `sdlc-contract-grant-v1`, that approved Linear proof contract counts as the merge grant for its enrolled PRs.

This design is reconciled with:
- **[JAM-389](https://linear.app/james-miller-home-lab/issue/JAM-389)**: Standard hash-bound contract approvals keep the 24-hour signing window without rejecting non-merge-grant approvals on age, while opted-in `mergeGrant: true` approvals enforce live expiry (`exp > now`) at both `sdlc / grant-valid` and `bin/merge-pr.mjs` time.
- **[JAM-410](https://linear.app/james-miller-home-lab/issue/JAM-410)**: Signed `mergeGrant` and `plannerTests` fields in `src/lib/contract-format.js` and `src/lib/contract-grant.js` are preserved verbatim.
- **[JAM-394](https://linear.app/james-miller-home-lab/issue/JAM-394)**: The admin patch adds `sdlc-contract-grant-v1 ` triggers alongside `sdlc-grant-v2 ` in `.github/workflows/grant-valid.yml` (which already watches `'SDLC contract gate'`).

## What Is Checked

1. **Signed opt-in (`src/lib/contract-format.js`, `src/lib/contract-grant.js`)**: `mergeGrant: true` and `plannerTests` are included in `contractGrantPayload()` before SHA-256 -> WebAuthn challenge verification. Legacy approvals verify with `mergeGrant: false`. Adding, stripping, or setting `mergeGrant: false` fails closed.
2. **Enrollment & ticket binding (`src/lib/contract-as-grant.js`)**: Only enrolled, non-fork PRs whose commit trailer, PR body, and `sdlc/<TICKET>/...` branch agree on one ticket are eligible.
3. **Live approval & expiry**: Re-checks `repo`, `ticket`, `approvedAt <= now`, `exp > now`, and optional `contract.hash` match.
4. **Scope & locked paths**: Refuses truncated file lists (`files_truncated`), any file (including `previous_filename`) matching `LOCKED` or `.sdlc/protected-paths` (`locked_path_changed`), or files outside `allowed-files` (`scope_exceeded`).
5. **Planner test immutability**: `verifyPlannerTestsUnchanged()` fetches each signed planner test at `head_sha` and verifies its exact SHA-256. Empty `plannerTests` fails with `planner_tests_missing`; missing or modified bytes fail with `planner_tests_modified`.
6. **Contract gate**: Requires `contract-gate-enrolled` (Actions app `15368`, `completed/success`) on the current `head_sha`.

## Admin Patch

Locked and exception-route changes are delivered as a unified diff at `patches/contract-as-grant/agent-tools.patch`:
- `bin/grant-valid.mjs`: Exports `evaluatePullRequestGrant()` and evaluates contract-as-grant before falling back to per-PR `sdlc-grant-v2` when not opted in.
- `bin/merge-pr.mjs`: Exports `verifiedContractGrantExists()` and checks live opted-in contract-as-grant in `doMerge()` and the `BLOCKED` recovery path.
- `relay/contract-page.js`: Adds an unchecked-by-default `mergeGrant` opt-in checkbox and passes `mergeGrant: true` (and `plannerTests`) when checked.
- `relay/contract-grants.js`: Logs whether the relayed approval opted into `mergeGrant`.
- `.github/workflows/grant-valid.yml`: Triggers on `sdlc-contract-grant-v1 ` comments in addition to `sdlc-grant-v2 `.
