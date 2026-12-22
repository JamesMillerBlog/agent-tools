# Trusted CI Proof Replay — Implemented Design (JAM-359)

This document describes the implemented proof replay design that pairs with the
Linear contract v3 gate (`PR 98`). **PR 108 depends on PR 98** (`JamesMillerBlog/linear-contract-proofs-v3`, head `b334d37`) and is rebased on top of it. PR 108 contains **no contract-binding logic of its own**: all ticket binding (via James's domain-separated `sdlc-grant-v3` merge grant; missing grant returns `TICKET_GRANT_WAITING`), trusted-base verification, Linear contract loading, and record-to-contract binding (including `command.argv === req.check` and strict `approvedAt`) come exclusively from PR 98's single shared module `src/lib/contract-binding.js` (`resolveTrustedTicket`, `verifyTrustedBase`, `loadApprovedContract`, `bindRecordsToContract`). **Merge order: PR 98 first, then rebase PR 108 onto `main`.**

## What runs where

| Component | Path | Runs in | Purpose |
| --- | --- | --- | --- |
| Replay runner | `src/lib/proof-replay-runner.js` | Trusted base-branch replay job / `sdlc proof replay` | Verifies signed record (signature, head SHA, optional contract hash), executes EVERY recorded command inside the pinned `sdlc` image via `docker run --rm --pull never` with exact-matched `--mount`/`--tmpfs`, allowlisted env (`SAFE_PATH` only), neutral trusted `cwd`, and awaits `docker rm -f <name>` on timeout/truncation/error. Runs optional main-comparison second pass (`EXCUSED` only on clean matching failure) and writes `<REQ-ID>.replay.json`. |
| Event & URL resolver | `src/lib/proof-replay-event.js` | Base-branch replay workflow | `workflow_run` ONLY (`workflow_dispatch` and `pull_request_target` disallowed). Resolves `{ prNumber, headSha, baseSha, baseRef }` strictly from `workflow_run.head_sha` and `workflow_run.pull_requests` (refuses forks, non-`pull_request` upstream events, wrong workflow path/name, !=1 PR, head SHA drift, CR/LF in `baseRef`; upstream conclusion may be non-success). `resolveReplayJobUrl()` paginates `/actions/runs/{run_id}/jobs` and validates the `#step:<n>:1` URL with `parseReplayUrl()`. |
| Input preparer | `src/lib/proof-replay-prepare.js` | Base-branch replay workflow | Thin wrapper that downloads proof records from immutable URLs and delegates ALL binding (1:1 mapping, ticket, hash, strict `approvedAt`, and `command.argv === req.check`) to PR 98's `bindRecordsToContract()` in `src/lib/contract-binding.js`. The workflow calls `resolveTrustedTicket()`, `verifyTrustedBase()`, and `loadApprovedContract()` with `trustedSha = github.sha` (`environment: proofs`, `LINEAR_READ_KEY`). |
| CLI subcommand | `src/commands/proof.js` (`sdlc proof replay`) | Trusted CI job or local test | CLI wrapper around `replayRecords`; never prints env vars or secret values. |
| Provenance & gate verifier | `src/lib/proof-replay-verify.js` | Base-branch gate (`gate-replay-verify.mjs.txt`) | Parses `SDLC_REPLAY_URL`, requires positive integer `prNumber` (`--pr` required), verifies via GitHub API that `run.event === "workflow_run"`, `run.head_branch` matches `trustedRef`, `run.path === workflowPath`, `job.name` matches `jobNamePrefix`, and `job.conclusion === "success"`. `fetchRunManifest()` paginates artifacts, enforces a 10 MiB pre-download size cap, and extracts `replay-manifest.json` with a 15 s `unzip` timeout. Rejects duplicate `requirementId`s and unknown verdicts; `evaluateReplayGate()` evaluates `runCheck.manifest.results` directly (fails on any local mismatch) and re-checks `exitCode`, `signal`, `stdoutDigest`, `truncated`, and `error` for `EXCUSED`. |
| Artifact renderer | `src/lib/proof-layout.js`, `bin/render-proof-artifacts.mjs` | PR Artifacts publisher | Shows replay verdict (`PASS`, `EXCUSED` with integer/escaped main exit, or `FAIL`) and the replay job-step link instead of `PENDING`. Never falls back to `replayResult?.runner?.replayUrl`. |
| Admin workflow & config bundle | `patches/proof-replay/` | Installed by admin onto `main` | Locked-path templates (`proof-replay.yml.txt`, `proof-replay.config.json.template`, runners, and README). |

## Exact docker isolation argv

`buildDockerReplayArgs()` builds and `validateDockerReplayArgs()` enforces this exact template via sequential parsing before `--entrypoint` (no duplicate flags or env keys, no `--flag=value` forms, no extra/privilege/namespace flags, non-root numeric `uid:gid`, exact pinned digest match):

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
  --env PATH=/opt/agent-tools/node_modules/.bin:/usr/local/bin:/usr/bin:/bin
  --entrypoint <argv[0]>
  ghcr.io/jamesmillerblog/agent-tools/sdlc@<sha256-digest>
  <argv[1..]>
```

- `--mount` must match `^type=bind,src=[^,:]+,dst=/work/repo,readonly$` exactly (blocks comma injection and extra options).
- `--tmpfs` must equal `/tmp:rw,nosuid,nodev,size=128m,mode=1777` exactly.
- `defaultDockerRunner()` uses neutral trusted `cwd` (`tmpdir()`) and awaits `docker rm -f <containerName>` on timeout, truncation/overflow, and thrown errors.

## End-to-end head SHA binding (`workflow_run` only)

1. `workflow_run.head_sha` supplies the candidate PR head SHA (no `workflow_dispatch`, no fallback to `main`).
2. `resolveReplayTarget()` asserts `workflow_run.event === "pull_request"`, `workflow_run.head_repository.full_name === repo`, matching workflow path/name, exactly one entry in `workflow_run.pull_requests`, and live `GET /repos/<repo>/pulls/<pr>` returning `pr.head.sha === workflow_run.head_sha` and `pr.head.repo.full_name === repo`.
3. `base-tools` is pinned to `ref: ${{ github.sha }}`; `pr-head` and `base-head` check out exact verified SHAs with `persist-credentials: false`.
4. `run-proof-replay.mjs.txt` writes `pr`, `head`, `base`, `ok`, `replayUrl`, and per-REQ `results` into `replay-manifest.json`, uploaded as the single-file Actions artifact `sdlc-proof-replay-manifest`.
5. `verifyReplayRun()` downloads `sdlc-proof-replay-manifest` from `ref.runId` via the GitHub API and asserts `manifest.head === headSha`, `manifest.pr === prNumber`, `manifest.ok === true`, `manifest.replayUrl === replayUrl`, and matching per-REQ `runner.head` and `runner.replayUrl` (no local fallback).

## Per-step token and permissions model

Workflow-level permissions: `contents: read`, `checks: read`, `pull-requests: read`, `issues: read`, and `actions: read` only (all read-only, no write permissions).

| Step | Token / Secrets | What it sees |
| --- | --- | --- |
| Check out trusted base (`github.sha`) | None (`persist-credentials: false`) | Immutable base workflow and tools |
| Resolve PR target (`resolveReplayTarget`) | `GH_TOKEN: ${{ github.token }}` (read-only) | Event payload and live PR API metadata |
| Prepare records & approved contract (`contract-binding.js` + `prepareReplayInputs`) | `GH_TOKEN` (read-only) + `LINEAR_READ_KEY` (`environment: proofs`, PR 98) | Linear ticket contract, ledger grant at `github.sha`, repo default branch, live PR body URLs |
| Check out PR head and base commit | None (`persist-credentials: false`) | Verified SHAs as data in `pr-head` / `base-head` |
| Pull pinned `sdlc` image by digest | None | Immutable image digest |
| Resolve `SDLC_REPLAY_URL` (paginated) | `GH_TOKEN: ${{ github.token }}` (read-only) | Run jobs/steps API |
| Replay recorded proofs (`run_replay`) | **NO token, NO secrets** | Host calls `docker run` with neutral `cwd`; container sees only read-only `/work/repo`, `/tmp` tmpfs, and the 6 allowlisted env vars |
| Upload `sdlc-proof-replay-manifest` artifact | Default Actions upload token | Single file `replay-manifest.json` |
| Verify replay provenance (`gate-replay-verify`) | `GH_TOKEN: ${{ github.token }}` (read-only) | Actions run/job/artifact API and live PR API |

## Config switch (`rules/proof-replay.json`)

The `ENOENT` fallback to `enabled: false` applies **only** before the first enablement on the trusted base (`requireConfig: false`). Once enabled anywhere (or when `--require-config` is passed), missing config fails closed. Any non-`ENOENT` read, parse, or validation error always fails closed.

## Rollout order and admin approvals

1. Merge PR 108 (unlocked code + `patches/proof-replay/` bundle + docs). Nothing is enforced yet.
2. Rebuild and pin the `sdlc` image once PR 98 and PR 108 are on `main`.
3. **Admin approval 1 — install workflow patch**: Copy `patches/proof-replay/proof-replay.yml.txt` to `.github/workflows/proof-replay.yml` and `patches/proof-replay/proof-replay.config.json.template` (`enabled: false`) to `rules/proof-replay.json` on `main`.
4. Run one live PR with `enabled: false` to verify `replay-manifest.json` artifact upload, `SDLC_REPLAY_URL` provenance, and artifact rendering.
5. **Admin approval 2 — enable switch**: Set `"enabled": true` in `rules/proof-replay.json` on `main` and pass `--require-config`.
