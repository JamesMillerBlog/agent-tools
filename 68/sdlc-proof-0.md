# Proof: queue-bypass patch (JAM-358)

Date: 2026-12-21T05:39:00Z
## Red (before patch existed): `npx vitest run test/queue-bypass-patch.test.js`
exit code: 1 (failing: missing patches/queue-bypass/blog.queue-bypass.patch)

## Fresh read-only clone of blog main: e235413
`git apply --check` exit code: 0
`git apply` exit code: 0
`node --test scripts/release/sdlc-workflow.test.mjs` exit code: 0
ℹ tests 7
ℹ pass 7
ℹ fail 0

## Green: `npx vitest run test/queue-bypass-patch.test.js` exit code: 0
 Test Files  1 passed (1)
      Tests  21 passed (21)

## Full suite: branch vs unmodified main
`npx vitest run` on branch exit code: 1 (captured). Same command on main worktree exit code: 1 (captured).
Failing-test lists (FAIL/x lines, sorted, 16 lines each) diffed: `diff base.fails branch.fails` exit code: 0 (identical).
So the 7 failures pre-exist on main and are unrelated; the branch adds 21 passing tests.

## Required contexts (read-only gh)
`gate.yml@24f9422` has a single job `gate` => caller reports only `sdlc / gate`.
Blog ruleset requires: sdlc / gate, Dependency Audit, Secret Scan, GitGuardian Security Checks, sdlc / grant-valid. Only `sdlc / gate` is produced by sdlc.yml; the rest come from other workflows.

## Privacy scan (`sdlc privacy scan-text`) on this proof and the README: exit code 0, 0
