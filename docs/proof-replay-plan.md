# Trusted CI Proof Replay — Implemented Design (JAM-359)

This document describes the implemented proof replay design that pairs with the
Linear contract v3 gate (`PR 98`). It replaces the earlier proposal draft.

## What runs where

| Component | Path | Runs in | Purpose |
| --- | --- | --- | --- |
| Replay runner | `src/lib/proof-replay-runner.js` | Trusted base-branch replay job / `sdlc proof replay` | Verifies signed record (signature, head SHA, optional contract hash), executes EVERY recorded command inside the pinned `sdlc` image via `docker run --rm --pull never` (validated isolation flags, allowlisted env only, timeout via `docker kill`), runs optional main-comparison second pass, writes `<REQ-ID>.replay.json`. |
| Event & URL resolver | `src/lib/proof-replay-event.js` | Base-branch replay workflow | Resolves `{ prNumber, headSha, baseSha, baseRef }` strictly from `workflow_run.head_sha` and `workflow_run.pull_requests` (refuses forks, non-`pull_request` upstream events, wrong workflow path/name, !=1 PR, head SHA drift; upstream failure allowed). Computes the replay step URL dynamically from the job steps API by step name (no hardcoded `#step:N:1`). |
| CLI subcommand | `src/commands/proof.js` (`sdlc proof replay`) | Trusted CI job or local test | CLI wrapper around `replayRecords`; never prints env vars or secret values. |
| Provenance & gate verifier | `src/lib/proof-replay-verify.js` | Base-branch gate (`gate-replay-verify.mjs.txt`) | Parses `SDLC_REPLAY_URL`, verifies via GitHub API that the run belongs to this repo, head SHA, trusted workflow file path, allowed event, and job conclusion `success`. Enforces default-off `rules/proof-replay.json`. |
| Artifact renderer | `src/lib/proof-layout.js`, `bin/render-proof-artifacts.mjs` | PR Artifacts publisher | Shows the replay verdict (`PASS`, `EXCUSED` with main-comparison exit, or `FAIL`) and the link to the replay job step instead of `PENDING`. |
| Admin workflow & config bundle | `patches/proof-replay/` | Installed by admin onto `main` | Locked-path templates (`proof-replay.yml.txt`, `proof-replay.config.json.template`, runners, and README). |

## Docker isolation argv

`buildDockerReplayArgs()` builds and `validateDockerReplayArgs()` enforces this exact template before every container invocation (failing closed if any flag is missing, if any extra/writable/docker-socket mount exists, or if any env var outside the allowlist is present):

```text
docker run --rm --pull never
  --network none
  --read-only
  --cap-drop ALL
  --security-opt no-new-privileges
  --pids-limit 128
  --memory 1g
  --user 1000:1000
  --mount type=bind,src=<sourceDir>,dst=/work/repo,readonly
  --tmpfs /tmp:rw,nosuid,nodev,size=128m,mode=1777
  --workdir /work/repo
  --name sdlc-replay-<uuid>
  --env HOME=/tmp
  --env CI=1
  --env NO_COLOR=1
  --env npm_config_offline=true
  --env npm_config_cache=/tmp/npm
  --env PATH=<safe-path>
  --entrypoint <argv[0]>
  ghcr.io/jamesmillerblog/agent-tools/sdlc@<sha256-digest>
  <argv[1..]>
```

Host-side timeout triggers `docker kill <containerName>`.

## End-to-end head SHA binding

