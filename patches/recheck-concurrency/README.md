# JAM-358: grant recheck loses batched comments and skips PRs (admin-only landing)

Admin patches for the locked `.github/workflows/grant-valid.yml` in agent-tools and blog, plus the test delivered with them. Workers never edit workflows; never merge this PR with an admin bypass.

## Evidence (read-only, 2026-12-21)

1. **Lost comments.** The recheck used one concurrency group, `sdlc-grant-job-recheck`, with `cancel-in-progress: false`. GitHub keeps one running and ONE pending run per group and cancels every other pending run. The relay posted 8 grant comments at about 11:09Z; 6 recheck runs were cancelled as superseded.
2. **Skipped PRs.** The `workflow_dispatch` run reran only PRs 75 and 66 and skipped 61-70. The run lookup was already by head SHA, but it then required `run.pull_requests` to list the PR. Read-only check: for PR heads 61, 63 and 64 every `self-gate.yml` pull_request run has `pull_requests: []`, while PRs 66 and 75 (the only two the dispatch reran) show `[66]` and `[75]`; the latest runs of 63 and 64 have a `failure` native grant job, so they were eligible. With the array empty, so no run was selected and the loop moved on silently. A throw for one PR (duplicate native jobs) would also have ended the whole loop and hidden every later PR.

## Change (agent-tools.patch, blog.patch; identical workflow text)

- `concurrency.group`: grant comment on a PR gets `sdlc-grant-job-recheck-pr-<issue number>`, so 8 PRs get 8 independent slots and comments for different PRs never cancel each other. Several comments for one PR share a slot; the last one runs and rereads live state, so nothing is lost. A comment that is not a grant line gets a private `skip-<run id>` group (its skipped run cannot supersede a pending grant run). `schedule`, `workflow_dispatch` and `workflow_run` share the `sweep` slot: every sweep re-reads all open PRs, so a superseded pending sweep loses nothing, and comment runs can never occupy it. The comment body is only compared by `contains(...)`, never interpolated into a script. `cancel-in-progress` stays `false`.
- Selector: (the workflow-scoped `/actions/workflows/<file>/runs?event=pull_request&head_sha=<sha>` endpoint is kept; it is the same head-SHA query as `/actions/runs?head_sha=` but narrowed to the one workflow.) The latest completed run is chosen by PR head SHA, `event=pull_request`, workflow path and highest run id. `run.pull_requests` is not consulted. The same job is never rerun twice in one sweep (two PRs on one head).
- Per-PR error isolation: one PR that throws is logged, the sweep continues, and the run fails at the end with the first error.
- Unchanged: never rerun a success, a running job or a running run; rerun only a `failure`/`cancelled` latest native grant job; head recheck before the POST; `actions: write` only.
- `blog.patch` also updates `scripts/release/sdlc-workflow.test.mjs` (per-PR group; empty `pull_requests`). It applies to real blog main (checked: `git apply --check` exit 0 on a public clone at 4f836e3, where the `patches/grant-job` blog state is already landed).

## Apply order (admin only): agent-tools, then blog

1. Land this PR through normal review (tests, fixtures, patches).
2. agent-tools: `git apply --check patches/recheck-concurrency/agent-tools.patch && git apply patches/recheck-concurrency/agent-tools.patch`, then commit. Same push: keep `test/recheck-concurrency.test.js` and `patches/recheck-concurrency/expected/**` (the test already auto-asserts the live workflow once the group contains `issue.number`). Force during verification: `SDLC_ASSERT_LANDED_RECHECK=1 npx vitest run test/recheck-concurrency.test.js`. Nothing git-applies this patch in tests, so landing needs no test deletion; the existing `patches/grant-job` tests read frozen/overlaid fixtures and stay green (checked on a landed copy).
3. blog: `git apply --check /path/to/agent-tools/patches/recheck-concurrency/blog.patch && git apply ...`; commit workflow and `scripts/release/sdlc-workflow.test.mjs` atomically, then `node --test scripts/release/sdlc-workflow.test.mjs`. Blog fixtures are asserted from agent-tools via `SDLC_BLOG_ROOT=/path/to/blog`.
4. Lint with actionlint (not available on the worker host).

`expected/<repo>/...txt` are desired files (`.txt` so autoformat cannot break patch context). `expected/blog/...txt` for the blog test is the post-patch file.

## Acceptance after landing (not proven by local tests)

Post grant comments on 8 open PRs with a failed grant job in quick succession: expect 8 recheck runs, none cancelled, 8 reruns. Dispatch the workflow after a cancelled batch: expect a rerun for every failed/cancelled grant job and none for successes.

## Residual risks

Concurrency semantics are GitHub's and are simulated here by evaluating the group expression, not by real GitHub. Two grant comments on one PR may still collapse into one run (safe, state is re-read). A comment run and a sweep may race on the same job; the status check before the POST narrows but does not remove it. Real GitHub behaviour of the per-PR slot is unverified until acceptance above. Unrelated: `test/s3-grant-valid.test.js` "main refresh loop" already fails on main.
