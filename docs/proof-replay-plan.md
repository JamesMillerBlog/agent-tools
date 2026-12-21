# Trusted CI Proof Replay — Implemented Design (JAM-359)

This document describes the implemented proof replay design that pairs with the
Linear contract v3 gate (`PR 98`). It replaces the earlier proposal draft.

## What runs where

| Component | Path | Runs in | Purpose |
| --- | --- | --- | --- |
| Replay runner | `src/lib/proof-replay-runner.js` | Trusted base-branch replay job / `sdlc proof replay` | Verifies signed record (signature, head SHA, optional contract hash), re-executes recorded command in a clean env, runs optional main-comparison second pass, writes `<REQ-ID>.replay.json`. |
| CLI subcommand | `src/commands/proof.js` (`sdlc proof replay`) | Trusted CI job or local smoke test | CLI wrapper around `replayRecords`; never prints env vars or secret values. |
| Provenance & gate verifier | `src/lib/proof-replay-verify.js` | Base-branch gate (`gate-replay-verify.mjs.txt`) | Parses `SDLC_REPLAY_URL`, verifies via GitHub API that the run belongs to this repo, head SHA, trusted workflow file path, allowed event, and job conclusion `success`. Enforces default-off `rules/proof-replay.json`. |
| Artifact renderer | `src/lib/proof-layout.js`, `bin/render-proof-artifacts.mjs` | PR Artifacts publisher | Shows the replay verdict (`PASS`, `EXCUSED` with main-comparison exit, or `FAIL`) and the link to the replay job step instead of `PENDING`. |
| Admin workflow & config bundle | `patches/proof-replay/` | Installed by admin onto `main` | Locked-path templates (`proof-replay.yml.txt`, `proof-replay.config.json.template`, runners, and README). |

## Trust boundaries

1. **Workflow authority**: `.github/workflows/proof-replay.yml` executes from the trusted base branch via `workflow_run` / `workflow_dispatch` (avoiding `pull_request_target` per the existing `grant-job-workflow.test.js` contract). PR branches cannot edit the workflow or the verifier.
2. **Read-only PR head**: The PR head checkout is fetched with `persist-credentials: false` into a separate directory (`pr-head`). No PR workflow code runs on the host.
3. **Clean replay environment**: `buildCleanEnv()` drops all tokens, keys, and arbitrary host variables, passing only minimal safe vars (`HOME=/tmp`, `CI=1`, `NO_COLOR=1`, `npm_config_offline=true`, `npm_config_cache=/tmp/npm`, `PATH`).
4. **Container isolation**: The workflow template pins the `sdlc` image digest (`sha256:c803f1446fc1528ef53e6339f0fcb34f88af848bd2bf70fe4620167fcf99fe20`) and enforces `--network none`, `--read-only`, `--cap-drop ALL`, `--security-opt no-new-privileges`, and writable `--tmpfs /tmp`.
5. **Minimal token scope**: The replay job requests `contents: read`, `checks: read`, and `pull-requests: read` only. No write permissions or secrets are forwarded into replay execution.
6. **Main-comparison (item 81)**: A failing check is marked `EXCUSED` **only** after an explicit second pass runs the exact same command on the `base-head` checkout in the same job and observes a failure on main too. Both exit codes and `mainComparison` evidence are recorded in `replay.json` and surfaced in the artifact.

## Replay record (`replay.json`)

Each requirement produces `<REQ-ID>.replay.json`:
- `recordId`: SHA-256 content ID of the signed proof record
- `requirementId`: requirement identifier (e.g. `REQ-PROOF-4`)
- `expectedExit`, `observedExit`
- `expectedStdoutDigest`, `observedStdoutDigest` (CRLF-normalized SHA-256)
- `verdict`: `"PASS" | "FAIL" | "EXCUSED"`
- `reason`: human-readable explanation
- `durationMs`: elapsed execution time
- `contractHash`: included when provided
- `mainComparison`: included when the second pass ran on base
- `runner`: `{ node, platform, arch, image, head, base, workflowRunId, workflowJobId, replayUrl, timestamp }` (never env)

## Failure modes

| Condition | Behavior |
| --- | --- |
| Tampered record / invalid signature | Fails before executing any command (`FAIL`). |
| Head SHA mismatch | Fails before executing any command (`FAIL`). |
| Contract hash mismatch | Fails before executing any command (`FAIL`). |
| Exit code or normalized stdout digest differs (passes on main) | Fails (`FAIL`) with `mainComparison`. |
| Exit code or stdout differs AND fails on main too | Marked `EXCUSED` with explicit `mainComparison` evidence. |
| Timeout / spawn error / truncation | Fails cleanly (`FAIL`), no env leaked. |
| `SDLC_REPLAY_URL` wrong repo, run, head SHA, workflow path, event, or non-success job | Gate fails closed. |
| Record still shows `replay: "PENDING"` when enabled | Gate fails closed. |
| `rules/proof-replay.json` has `enabled: false` (default) | Gate skips cleanly so landing does not break open PRs. |

## Rollout order and admin approvals

1. Merge this PR (unlocked code + `patches/proof-replay/` bundle + docs). Nothing is enforced yet.
2. Rebuild and pin the `sdlc` image once PR 98 (Linear contract v3) and this PR are both on `main`.
3. **Admin approval 1 — install workflow patch**: Copy `patches/proof-replay/proof-replay.yml.txt` to `.github/workflows/proof-replay.yml` and `patches/proof-replay/proof-replay.config.json.template` (`enabled: false`) to `rules/proof-replay.json` on `main`.
4. Run one live PR with `enabled: false` to verify `replay.json` generation, `SDLC_REPLAY_URL` provenance, and artifact rendering.
5. **Admin approval 2 — enable switch**: Set `"enabled": true` in `rules/proof-replay.json` on `main`. Roll back immediately by flipping it back to `false`.
