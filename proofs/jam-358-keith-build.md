# Proof: keith-computer build (JAM-358, Keith item 90)

Machine-run on the host worktree with stubbed runners only. No container, computer, pairing,
Keychain read or credential was created, started or touched. Exit code missing = not proven.

Baseline note: the fresh worktree had no `node_modules`, so the first `npx vitest run` exited 1
(`yaml` not installed: grant-job-workflow and recheck-concurrency failed to load; `yaml` is
declared in package.json). `npm ci` (exit 0) fixed that; the "before" below is the real baseline.

| Requirement | Result | Command | Expected | Actual |
| --- | --- | --- | --- | --- |
| BEFORE: spec file as expected-red | PASS (baseline) | `SDLC_SPEC_RED=1 npx vitest run test/keith-computer-spec.test.js` | exit 1, 58 real failures of 64 | exit 1, 58 failed, 6 passed (64) |
| BEFORE: whole suite | PASS (baseline) | `npx vitest run` (after `npm ci`) | exit 0 | exit 0, 1225 passed, 118 expected fail, 2 skipped |
| AFTER: spec promoted, no `it.fails` left | PASS | `npx vitest run test/keith-computer-spec.test.js` | exit 0, 0 expected-fail | exit 0, 66 passed (64 original: 58 promoted + 6 retained, minus 4 unsupported-op cases replaced by 4 injected-deps cases, plus 2 new refusal cases) |
| EXISTING suite still green | PASS | `npx vitest run` | exit 0 | exit 0, 1303 passed, 60 expected fail (118 minus the 58 promoted), 2 skipped, 48 files |
| Existing computer/recipe/worker/start-agent tests | PASS | `npx vitest run test/computer.test.js test/recipe.test.js test/computer-repos.test.js test/worker.test.js test/start-agent.test.js` | exit 0 | exit 0, 136 passed |
| REQ-KEITH-01 independent identity, ports, state, proof, receipt, collision refusal, `validateComputer` keeps refusing Keith as sdlc | PASS | `npx vitest run test/keith-computer-spec.test.js test/keith-computer-lib.test.js -t 'REQ-KEITH-01\|profiles keep\|validateComputer is profile\|recipe bind mounts\|current public boundary'` | exit 0 | exit 0, 21 passed |
| REQ-KEITH-02 credential and mount boundary, metadata only; Claude credential helper stdin-only; no OpenCode/GLM key in keith-computer (probe fails on any unapproved /run/sdlc entry; restore skips it) | PASS | `... -t 'REQ-KEITH-02\|bot home credential scan\|Claude credential injection\|never holds the OpenCode'` | exit 0 | exit 0, 36 passed |
| REQ-KEITH-03 exact egress allowlist, TCP 443, Slack only when connected, fail closed | PASS | `npx vitest run test/keith-computer-spec.test.js -t 'REQ-KEITH-03'` | exit 0 | exit 0, 13 passed |
| REQ-KEITH-04 one machine record per check, status computed from exit code and assertions, missing exit = null/FAIL | PASS | `... -t 'REQ-KEITH-04\|checks and rollback fail closed'` | exit 0 | exit 0, 12 passed |
| REQ-KEITH-05 Mac-owned rollback, host confirmation, bot home preserved, sdlc-computer untouched, restore only after confirmed stop | PASS | `... -t 'REQ-KEITH-05\|rollback'` | exit 0 | exit 0, 8 passed |
| No secrets in diff | PASS | grep of the diff and new files for token shapes, key blocks, host paths and email | no hits except detector regexes | only the credential-shape detector regex in `bin/lib/keith-host.mjs` (no secret value) |
| NOT PROVEN here (operator step) | NOT RUN | `create`, `probe`, `checks` against the real container | n/a | needs the live create; see runbook |
