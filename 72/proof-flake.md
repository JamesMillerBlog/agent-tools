# Proof: privacy install-hook flake fix (JAM-358)

Target: `test/privacy.test.js:237` — `installs executable pre-commit and commit-msg hooks that block and allow`
(flaky timeout at the vitest 5000 ms default; gate run 50771292806, also earlier on PR 59 and elsewhere).

Command used throughout: `npx vitest run test/privacy.test.js -t 'installs executable pre-commit and commit-msg hooks that block and allow'`

PR: https://github.com/JamesMillerBlog/agent-tools/pull/72
Branch `privacy-flake`, head `cfb63b0` (rebased on origin/main `34b9e13` as directed; second commit
adds the docs-only landing-rule section from closed PR 69 to docs/merge-grant.md).

## Root cause

The test is inherently process-spawning: it makes 3 real `git commit`s, and each runs the two
installed hooks (pre-commit and commit-msg), which `exec bin/sdlc` (a node process) and then spawn
gitleaks. Measured in this container:

- `bin/sdlc privacy scan-staged` alone: 0.289s exit 0 (of which `gitleaks protect --staged` alone: 0.282s)
- 6 hook spawns per test → ~2.0-2.9s per test
- The vitest default per-test timeout is 5000 ms; under CI container load the test exceeded it
  (gate run 50771292806 timed out at 5000 ms).

## Before fix (unmodified tree, commit 24f9422)

10 consecutive runs, all `exit=0` but slow (per-test durations brush the 5000 ms default):

| run | exit | wall elapsed |
|-----|------|--------------|
| 1 | 0 | 4015ms (cold; vitest Duration 3.08s, tests 86% ≈ 2.65s) |
| 2 | 0 | 2949ms |
| 3 | 0 | 2854ms |
| 4 | 0 | 2868ms |
| 5 | 0 | 2895ms |
| 6 | 0 | 2990ms |
| 7 | 0 | 2857ms |
| 8 | 0 | 2907ms |
| 9 | 0 | 2904ms |
| 10 | 0 | 2870ms |

Under induced parallel load (5 concurrent vitest processes): vitest Duration 3.63s (tests 80% ≈ 2.9s), exit 0.
The 5000 ms default is within reach of these numbers; CI gate run 50771292806 recorded the actual timeout.

## Fix

1. `test/privacy.test.js` only: explicit `{ timeout: 30000 }` on this one test, with a comment recording
   the measured durations and the gate run. No assertions changed; no production code changed.
2. `docs/merge-grant.md`: appended the docs-only section `## Landing rule: tests follow the patch`
   verbatim from closed PR 69, as directed by the coordinator. No other content from PR 69.

## After fix — first head (8a748fe, before the requested rebase)

20 consecutive runs, **all `exit=0`**, max wall elapsed 2959ms, max vitest Duration 2.39s.

Exit codes: `0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0` (20/20 exit 0).
Wall elapsed per run (ms): 2959 2857 2930 2872 2881 2919 2859 2883 2879 2935 2860 2859 2890 2875 2871 2889 2854 2858 2862 2869.

## After fix — final head (cfb63b0, after rebase on origin/main 34b9e13 + docs commit)

20 consecutive runs, **all `exit=0`**, max wall elapsed 2960ms:

| run | exit | wall elapsed (ms) |
|-----|------|-------------------|
| 1 | 0 | 2960 |
| 2 | 0 | 2867 |
| 3 | 0 | 2852 |
| 4 | 0 | 2895 |
| 5 | 0 | 2831 |
| 6 | 0 | 2851 |
| 7 | 0 | 2819 |
| 8 | 0 | 2836 |
| 9 | 0 | 2841 |
| 10 | 0 | 2819 |
| 11 | 0 | 2847 |
| 12 | 0 | 2846 |
| 13 | 0 | 2838 |
| 14 | 0 | 2810 |
| 15 | 0 | 2859 |
| 16 | 0 | 2867 |
| 17 | 0 | 2833 |
| 18 | 0 | 2877 |
| 19 | 0 | 2896 |
| 20 | 0 | 2810 |

Exit codes: `0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0` (20/20 exit 0). Max wall duration 2960ms.

Full file `npx vitest run test/privacy.test.js`: exit 1 with 4 failures, but those are pre-existing and
environmental — they fail identically on the unmodified tree (verified via `git stash`: pristine run
also `exit=1, 4 failed | 35 passed`). This worker container holds real attestation material
(`/run/sdlc/attest.key`) for `JamesMillerBlog/agent-tools`, while the `sdlc pr refuses...` tests stub
a repo `owner/repo`, so `attestationBlock` throws "Container attestation key or certificate is
invalid". Unrelated to this change; they pass in CI/host where no such material exists.

## Scope

- Files changed: `test/privacy.test.js` (5 insertions, 1 deletion), `docs/merge-grant.md` (9 insertions).
  No protected paths touched; no `.github/workflows/**`, `.sdlc/**`, `rules/**` or grant paths.
- No assertions weakened; no production code changed.
