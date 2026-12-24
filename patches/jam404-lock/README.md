# Admin Patches for [JAM-404](https://linear.app/james-miller-home-lab/issue/JAM-404) (`jam404-lock`)

These unified diffs touch locked paths and must be applied by an admin on `main` after the `JAM-404` PR merges.

## Apply Order

1. `ci-gate-immutable.patch` — updates `src/commands/ci.js` to export `checkLocalImmutability` (exit `25` on planner-test or `forbidden-files` touches).
2. `protected-paths-plan-record.patch` — inserts `src/lib/plan-record.js` into `.sdlc/protected-paths` immediately after `src/lib/attest.js` (before the trailing 3 lines `rules/attest-ca.pub`, `image.lock`, `patches/cp5/**`), preserving the hunk context of `patches/ts-gate-s2/01-protected-paths.patch`.

## Why `.github/workflows/contract-gate.yml` Is Untouched

`.github/workflows/contract-gate.yml` is byte-pinned to `CONTRACT_GATE_TEMPLATE_SHA256` (`9bf8caef...`) in `test/grant-job-workflow.test.js` and asserted byte-identical to `patches/proofs-activation-v3/contract-gate.yml.txt` in `test/contract-gate-mjs-fix.test.js`. Because `runContractGate()` in `src/lib/contract-gate.js` already defaults `TEST_WORKFLOW_PATH` to `.github/workflows/test.yml`, no workflow patch is needed.

## Commands

```sh
git apply --check patches/jam404-lock/ci-gate-immutable.patch \
  patches/jam404-lock/protected-paths-plan-record.patch

git apply patches/jam404-lock/ci-gate-immutable.patch \
  patches/jam404-lock/protected-paths-plan-record.patch
```

## Rollback

```sh
git apply -R patches/jam404-lock/protected-paths-plan-record.patch \
  patches/jam404-lock/ci-gate-immutable.patch
```

## Post-Apply Follow-Up

After landing these patches on `main`, rebuild and redeploy the grant-page relay assets (`relay/build-assets.mjs`) so the passkey approval page parses and displays contracts containing `forbidden-files` and `plannerTests`.
