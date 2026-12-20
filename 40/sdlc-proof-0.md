# Merge-main integration proof (JAM-355)

History-preserving merges of main into each PR branch; no force pushes. Publication via recipe-container app credentials. Exit codes recorded per step.

## PR 40 (protected-path gate)
- fetch origin main: exit 0
- merge origin/main into branch: exit 1 (conflicts in ci gate source and its test); resolved by keeping both protected-path checks and requires checks
- full test suite after resolution (npx vitest run): exit 0, 23 files, 750 tests passed
- admin patch apply check (git apply --check patches/cp5/protected-paths.patch): exit 0
- diff vs main limited to PR files: docs/protected-paths.md, patches/cp5/protected-paths.patch, src/commands/ci.js, src/lib/protected.js, test files
- merge commit: exit 0