1. `workflow_run.head_sha` provides the upstream PR head SHA (never falls back to `main`).
2. `resolveReplayTarget()` asserts: `workflow_run.event === "pull_request"`, `workflow_run.head_repository.full_name === repo`, matching workflow path/name, exactly one entry in `workflow_run.pull_requests`, and live `GET /repos/<repo>/pulls/<pr>` returns `pr.head.sha === workflow_run.head_sha` and `pr.head.repo.full_name === repo`.
3. `actions/checkout` checks out the verified `steps.target.outputs.head_sha` into `pr-head` and `steps.target.outputs.base_sha` into `base-head`, both with `persist-credentials: false`.
4. `run-proof-replay.mjs.txt` passes `--head "$PR_HEAD_SHA"` and `--base "$PR_BASE_SHA"`; `verifyRecord()` rejects any record whose `head` differs, and `replay.json` records `runner.head` and `runner.base`.
5. `gate-replay-verify.mjs.txt` calls `verifyReplayRun()` via the GitHub API to confirm `SDLC_REPLAY_URL` belongs to this repo, head SHA, workflow path, allowed event, and job conclusion `success`.

## Per-step token and permissions model

Workflow permissions: `contents: read` and `checks: read` only (no write permissions, no secrets).

| Step | Token / Secrets | What it sees |
| --- | --- | --- |
| Check out trusted base (`main`) | none (`persist-credentials: false`) | Base-branch workflow and tools only |
| Resolve PR target (`resolveReplayTarget`) | `GH_TOKEN: ${{ github.token }}` (read-only) | Event JSON and live PR API metadata |
| Check out PR head & base commit | none (`persist-credentials: false`) | Exact verified SHAs as data in `pr-head` / `base-head` |
| Pull pinned `sdlc` image by digest | none | Pinned immutable image digest |
| Resolve `SDLC_REPLAY_URL` (`resolveReplayJobUrl`) | `GH_TOKEN: ${{ github.token }}` (read-only) | Run jobs/steps API |
| Replay recorded proofs (`run_replay`) | **NO token, NO secrets** | Host invokes `docker run`; container sees only read-only `/work/repo`, `/tmp` tmpfs, and the 6 allowlisted env vars |
| Verify replay provenance (`gate-replay-verify`) | `GH_TOKEN: ${{ github.token }}` (read-only) | `replay-results/` and Actions API |

## Failure modes

| Condition | Behavior |
| --- | --- |
| Missing isolation flag / extra or writable mount / `docker.sock` / non-allowlisted env | `validateDockerReplayArgs` throws before `docker run`. |
| Fork head / non-`pull_request` event / wrong workflow path or name / !=1 PR / head drift | `resolveReplayTarget` fails closed before checkout. |
| Tampered record / invalid signature / head SHA mismatch / contract hash mismatch | Fails before executing any command (`FAIL`). |
| Exit code or normalized stdout digest differs (passes on main) | Fails (`FAIL`) with `mainComparison`. |
| Exit code or stdout differs AND fails on main too | Marked `EXCUSED` with explicit `mainComparison` evidence. |
| Timeout / spawn error / truncation | Host sends `docker kill`, fails cleanly (`FAIL`), no env leaked. |
| `SDLC_REPLAY_URL` wrong repo, run, head SHA, workflow path, event, or non-success job | Gate fails closed. |
| Record still shows `replay: "PENDING"` when enabled | Gate fails closed. |
| `rules/proof-replay.json` has `enabled: false` (default) | Gate skips cleanly so landing does not break open PRs. |

## Rollout order and admin approvals

1. Merge this PR (unlocked code + `patches/proof-replay/` bundle + docs). Nothing is enforced yet.
2. Rebuild and pin the `sdlc` image once PR 98 (Linear contract v3) and this PR are both on `main`.
3. **Admin approval 1 — install workflow patch**: Copy `patches/proof-replay/proof-replay.yml.txt` to `.github/workflows/proof-replay.yml` and `patches/proof-replay/proof-replay.config.json.template` (`enabled: false`) to `rules/proof-replay.json` on `main`.
4. Run one live PR with `enabled: false` to verify `replay.json` generation, `SDLC_REPLAY_URL` provenance, and artifact rendering.
5. **Admin approval 2 — enable switch**: Set `"enabled": true` in `rules/proof-replay.json` on `main`. Roll back immediately by flipping it back to `false`.
