# Merge-main integration proof (JAM-355)

History-preserving merges of main into each PR branch; no force pushes. Publication via recipe-container app credentials. Exit codes recorded per step.

## PR 40 (protected-path gate)
- fetch origin main: exit 0
- merge origin/main into branch: exit 1 (conflicts in ci gate source and its test); resolved by keeping both protected-path checks and requires checks
- full test suite after resolution (npx vitest run): exit 0, 23 files, 750 tests passed
- admin patch apply check (git apply --check patches/cp5/protected-paths.patch): exit 0
- diff vs main limited to PR files: docs/protected-paths.md, patches/cp5/protected-paths.patch, src/commands/ci.js, src/lib/protected.js, test files
- merge commit: exit 0
- PR 40 publish (bin/push-from-container.sh with this proof): exit 0, existing PR updated
- PR 40 pr-ready.sh: exit 1; only reason is the grant-valid check, which is expected

## PR 41 (attestation, stacked on 40)
- fetch origin: exit 0
- merge protected-path-gate branch (includes main) into attestation branch: exit 1 (conflicts in ci gate source, recipe source, ci test); resolved keeping attestation, protected-path and requires checks plus both recipe imports
- full test suite after resolution: exit 0, 24 files, 777 tests passed (fixtures updated for new check order and attestation requirement)
- trust anchor file is added by this PR only; no protected file taken from the PR where main has one
- merge commit: exit 0
- PR 41 publish: exit 0, existing PR updated
- PR 41 pr-ready.sh: exit 1; only reason is the grant-valid check, which is expected

## PR 44 (PR artifacts)
- merge origin/main into branch: exit 0, no conflicts
- full test suite: exit 0, 24 files, 744 tests passed
- diff vs main limited to PR files (artifact publish script, doc, workflow patch text, test)
- PR 44 publish: exit 0, existing PR updated
- PR 44 pr-ready.sh: exit 1; only reason is the grant-valid check (no grant for the new head), which is expected
- actionlint: not installed on this host, so not run (exit 127 equivalent; not proven)
- PR 44 BLOCKED diagnosis: ruleset 30002657 requires sdlc / gate, test, GitGuardian Security Checks, and sdlc / grant-valid (integration 15368); no classic branch protection (404); no merge queue requirement beyond a non-required Mergify check; new head blocked because grant-valid fails with "no current-head grant". Earlier all-green BLOCKED state on the previous head is not reproducible now.

## PR 41 second merge (main now has squashed 40 and 44)
- merge origin/main into attestation branch: exit 1 (conflicts in ci gate source and ci test); resolved by keeping attestation check/fixtures on top of main's gate
- full test suite: exit 0, 25 files, 787 tests passed
- merge commit: exit 0
