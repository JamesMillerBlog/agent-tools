=== JAM-359 Proof (rebased on main 7f2a352 after PR 98 squash merge) ===

--- 1. Failing-first (before implementation): npx vitest run test/pr-open-ticket-conventions.test.js ---

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[9/9]⎯


 Test Files  1 failed (1)
      Tests  9 failed | 3 passed (12)
   Start at  01:13:39
   Duration  2.15s (transform 110ms, setup 0ms, collect 195ms, tests 1.62s, environment 0ms, prepare 68ms)

EXIT_CODE=1

--- 2. Full test suite in detached-HEAD clone with zero branch/remote refs (--maxWorkers=2 --testTimeout=20000) ---
 ✓ test/proof-contract-writer.test.js (3 tests) 22ms
 ✓ test/grant-page-presentation.test.js (8 tests) 18ms
 ✓ test/keith-auth-tmpfs.test.js (9 tests) 10ms
 ✓ test/proof-summary-report.test.js (9 tests) 10ms
 ✓ test/skill.test.js (6 tests) 5ms

 Test Files  77 passed (77)
      Tests  1816 passed | 73 expected fail | 6 skipped (1895)
   Start at  08:01:57
   Duration  63.64s (tests 95%, import 3%, transform 2%)

    Isolate  77 workers spawned · ~122ms startup each (spawn + environment, per file)
             at least ~4.58s faster with isolate: false — reuses workers across files instead of one per file

DETACHED_MAIN_EXIT_CODE=0
