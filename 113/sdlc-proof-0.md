# JAM-359 Verification Proof (Round 2: PR #113 Security Review Fixes)

- Branch: `sdlc/JAM-359/contract-gate-enrolment`
- Previous head: `b0781dcbe15e81d9e4de8909c229c8c50add8f39`
- New head: `3a927f4`
- Base: `8424479` (`origin/main`)

## Review items addressed (`/tmp/review-pr113.md`)

- **MUST-1**: Removed all `check_run.output.summary` parsing. Split `patches/proofs-activation-v3/contract-gate.yml.txt` into read-only `classify` + `contract-gate-enrolled` (`environment: proofs`) + `contract-gate-not-enrolled` jobs using `classifyEnrollment(live)` from `src/lib/contract-binding.js`. The grant page recomputes enrolment from live PR API data and requires a trusted passing check run of the exact matching name (`contract-gate-enrolled` or `contract-gate-not-enrolled`; the other name never counts). Permissions remain strictly read-only.
- **MUST-2**: `isFork` now fails closed unless both `head.repo.full_name` and `base.repo.full_name` are non-empty strings matching case-insensitively (`undefined`, `{}`, `null`, missing `base.repo.full_name`, or mismatch => fork/refused) in both `src/lib/contract-binding.js` and `grant-page-contract-check.patch`.
- **Freshness**: `contract-gate.yml.txt` triggers on `pull_request_target` types `[opened, synchronize, reopened, edited]`. The grant page refuses any trusted run predating `commit.commit.committer.date` or any PR timeline branch/head event (`head_ref_force_pushed`, `base_ref_changed`, `renamed`, `head_ref_deleted`, `head_ref_restored`).
- **NICE-1**: Case-insensitive `normalizeBotLogin` and `isAppAuthor` in `src/lib/pr-threads.js` and the inlined grant page copy.
- **NICE-2**: Parity test asserts `SDLC_APP_LOGIN === APP_LOGIN`, `CONTRACT_GATE_ENROLLED_CHECK`, `CONTRACT_GATE_NOT_ENROLLED_CHECK`, and adds mixed-case, fork/missing-repo, branch lookalike, `dependabot[bot]` on `sdlc/`, GraphQL `__typename: 'User'`, and app-authored fork PR vectors.
- **NICE-3**: Documented the human-token / alternate-app boundary in `patches/proofs-activation-v3/README.md`.
- **NICE-4**: Left as instructed.
- **NICE-5**: Replaced raw `head.ref` interpolation in the fork error message with a constant message.

## Commands run

- Targeted suite (8 files): `npx vitest run test/contract-gate-enrolment.test.js test/round3-review-fixes.test.js test/round4-review-fixes.test.js test/simplified-contract-binding.test.js test/pr98-security-review.test.js test/contract-gate.test.js test/contract-binding.test.js test/pr-threads.test.js` -> exit 0 after updating `head.repo` mock in `simplified-contract-binding.test.js`.
- Detached-HEAD clone check on `3a927f4`:
  - `git apply --check patches/proofs-activation-v3/grant-page-contract-check.patch` -> exit 0 (`DETACHED_HEAD_PATCH_APPLY_OK`)
  - `node --test relay/private-page.acceptance.mjs` -> exit 0 (7/7 passed)
  - `npx vitest run --maxWorkers=2` -> exit 0 (96/96 files; 2046 passed | 73 expected fail | 6 skipped)
