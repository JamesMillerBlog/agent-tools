# Proof: keith-computer restart fixes (JAM-349, PR 103 cutover)

Machine-run on the host worktree with fake data root fixtures and stub observations only.
No running `keith-computer` container, pairing URL, token, Keychain read, or real credential
was created, started, read, or touched.

## Failing-first tests (before fix)

- Command: `npx vitest run test/keith-restart-fixes.test.js`
- Exit code: `1`
- Result: `12 failed | 26 passed (38)` across 1 file
  - BUG 1 (`safeStartupError`): failed on `orcad_instance_lock_holder_unverifiable` (returned `null` instead of safe startup error title, and sensitive-term line returned `null`).
  - BUG 1 (`cleanupStaleOrcadLock`): failed because `cleanupStaleOrcadLock` was not exported and `computer-supervisor.mjs` did not call it before `spawn(`.
  - BUG 2 (`/run/sdlc/auth`): failed on both accept cases (empty 0700 tmpfs dir and 0700 tmpfs dir containing only `credential` mode 0600 uid 1001 returned exitCode 1 `CREDENTIAL_BOUNDARY`).

## After fix

| Check | Command | Exit code | Result |
| --- | --- | --- | --- |
| Targeted tests (new + related) | `npx vitest run test/keith-restart-fixes.test.js test/computer.test.js test/keith-computer-lib.test.js test/keith-computer-spec.test.js test/keith-observer-context.test.js test/keith-auth-guard.test.js` | `0` | `6 passed (6)`, `197 passed (197)` |
| Full suite (with `npm ci`) | `npm ci && node --test relay/private-page.acceptance.mjs && npx vitest run --maxWorkers=2` | `0` | private-page: `7/7 passed`; vitest: `81 passed (81)`, `1870 passed \| 73 expected fail \| 6 skipped (1949)` |
| Detached-HEAD clone | Pending run after commit (recorded in PR verification section) | — | — |
