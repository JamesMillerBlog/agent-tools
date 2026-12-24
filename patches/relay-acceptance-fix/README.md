# Relay Acceptance Fixture Fix (`JAM-424`)

## Problem

After Decision D4 added `grant-page-src/**` and `relay/**` to `LOCKED` (in `src/lib/contract-format.js` and `.sdlc/protected-paths`), `node --test relay/private-page.acceptance.mjs` fails `REQ-GRD-2`, `REQ-GRD-3`, and `REQ-GRD-4` with `"scope glob overlaps locked path"` because `makeContractFixture()` puts `"grant-page-src/grant.js"` and `"relay/contract-page.js"` in `allowed-files`.

Because `relay/**` is a locked path, this change is delivered as an apply-only admin patch rather than editing `relay/private-page.acceptance.mjs` directly.

## What `relay-acceptance.patch` Changes

Updates only `relay/private-page.acceptance.mjs` (6 lines across 2 hunks):

1. In `makeContractFixture()`, replaces the two locked fixture paths with unlocked-but-sensitive paths that are still flagged red by `isSensitiveFile` in `relay/contract-page.js`:
   - `"grant-page-src/grant.js"` → `"src/lib/contract-authority.js"` (matches `"src/lib/contract-*"`)
   - `"relay/contract-page.js"` → `"src/lib/proof-contract.js"` (matches `"src/lib/proof-contract*"`)
   - `"src/ui/plain.js"` remains unchanged (ordinary, non-sensitive file)
2. In `REQ-GRD-3`, updates the two corresponding `flagged.some(...)` assertions and messages to check `"src/lib/contract-authority.js"` and `"src/lib/proof-contract.js"`.

All 14 test cases, exact assertion counts, heading checks, direct `isSensitiveFile` checks, and signed-bytes expectations are preserved. `LOCKED`, `.sdlc/protected-paths`, and `validateContract` are untouched.

## Landing & Verification (Admin)

On `main`, apply the patch:

```sh
git apply --check patches/relay-acceptance-fix/relay-acceptance.patch
git apply patches/relay-acceptance-fix/relay-acceptance.patch
```

Then verify:

```sh
node --test relay/private-page.acceptance.mjs
npm test
```

Both commands should exit `0` (all 14 tests in `relay/private-page.acceptance.mjs` and the full Vitest suite including `test/relay-acceptance-fix.test.js` in post-landing `applied` mode).
