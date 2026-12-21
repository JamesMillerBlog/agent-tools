# Proof: keith-computer spec (JAM-358, Keith item 90)
Head: b1cd2fed8ff39908ea8dd24265cec79cf78ead93

| command | exit code |
|---|---|
| `npx vitest run test/keith-computer-spec.test.js` (expected-red via it.fails; 64 passed) |  |
| `SDLC_SPEC_RED=1 npx vitest run test/keith-computer-spec.test.js` (real failures exposed: 58 failed, 6 passed) | 1 |
| `npx vitest run` (full suite: 1148 passed; 1 file fails to load: pre-existing missing `yaml` package in this worktree, test/grant-job-workflow.test.js, unrelated) | 1 |

Not proven: any implementation; no Docker/network/credential used. Claude credential seam is design-only.
