# Code Standards Gate Stage 2 (S2) Admin Patches (JAM-366)

These admin patches complete stage 2 of the ratchet code standards gate introduced in PR #106 (`sdlc check`, `checks/baseline.json`). Locked paths (`.sdlc/protected-paths`, `.github/workflows/**`) are **never** edited directly by worker PRs; an admin applies these patches on `main`.

## Contents

1. **`01-protected-paths.patch`** — adds the six code-standards config and baseline files to `.sdlc/protected-paths`:
   - `tsconfig.json`
   - `eslint.config.js`
   - `.prettierrc`
   - `.dependency-cruiser.cjs`
   - `knip.json`
   - `checks/baseline.json`
   (`package-lock.json` is intentionally **not** listed unconditionally; see the lockfile change policy below.)
2. **`02-sdlc-check-job.patch`** — adds the `check` job (`sdlc / check`) to `.github/workflows/self-gate.yml` (`name: 'sdlc'`), with minimal `permissions: { contents: read }`, SHA-pinned actions, `persist-credentials: false`, `fetch-depth: 0`, and base-side trusted-path enforcement.
3. **`sdlc-check-job.yml.fragment`** — reference job snippet for caller repositories that use `.github/workflows/sdlc.yml`.

## Opt-in Marker (Default Off)

The `check` job is **off by default** so nothing breaks when the patch lands:

- It reads `.sdlc/code-standards` from `github.event.pull_request.base.sha` (never from the PR head).
- If the file is missing, unreadable, invalid JSON, or does not contain strict boolean `"enabled": true`, the job exits `0` and skips enforcement.
- Because `.sdlc/**` is already listed in `.sdlc/protected-paths`, a PR cannot toggle opt-in on or off.
- To opt a repository in (admin action), commit `.sdlc/code-standards` with:

```json
{ "enabled": true }
```

## `package-lock.json` Change Policy

`package-lock.json` is **not** unconditionally locked in `.sdlc/protected-paths` because legitimate dependency updates change both `package.json` and `package-lock.json`.

Instead, the policy is enforced by `src/lib/lockfile-policy.js`:

- For every `package-lock.json` (root or nested `<dir>/package-lock.json`) changed between `base...head`, the matching `package.json` in the **same directory** must also change in the same diff.
- Changing `package.json` alone (e.g., scripts or metadata updates) is allowed.
- In CI, the `check` job executes `src/lib/lockfile-policy.js` read directly from the **base commit** (`git show "${BASE_SHA}:src/lib/lockfile-policy.js"`), so a PR cannot weaken or disable the check.
- Local usage:

```sh
node src/lib/lockfile-policy.js --base origin/main --head HEAD
```

## Apply Order (Admin Only)

Run on a clean admin checkout of `agent-tools` `main` (after this PR is merged):

```sh
git apply --check patches/ts-gate-s2/01-protected-paths.patch
git apply patches/ts-gate-s2/01-protected-paths.patch

git apply --check patches/ts-gate-s2/02-sdlc-check-job.patch
git apply patches/ts-gate-s2/02-sdlc-check-job.patch

npm test
git status --short
```

Apply `01-protected-paths.patch` first, then `02-sdlc-check-job.patch`. All tests (including `test/ts-gate-s2.test.js` and `test/lockfile-policy.test.js`) must exit `0`.

## Rollback

Before committing:

```sh
git checkout -- .sdlc/protected-paths .github/workflows/self-gate.yml
```

After committing on `main`:

```sh
git revert <admin-commit-sha>
```

To temporarily disable enforcement for an opted-in repository without reverting the workflow, remove `.sdlc/code-standards` or set `{ "enabled": false }` via an admin commit on `main`.

## Test Compatibility Before and After Landing

`test/ts-gate-s2.test.js` auto-detects whether each patch is already applied on the live tree:

- **Before landing**: clones the repo to a scratch directory, runs `git apply --check` and `git apply`, and asserts the resulting `.sdlc/protected-paths` and `.github/workflows/self-gate.yml`.
- **After landing**: asserts the exact same invariants directly against the live files so `main` stays green without stale apply-test failures.
