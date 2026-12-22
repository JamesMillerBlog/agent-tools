# JAM-359 Verification Proof: Opt-in Contract Gate & Grant Page Enrolment

- Branch: `sdlc/JAM-359/contract-gate-enrolment`
- Base: `8424479` (`origin/main`)
- Head: `b0781dcbe15e81d9e4de8909c229c8c50add8f39`

## Commands run

1. Failing-first tests before implementation:
   - `npx vitest run test/contract-gate-enrolment.test.js` -> exit 1 (7 failed | 2 passed)
2. Targeted contract-gate & enrolment tests after implementation:
   - `npx vitest run test/contract-gate-enrolment.test.js test/round3-review-fixes.test.js test/round4-review-fixes.test.js test/simplified-contract-binding.test.js test/pr98-security-review.test.js test/contract-gate.test.js test/contract-binding.test.js` -> exit 0 (7/7 files, 50/50 tests)
3. ESLint on changed JS files:
   - `npx eslint src/lib/contract-binding.js src/lib/contract-gate.js test/contract-gate-enrolment.test.js` -> exit 0
4. Detached-HEAD clone check (patch apply + full suite):
   - `git apply --check patches/proofs-activation-v3/grant-page-contract-check.patch` -> exit 0 (`DETACHED_PATCH_APPLY_CHECK_OK`)
   - `node --test relay/private-page.acceptance.mjs` -> exit 0 (7/7 passed)
   - `npx vitest run --maxWorkers=2` -> exit 0 (96/96 files; 2046 passed | 73 expected fail | 6 skipped)

## What is verified

- Single deterministic `classifyEnrollment(pr)` in `src/lib/contract-binding.js` using `APP_LOGIN` (`agent-sdlc-tools[bot]`) and `isAppAuthor` from `src/lib/pr-threads.js`.
- Non-enrolled human and Dependabot PRs pass `runContractGate` with `ok: true`, `exitCode: 0`, `enrolled: false`, `summary: "not enrolled"`, and `run-contract-gate.mjs.txt` writes `"not enrolled"` to `GITHUB_STEP_SUMMARY`.
- App-authored PRs on non-`sdlc/` branches are enrolled and fail closed.
- Human PRs on same-repo `sdlc/` branches without a contract fail closed.
- Fork PRs (`head.repo.full_name !== base.repo.full_name`) and deleted-fork PRs (`head.repo === null`) with `sdlc/` head branches are enrolled-and-failing (never a free pass).
- Title/body spoof attempts claiming `agent-sdlc-tools[bot]` and `User` accounts mimicking the login have no effect.
- Regenerated `patches/proofs-activation-v3/grant-page-contract-check.patch` has parity with `classifyEnrollment` across all 11 vectors, skips ticket check for non-enrolled PRs, shows visible `not enrolled` label, still requires the trusted `contract-gate` check run, refuses any explicit `output.summary` disagreement, and re-checks enrolment before signing.
- `bin/grant-valid.mjs` does not depend on `contract-gate` for non-enrolled PRs and stays strict for enrolled PRs.
- No locked paths in `.sdlc/protected-paths` were modified.
