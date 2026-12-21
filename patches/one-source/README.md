# one-source-per-context admin patch (agent-tools + blog)

Admin-only: `.github/workflows/**` and `bin/grant-valid.mjs` are locked paths; these files are never edited in a PR.

## Why

- A rerun replays the ORIGINAL event payload, so the gate judged a stale PR body (PR 61: three failed reruns at 05:18, newest `sdlc / gate` = failure). The gate now reads body and head live from `GET /repos/{repo}/pulls/{n}`; a moved head fails the run as superseded.
- Superseded runs are cancelled by per-PR concurrency, but only when a NEW head arrives (`synchronize`, first attempt). `edited`, `reopened` and reruns never cancel a run on the same head, so a required name is never cancelled mid-flight (61's cancelled `publish` came from the old `cancel-in-progress: true`).
- Each required context has exactly one producer: `sdlc / gate` = the single pull_request caller of `gate.yml`; `test` = `test.yml`; `sdlc / grant-valid` = `grant-valid.yml` only (one serialised group, never cancels).
- `grant-valid` posts one completed check per head: a second valid grant comment (different summary) no longer adds another success run.
- Evidence (read-only, 2026-12-21): see the PR 59 / 61 findings in the task report. Open PRs 59 and 61 carry failed superseded `sdlc / gate` attempt-1 runs that `filter=all` shows and the rollup hides; merged PRs 57 and 58 had none.

## Apply

agent-tools (repo root, as an admin, on a branch from main):

    git apply patches/one-source/agent-tools.one-source-per-context.patch
    git commit -am 'ci: one source per required context; gate reads the live PR'

Land it, note the merge commit sha `<SHA>`, then blog:

    git apply patches/one-source/blog.one-source-per-context.patch
    sed -i "s#agent-tools/.github/workflows/gate.yml@[0-9a-f]\{40\}#agent-tools/.github/workflows/gate.yml@<SHA>#" .github/workflows/sdlc.yml
    git commit -am 'ci: one source per required context; pin the live-PR gate'

Order: agent-tools first (the blog caller must pin a gate.yml that has the live-PR step and `pull-requests: read`).
Independent of `patches/s3e` (it does not touch `grant-valid.yml`).

## After landing (existing PRs)

Superseded failed runs on existing heads stay on those heads. Push a fresh head (rebase onto main) for PRs that still show BLOCKED with all-green latest runs, then re-grant for the new head.

## Not covered

- The image-pinned `sdlc ci gate` still reads `GITHUB_EVENT_PATH`; the workflow step feeds it a live copy, so no image rebuild is needed.
- `requires-recheck.yml` reruns failed gates; with the live read those reruns now judge the current body.
- A transient failed `sdlc / grant-valid` still adds a failed run on a head (seen in merged 57/58 without blocking).
