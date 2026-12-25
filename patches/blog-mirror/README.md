# JAM-423 Blog-Repo Mirror Admin Patch Bundle

Apply-only admin patch bundle mirroring the `JamesMillerBlog/agent-tools` exception-grant revert (`28f1091`) and rebuilt `sdlc` image into `JamesMillerBlog/blog` (Step 4 of `patches/revert-exception-grant/README.md`, following [JAM-391](https://linear.app/james-miller-home-lab/issue/JAM-391), [JAM-394](https://linear.app/james-miller-home-lab/issue/JAM-394), and [JAM-419](https://linear.app/james-miller-home-lab/issue/JAM-419)).

- Ticket: [JAM-423](https://linear.app/james-miller-home-lab/issue/JAM-423)
- Rebuilt `sdlc` image digest (pinned in `f537d45`): `sha256:c43cbf046afde0ead7f482abcf0177f057a71b4ad5d50edcb04563b7cecf5706`
- Target snapshot: `JamesMillerBlog/blog` `main` (`232faae`)
- This PR in `JamesMillerBlog/agent-tools` is a **review record**; Patricia applies `patches/blog-mirror/blog-mirror.patch` as an admin commit in `JamesMillerBlog/blog`.

## Files in this bundle

1. **`blog-mirror.patch`** — Applies cleanly to `JamesMillerBlog/blog` `main` (`232faae`) and updates three files:
   - `.github/workflows/sdlc.yml` (locked in `blog`): preserves the `sdlc` job `if:` condition, `gate.yml` reusable workflow pin (`24f942289500650b293efb6fafdbd8c5063836e6`), `with.test-command: 'pnpm install --frozen-lockfile && pnpm test'`, and `release-bypass` job; adds the native `sdlc / grant-valid` job pinned to `ghcr.io/jamesmillerblog/agent-tools/sdlc@sha256:c43cbf046afde0ead7f482abcf0177f057a71b4ad5d50edcb04563b7cecf5706` with read-only permissions (`contents: read`, `packages: read`, `pull-requests: read`), all fail-closed guards, and zero exception-grant references.
   - `.github/workflows/grant-valid.yml` (locked in `blog`): replaces the standalone `SDLC grant-valid` producer (`checks: write`, `checkPullRequest`, `sdlc-grant-exception-v1`, old digest `sha256:64060ded...`) with the rerun-only `SDLC grant job recheck` companion (`actions: write`, no `checks: write`, `workflows: ['sdlc', 'SDLC contract gate']`, `sdlc-grant-job-recheck-` concurrency matching `sdlc-grant-v2 ` only, `run_attempt == 1`, targeting `sdlc.yml` for `blog`) pinned to `sha256:c43cbf046afde0ead7f482abcf0177f057a71b4ad5d50edcb04563b7cecf5706`.
   - `scripts/release/sdlc-workflow.test.mjs`: keeps the `release-bypass` complement and `gate.yml` pin tests intact, updates `IMAGE_DIGEST` to `sha256:c43cbf046afde0ead7f482abcf0177f057a71b4ad5d50edcb04563b7cecf5706`, asserts the native `sdlc / grant-valid` job and rerun-only `SDLC grant job recheck` contract with zero exception triggers, and replaces the `checkPullRequest` harness with a synthetic rerun-only harness for `JamesMillerBlog/blog`.

## Files audited and intentionally not changed

- `rules/contract-grants.json` (`ledgerIssue: 150`) and `rules/grant-credential.json`: unchanged (`sdlc-grant-v2` wire format and passkey credential are identical).
- `orca.yaml`: unchanged (no image digest or exception-grant references).
- `.sdlc/protected-paths`: unchanged (optional follow-up: consider adding `rules/grant-credential.json` or `rules/**`).
- `bin/grant-valid.mjs` (in `blog`): legacy local copy not executed by `sdlc.yml` or `grant-valid.yml` and free of `sdlc-grant-exception-v1`; left untouched so existing `blog` release tests remain green.
- `.github/workflows/contract-gate.yml` (in `blog`): no exception-grant trigger or container image pin; left untouched here.

## Landing order (for Patricia in `JamesMillerBlog/blog`)

1. Confirm `JamesMillerBlog/blog` `main` is at `232faae` (or that `.github/workflows/sdlc.yml`, `.github/workflows/grant-valid.yml`, and `scripts/release/sdlc-workflow.test.mjs` have not diverged).
2. In **one admin commit** on `JamesMillerBlog/blog` `main`:
   ```sh
   git apply --check /path/to/agent-tools/patches/blog-mirror/blog-mirror.patch
   git apply /path/to/agent-tools/patches/blog-mirror/blog-mirror.patch
   node --test scripts/release/sdlc-workflow.test.mjs
   ```
3. Commit and push to `JamesMillerBlog/blog` `main`.
4. (Optional in the same or a follow-up admin commit) Bump `uses: JamesMillerBlog/agent-tools/.github/workflows/gate.yml@<40-hex>` in `blog/.github/workflows/sdlc.yml` to the full 40-hex SHA of `agent-tools` `f537d45` (and update the matching pin assertion in `scripts/release/sdlc-workflow.test.mjs`) so `sdlc / gate` also runs the rebuilt `sha256:c43cbf046afde0ead7f482abcf0177f057a71b4ad5d50edcb04563b7cecf5706` image.

## Rollback

Revert the single admin commit on `JamesMillerBlog/blog` `main`:

```sh
git revert <admin-commit-sha>
```

Existing `sdlc-grant-v2` passkey grants remain valid across both old and new workflows; no wire-format change is involved.

## Live post-landing verification checks (for Patricia)

1. **Branch protection / ruleset required checks**: confirm live in GitHub settings for `JamesMillerBlog/blog` that the required status check name is `sdlc / grant-valid` (from the GitHub Actions integration) and that no ruleset pins a workflow ID or app context incompatible with a native job inside `sdlc.yml`.
2. **`gate.yml` reusable workflow pin**: `blog/.github/workflows/sdlc.yml` currently stays pinned to `24f942289500650b293efb6fafdbd8c5063836e6`. Run `git rev-parse f537d45` in `agent-tools` and bump `gate.yml@<40-hex>` in `sdlc.yml` plus `scripts/release/sdlc-workflow.test.mjs` live if `sdlc / gate` should also use `sha256:c43cbf046afde0ead7f482abcf0177f057a71b4ad5d50edcb04563b7cecf5706`.
3. **`blog/.github/workflows/contract-gate.yml`**: currently pins `agent-tools` at `c23cbef` (predating JAM-414 and JAM-404); verify whether it needs a follow-up bump.
4. **Release PRs (`release-please--` / `release/`)**: confirm `release-bypass` continues bypassing `sdlc / gate` while `sdlc / grant-valid` runs on all `pull_request` events and release PRs merge cleanly.
5. **Open-PR smoke test in `JamesMillerBlog/blog`**:
   - Trigger `sdlc` on a PR head and confirm `sdlc / grant-valid` appears as a native job in the `sdlc` suite (failing when no valid grant comment exists).
   - Post an `sdlc-grant-v2` comment and confirm `SDLC grant job recheck` (`grant-valid.yml`) triggers with `actions: write` and reruns the failed `sdlc / grant-valid` job to green.
   - Confirm `sdlc-grant-exception-v1` comments no longer trigger `grant-valid.yml`.
