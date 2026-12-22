# Retire containment statement / `sdlc:requires` gate (JAM-350 follow-up)

Decision (James via Patricia): the containment statement adds no deterministic safety, so retire it.

The `sdlc:requires` registry (`src/lib/requires.js`) contained **only** `containment-proof` — there were no other requirement kinds in `agent-tools` or `blog` — so the entire `sdlc:requires` mechanism is retired along with `sdlc proof verify containment` and the `requires-recheck` workflows.

## Apply steps (in order)

Run on a clean admin checkout of `agent-tools` `main` (with this PR merged):

```sh
git apply --check patches/retire-containment/agent-tools.patch
git apply patches/retire-containment/agent-tools.patch
npm test
git status --short
```

All tests (including `test/retire-containment.test.js`, which auto-detects the landed state, `test/ci.test.js`, `test/cli.test.js`, and `test/proof-layout-patch.test.js`) must exit 0. Then commit and push to `main` (or open an admin PR with workflow scope).

**Note:** `patches/retire-containment/agent-tools.patch` does **not** touch `image.lock`, `rules/**`, or `.sdlc/**`. The pinned image will stop running `requiresChecks` on the next image rebuild/bump.

## What the patch removes / updates (13 files)

Deleted:
- `.github/workflows/requires-recheck.yml` (locked)
- `.github/workflows/self-requires-recheck.yml` (locked)
- `patches/cp5/requires-recheck.yml.txt` (locked)
- `patches/cp5/self-requires-recheck.yml.txt` (locked)
- `src/lib/requires.js` (unprotected, but imported by locked `src/commands/ci.js` — bundled here so `main` stays green before landing)
- `src/lib/proof.js` (unprotected, but imported by `src/lib/requires.js` and `src/commands/proof.js`)
- `test/requires.test.js` (unprotected, bundled here so `main` stays green before landing)

Modified:
- `src/commands/ci.js` (locked): remove `evaluateRequires`/`parseRequires` import, `requiresChecks()`, and its call in `run()`
- `src/commands/proof.js`: remove `verifyContainment` import and the `verify containment` branch
- `src/cli.js`: drop `; verify containment` from the `proof` command description
- `test/golden/help-s0.txt`: match the updated `proof` description
- `test/ci.test.js`: update expected check list (7 checks, `requires` absent) and locate the `tests` check by name instead of index `6`
- `patches/proof-layout/gate.patch`: drop removed `requires.js` / `requiresChecks` context lines and adjust hunk line offsets so `test/proof-layout-patch.test.js` stays green after landing

## Rollback

Before pushing:

```sh
git checkout -- .
git clean -fd
```

After committing on `main`:

```sh
git revert <commit-sha>
```

## Full hit map

### Protected / locked (in `agent-tools.patch`)
- `.github/workflows/requires-recheck.yml`
- `.github/workflows/self-requires-recheck.yml`
- `patches/cp5/requires-recheck.yml.txt`
- `patches/cp5/self-requires-recheck.yml.txt`
- `src/commands/ci.js` (`requiresChecks`, `evaluateRequires`, `parseRequires`)

### Unprotected, bundled in `agent-tools.patch` for atomicity
- `src/lib/requires.js`, `src/lib/proof.js`, `src/commands/proof.js` (`verify containment`)
- `src/cli.js`, `test/golden/help-s0.txt`
- `test/requires.test.js`, `test/ci.test.js`
- `patches/proof-layout/gate.patch` (context lines matching `src/commands/ci.js`)

### Unprotected docs (updated in this PR)
- `docs/requires.md` (marked RETIRED)
- `proofs/README.md` (`containment.json` retired)
- `README.md` (line 35 updated)

### Historical / retained (NOT part of the containment-proof gate)
- `recipes/mac-docker/containment-test.sh` and `.github/workflows/image.yml`: executed container smoke/regression test (kept)
- `bin/lib/computer-terminal.mjs`, `bin/lib/computer-prove.mjs`, `test/computer.test.js`, `docs/computer.md`, `docs/launch.md`, `docs/recipe.md`: runtime computer containment probes (kept)
- `test/pr.test.js` (`keeps legacy containment JSON supplementary`): generic supplementary JSON attachment test (kept)
- `docs/proofs-design.md`, `patches/proofs-activation/**`, `patches/proofs-scope/**`, `proofs/jam-351-create-registry.md`, `patches/image-bump-7e17860/README.md`: historical docs/archived patch bundles (left untouched)

## `JamesMillerBlog/blog` audit

Read-only clone of `JamesMillerBlog/blog` `main` returned **zero** hits for `containment`, `sdlc:requires`, `requires-recheck`, `proofs/containment`, or `JAM-350`. No `blog.patch` is needed.

Open/recent blog PRs 135–144 were checked via `gh pr view`:
- PR 135 (`feat/runtime-environment`): Sentry runtime env only
- PR 136 (`chore/coderabbit-config`): `.coderabbit.yaml` + protection patch
- PR 137 (`test/e2e-smoke-tags`): Playwright smoke tags
- PR 138 (`ci/pr-title-lint`): PR title lint
- PR 140 (`fix/sentry-dsn-guard`): Sentry DSN warning
- PR 144 (`ci-blog-mergify-onboarding`): Mergify config & `scripts/release/merge-queue.test.mjs`
- (139 closed, 141–143 merged)

None of PRs 135–144 touch containment or `requires-recheck`. Blog release tests passed: `node --test scripts/release/*.test.mjs` → 19 pass, 0 fail.

## Draft PR 82 (already CLOSED) — obsolete files

PR 82 (`docs(containment): DRAFT attestation evidence and blog recheck admin patch (JAM-358)`) is already `CLOSED`. Every file it added is obsolete under this retirement:
- `docs/containment-evidence.md`
- `docs/containment-proof.draft.json.txt`
- `patches/blog-recheck/README.md`
- `patches/blog-recheck/blog.patch`
- `patches/blog-recheck/requires-recheck.test.mjs.txt`
- `patches/blog-recheck/requires-recheck.yml.txt`
- `proofs/containment-receipts.md`
- `test/containment-evidence.test.js`

## Verification

On a fresh space-free scratch clone of `agent-tools` (`d33a4a2`) with `patches/retire-containment/agent-tools.patch` applied (`npm ci --no-audit --no-fund && npm test`):
- `node --test relay/private-page.acceptance.mjs`: 7 pass, 0 fail
- `vitest run`: 65 passed (65), 1693 passed | 73 expected fail | 6 skipped (1772), exit 0
