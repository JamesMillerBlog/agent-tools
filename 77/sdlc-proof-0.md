# Proof: JAM-358 recheck concurrency and run selection

Commands run in the agent-tools worktree on 2026-12-21T11:28:20Z. Exit codes are real.

| Step | Command | Exit | Result |
|---|---|---|---|
| Red: new tests vs CURRENT live workflow (fixtures = old file) | `npx vitest run test/recheck-concurrency.test.js` | 1 | Tests  24 failed, 9 passed (33) |
| Green: new tests vs desired fixtures (agent-tools + blog) | same | 0 |       Tests  33 passed (33) |
| agent-tools.patch applies to live main | `git apply --check patches/recheck-concurrency/agent-tools.patch` | 0 | |
| Landed simulation (patch applied in a copy) + grant-job tests | `SDLC_ASSERT_LANDED_RECHECK=1 npx vitest run test/recheck-concurrency.test.js test/grant-job-workflow.test.js` | 0 |       Tests  76 passed, 1 skipped (77) |
| Blog landed state (grant-job expected + blog.patch) | `node --test scripts/release/sdlc-workflow.test.mjs` | 0 | 19 pass |
| Blog red: new blog tests vs old workflow | same | 1 | 17 pass, 2 fail |
| Full agent-tools suite with this PR | `npx vitest run` | 1 | 1 failed (test/s3-grant-valid.test.js main refresh loop), 1186 passed. SAME failure with no changes (exit 1 on clean main). |

Not proven: real GitHub concurrency behaviour (group expressions are evaluated locally); actionlint not available on this host.

## Real blog main (public clone at 4f836e3, no credentials)

Re-run with captured exits. blog.patch applies to real blog main.

| Step | Exit | Result |
|---|---|---|
| `git apply --check blog.patch` on blog main | 0 | applies |
| `node --test scripts/release/sdlc-workflow.test.mjs` before patch | 0 | pre-existing tests pass |
| same after `git apply blog.patch` (apply exit 0) | 0 | pass 19, fail 0 |
| same: new tests with OLD grant-valid.yml (red) | 1 | pass 17, fail 2 |

## Root-cause evidence (read-only `gh api`, 2026-12-21)

`self-gate.yml` pull_request runs by PR head SHA: PR 61 runs 50776422143 and 50776405483 have `pull_requests: []`; PR 63 runs 50776355392, 50776339190 `[]`; PR 64 runs 50776302668, 50776287315 `[]`. PR 66 (50776380877) shows `[66]` and PR 75 (50778639806) shows `[75]`. The latest native grant job of 63 and 64 is `failure`, so they were rerun-eligible but the old `run.pull_requests?.some(...)` filter dropped them. 66 and 75 were the only two reran. Confirms the diagnosis.
