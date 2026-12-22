# Trusted CI Proof Replay (JAM-359)

This admin patch bundle adds the **trusted base-branch proof replay job** and the
base-side verification helper with a **default-off** config switch (`rules/proof-replay.json`).
It is **inert** until a separately authorized admin installs the files on `main` and flips
`enabled: true`.

## Files in this bundle

- `proof-replay.yml.txt` — base-branch workflow to install at `.github/workflows/proof-replay.yml`
- `proof-replay.config.json.template` — non-secret config switch to install at `rules/proof-replay.json` (`enabled: false` by default)
- `run-proof-replay.mjs.txt` — runner script invoked by the base-branch replay job (re-executes recorded commands inside the pinned image with no network, no secrets, read-only head mount, and tmpfs scratch)
- `gate-replay-verify.mjs.txt` — base-side gate verification script (verifies `SDLC_REPLAY_URL` belongs to this repo, head SHA, trusted workflow file path, allowed event, and job conclusion `success`, and checks per-requirement `PASS` or `EXCUSED` with main-comparison evidence)

## Exact apply steps (admin only)

1. **Confirm prerequisites**:
   - `patches/image-bump-7e17860` (PR 102) is landed (`image.lock` pinned to `sha256:c803f1446fc1528ef53e6339f0fcb34f88af848bd2bf70fe4620167fcf99fe20`).
   - Rebuild and pin the `sdlc` image once this PR and PR 98 (Linear contract v3) merge so the image contains `sdlc proof replay`.

2. **Install the default-off config switch on `main`**:
   ```sh
   cp patches/proof-replay/proof-replay.config.json.template rules/proof-replay.json
   git add rules/proof-replay.json
   git commit -m "chore(rules): add default-off proof replay config (JAM-359)"
   ```
   Keep `"enabled": false` on initial landing so open PRs do not break.

3. **Install the base-branch replay workflow on `main`**:
   ```sh
   cp patches/proof-replay/proof-replay.yml.txt .github/workflows/proof-replay.yml
   git add .github/workflows/proof-replay.yml
   git commit -m "ci(proofs): add trusted base-branch proof replay workflow (JAM-359)"
   ```
   The workflow runs via `workflow_run` ONLY on the default branch (`workflow_dispatch` and `pull_request_target` are disallowed):
   - Workflow code and tools are pinned to `github.sha` (immutable commit of the trusted workflow run).
   - `concurrency:` limits execution to one replay per PR at a time.
   - `resolveReplayTarget()` resolves `{ prNumber, headSha, baseSha, baseRef }` strictly from `workflow_run.head_sha` and `workflow_run.pull_requests` (refuses forks, non-`pull_request` upstream events, wrong workflow path/name, !=1 PR, and head SHA drift).
   - The PR head and base commits are checked out at their exact verified SHAs with `persist-credentials: false`.
   - `--records-dir` and `--reqs` are mandatory; zero records or zero requirements fail closed (exit 1).
   - Every recorded proof command executes inside the pinned `sdlc` container image via `docker run --rm --pull never` with validated isolation flags (`--network none`, `--read-only`, `--cap-drop ALL`, `--security-opt no-new-privileges`, `--pids-limit 128`, `--memory 1g`, `--user 1000:1000`, single read-only bind mount `--mount type=bind,src=<dir>,dst=/work/repo,readonly`, `--tmpfs /tmp:...`, allowlisted env with `SAFE_PATH` only), and awaits `docker rm -f` on timeout, overflow, or error.
   - `resolveReplayJobUrl()` paginates `/actions/runs/{run_id}/jobs` and computes `#step:<n>:1` dynamically by step name (never hardcoded).
   - Job token permissions are `contents: read` and `checks: read` only; the replay step receives NO token and NO secrets.

4. **Verify in one live test PR** (with `enabled: false`):
   Confirm the replay job runs, writes `<REQ-ID>.replay.json` + `replay-manifest.json`, and exports `SDLC_REPLAY_URL` pointing to the replay job step.

5. **Enable enforcement** (admin approval required):
   Set `"enabled": true` in `rules/proof-replay.json` on `main`.
   Once enabled, `proofs-required` fails closed on:
   - any record still showing `replay: "PENDING"`,
   - missing/invalid/foreign `SDLC_REPLAY_URL`,
   - job conclusion other than `success`,
   - any requirement lacking `PASS` or `EXCUSED` with explicit `mainComparison` failure evidence.

## Rollback

Set `"enabled": false` in `rules/proof-replay.json` on `main` to disable enforcement immediately without losing workflow definitions or proof records.
