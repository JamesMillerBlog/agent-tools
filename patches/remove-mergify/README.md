# Remove Mergify (JAM-365) — admin patch

James decided: **no merge queue** (no Mergify, no GitHub merge queue). Normal merges only: Patricia merges granted PRs one at a time with `gh pr merge`, no bypass.

This repo (`agent-tools`) has **no** `sdlc / queue-bypass` job or `mergify[bot]` conditions in `.github/workflows/**`. All gate (`sdlc / gate`) and grant (`sdlc / grant-valid`) workflows remain untouched.

## Files in `patches/remove-mergify/agent-tools.patch`

1. `.mergify.yml` (deleted) — locked/protected.
2. `.sdlc/protected-paths` (modified) — locked/protected. Removes only the `.mergify.yml` entry; all other 14 entries stay intact.
3. `patches/ts-gate-s2/01-protected-paths.patch` (modified) — unprotected, bundled atomically so `test/ts-gate-s2.test.js` (`git apply --check`) stays green both **before** and **after** this patch lands on `main`. Updates the hunk context line from `.mergify.yml` to `rules/attest-ca.pub` and adjusts the hunk header from `@@ -13,3 +13,9 @@` to `@@ -12,3 +12,9 @@`.

## Apply order

Run on a clean admin checkout of `agent-tools` `main` (after this PR merges):

```sh
git apply --check patches/remove-mergify/agent-tools.patch
git apply patches/remove-mergify/agent-tools.patch
npx vitest run --maxWorkers=2
git status --short
```

Confirm:
- `.mergify.yml` is gone.
- `.sdlc/protected-paths` no longer lists `.mergify.yml` and still lists all other entries.
- `test/remove-mergify.test.js` and `test/ts-gate-s2.test.js` both pass (as does the full suite, exit 0).
- Commit and push via your authorized admin path (never bypass required checks).

## Rollback

Before committing:

```sh
git checkout -- .
git clean -fd
```

After committing on `main`:

```sh
git revert <commit-sha>
```

## Notes on archived / historical files

The following files retain historical references and were intentionally left unchanged:
- `patches/grant-job/**` — archived historical blog workflow patch bundle (captured blog's `sdlc.yml` before Mergify removal; changing it would break its diff against its frozen `base/` snapshot).
- `patches/recheck-concurrency/expected/blog/scripts/release/sdlc-workflow.test.mjs.txt` — archived historical blog test snapshot.
- `patches/retire-containment/README.md` — historical audit listing closed/open blog PRs at the time (`PR 144`).
- `docs/pr-blocked-investigation.md` — historical API investigation log listing GitHub App IDs.
- `docs/proofs/computer-bridge-supervisor.md` — historical proof note mentioning the former `merge-queue` test file.
