# Proof: privacy install-hook flake fix (JAM-358)

Target: `test/privacy.test.js:237` — `installs executable pre-commit and commit-msg hooks that block and allow`
(flaky timeout at the vitest 5000 ms default; gate run 50771292806, PR 59 and elsewhere).

Command used throughout: `npx vitest run test/privacy.test.js -t 'installs executable pre-commit and commit-msg hooks that block and allow'`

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

| run | exit | wall elapsed | vitest Duration (tests share) |
|-----|------|--------------|-------------------------------|
| 1 | 0 | 4015ms | 3.08s (tests 86% ≈ 2.65s) |
| 2 | 0 | 2949ms | — |
| 3 | 0 | 2854ms | — |
| 4 | 0 | 2868ms | — |
| 5 | 0 | 2895ms | — |
| 6 | 0 | 2990ms | — |
| 7 | 0 | 2857ms | — |
| 8 | 0 | 2907ms | — |
| 9 | 0 | 2904ms | — |
| 10 | 0 | 2870ms | — |

Under induced parallel load (5 concurrent vitest processes): Duration 3.63s (tests 80% ≈ 2.9s), exit 0.
Cold first run: 4015ms wall. The 5000 ms default is within reach of these numbers; CI gate run
50771292806 recorded the actual timeout.

## Fix

`test/privacy.test.js` only: explicit `{ timeout: 30000 }` on this one test, with a comment recording
the measured durations and the gate run. No assertions changed; no production code changed.

## After fix (commit 8a748fe)

20 consecutive runs, **all `exit=0`**, max wall elapsed 2959ms, max vitest Duration 2.39s:

| run | exit | wall elapsed | vitest Duration |
|-----|------|--------------|-----------------|
| 1 | 0 | 2959ms | 2.37s |
| 2 | 0 | 2857ms | 2.32s |
| 3 | 0 | 2930ms | 2.39s |
| 4 | 0 | 2872ms | 2.33s |
| 5 | 0 | 2881ms | 2.33s |
| 6 | 0 | 2919ms | 2.37s |
| 7 | 0 | 2859ms | 2.30s |
| 8 | 0 | 2883ms | 2.33s |
| 9 | 0 | 2879ms | 2.32s |
| 10 | 0 | 2935ms | 2.36s |
| 11 | 0 | 2860ms | 2.32s |
| 12 | 0 | 2859ms | 2.32s |
| 13 | 0 | 2890ms | 2.33s |
| 14 | 0 | 2875ms | 2.31s |
| 15 | 0 | 2871ms | 2.33s |
| 16 | 0 | 2889ms | 2.34s |
| 17 | 0 | 2854ms | 2.31s |
| 18 | 0 | 2858ms | 2.32s |
| 19 | 0 | 2862ms | 2.31s |
| 20 | 0 | 2869ms | 2.32s |

Exit codes: `0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0` (20/20 exit 0). Max wall duration 2959ms.

Full file `npx vitest run test/privacy.test.js`: exit 1 with 4 failures, but those are pre-existing and
environmental — they fail identically on the unmodified tree (verified via `git stash`: pristine run
also `exit=1, 4 failed | 35 passed`). This worker container holds real attestation material
(`/run/sdlc/attest.key`) for `JamesMillerBlog/agent-tools`, while the `sdlc pr refuses...` tests stub
a repo `owner/repo`, so `attestationBlock` throws "Container attestation key or certificate is
invalid". Unrelated to this change; they pass in CI/host where no such material exists.

## Scope

- Only `test/privacy.test.js` modified (5 insertions, 1 deletion). No protected paths touched.
- No assertions weakened; no production code changed.
