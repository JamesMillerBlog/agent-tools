=== JAM-359 Proof: failing-first and passing test runs ===

--- 1. Failing-first: npx vitest run test/pr-open-ticket-conventions.test.js ---
       |                                   ^
    374|       expect(g(["symbolic-ref", "--quiet", "--short", "HEAD"])).toBe(
    375|         "sdlc/JAM-999/wrong-ticket",

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[8/9]⎯

 FAIL  test/pr-open-ticket-conventions.test.js > sdlc pr open end-to-end ticket conventions > fails closed when existing PR body already has a conflicting Ticket: line
AssertionError: expected +0 not to be +0 // Object.is equality
 ❯ test/pr-open-ticket-conventions.test.js:416:35
    414|         },
    415|       );
    416|       expect(result.exitCode).not.toBe(0);
       |                                   ^
    417|       expect(calls.some((c) => c.method === "PATCH")).toBe(false);
    418|     } finally {

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[9/9]⎯


 Test Files  1 failed (1)
      Tests  9 failed | 3 passed (12)
   Start at  01:13:39
   Duration  2.15s (transform 110ms, setup 0ms, collect 195ms, tests 1.62s, environment 0ms, prepare 68ms)

EXIT_CODE=1

--- 2. Passing full suite: npm test ---
     ✓ fails closed on summary write error 456ms
     ✓ works outside Actions when summary path is absent 521ms
     ✓ renders human diagnostics and usage exit 2 370ms
   ✓ REQ-TOOLS-05 secrets-only privacy check in the gate (7)
     ✓ fails on a secret in a commit message 417ms
     ✓ trusts a checkout owned by another user (git dubious ownership in the container) 523ms
   ✓ JAM-355 attestation in the gate (9)
     ✓ host-made PR (author is the human, no attestation) fails the gate 379ms
     ✓ app-authored PR with only the literal marker (forgeable v1) fails 348ms
     ✓ tampered signature and garbage blocks fail without echoing input 326ms

 Test Files  77 passed (77)
      Tests  1816 passed | 73 expected fail | 6 skipped (1895)
   Start at  01:15:50
   Duration  24.60s (tests 94%, import 3%, transform 3%)

    Isolate  77 workers spawned · ~142ms startup each (spawn + environment, per file)
             at least ~1.42s faster with isolate: false — reuses workers across files instead of one per file

EXIT_CODE=0
