=== JAM-359 Proof (rebased on PR 98 head 0efac28bb7f82260ae16f786cf58b0ba8486a5b5) ===

--- 1. Failing-first (before implementation): npx vitest run test/pr-open-ticket-conventions.test.js ---

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[9/9]⎯


 Test Files  1 failed (1)
      Tests  9 failed | 3 passed (12)
   Start at  01:13:39
   Duration  2.15s (transform 110ms, setup 0ms, collect 195ms, tests 1.62s, environment 0ms, prepare 68ms)

EXIT_CODE=1

--- 2. Full npm test in detached-HEAD clone with zero branch/remote refs ---
     ✓ attestation for another head fails (replay after a new push) 605ms
     ✓ certificate from an untrusted CA fails 539ms
     ✓ certificate for another repository fails 634ms
     ✓ expired certificate fails against the trusted PR update time 598ms
     ✓ tampered signature and garbage blocks fail without echoing input 774ms

 Test Files  77 passed (77)
      Tests  1816 passed | 73 expected fail | 6 skipped (1895)
   Start at  01:32:27
   Duration  36.34s (tests 91%, import 6%, transform 2%)

    Isolate  77 workers spawned · ~369ms startup each (spawn + environment, per file)
             at least ~3.69s faster with isolate: false — reuses workers across files instead of one per file

DETACHED_EXIT_CODE=0
