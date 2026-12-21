# JAM-359: REQ-PROOF-7 declared change scope

Date: 2026-12-21. Implementation head recorded: `f89637f8e0437f63a7bf0f124930b3e33ba5d2df`.

## Requirement and claim

REQ-PROOF-7: a PR may change only paths declared allowed before work starts, from a trusted source the PR
author cannot edit; any change outside that scope fails the gate.

**DEMO-ONLY. CI replay PENDING. No production enrollment exists.** The signed record below used a
coordinator-approved ephemeral `demoOnly: true` proof context in a private recipe container. REQ-PROOF-7 is
**not** proven in production: the gate wiring is an inert admin patch (`patches/proofs-scope/`) and
`.sdlc/scope/<TICKET>.json` must be landed on the base branch by an admin before enforcement exists.

## Real exit codes

| Command | Exit | Result |
| --- | ---: | --- |
| `npx vitest run test/proof-scope.test.js test/proof-summary-report.test.js` before the engine existed | 1 | Expected red: module absent, summary line assertion failed |
| same files plus `test/proof-scope-git.test.js` after implementation (host) | 0 | green |
| `npx vitest run` full suite on branch (host, after `npm ci`) | 0 | 56 files, 1517 passed, 73 expected fail, 2 skipped |
| `node bin/sdlc proof run --req REQ-PROOF-7 ... -- node node_modules/vitest/vitest.mjs run test/proof-scope.test.js test/proof-scope-git.test.js test/proof-summary-report.test.js` (recipe container) | 0 | signed **demo-only** record, 65 tests passed, replay PENDING |
| After rebase onto main with PR 91: `git apply --check` then `git apply` of `patches/proofs/gate.patch`, `patches/proofs-scope/layout-on-proofs.patch`, `patches/proofs-scope/gate.patch`, then `npx vitest run` (scratch worktree) | 0 | 60 files, 1678 passed, 13 expected fail; REQ-PROOF-7 gate cases run as ordinary tests |
| `npx vitest run` on the rebased branch (host) | 0 | 60 files, 1618 passed, 73 expected fail, 2 skipped |
| `npx vitest run` full suite inside recipe container | 1 | 4 failures, all in `test/privacy.test.js`; the same 4 fail identically on `origin/main` in that container (container attestation key changes `sdlc pr` behaviour); not caused by this change |

Signed demo record ID: `1ff837932b70ab7fb44cceb5f638be894ccb35a8e80a640a1981c1c354c127d5` (JSON not attached:
PR attachments are Markdown-only). It is bound to pre-rebase head `f89637f`, not to the rebased heads (demo record, historical evidence only; CI replay PENDING).

## What the tests cover

Prefix boundary and case sensitivity, renames and copies (both sides), deletes, mode changes, symlinks,
gitlinks, type changes, `..`/`.`/absolute/backslash/NUL paths, invalid scope entries (wildcards, empty, `/`),
ticket mismatch, no-scope (code fails, docs-only skips), unreadable scope or diff, caps and
real-git checks that scope is read from the BASE commit so a head-side widened scope file is ignored.

Summary line: `files changed: all within allowed scope (N files, M in scope)` on pass.
