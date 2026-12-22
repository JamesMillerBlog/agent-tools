Patched scratch clone full suite proof (JAM-366)
Base commit: 3338fee27c78d650c6947d2c835962acee5c87b0
Patches applied: 01-protected-paths.patch, 02-sdlc-check-job.patch
Command: npm test
✔ deterministic assets use private origin and no external network hosts (15.453042ms)
✔ Worker serves both pages and CSP on assets, API, refusal, preflight, missing files and exceptions (24.178625ms)
✔ GitHub read proxy is bounded, public-only and rejects arbitrary URLs and methods (0.986875ms)
✔ proxy bounds per-IP/global requests, declared and streamed bodies, and does not echo tokens (25.391791ms)
✔ Access config restricts one GitHub identity, one allow policy and thirty-day session (5.979209ms)
✔ admin patch touches only credential origin and rpId; registration template contains placeholders (0.867167ms)
✔ deployment is bootstrap-first and unchanged second invocation is a no-op (1.232333ms)
ℹ tests 7
ℹ suites 0
ℹ pass 7
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 124.630167
 Test Files  82 passed (82)
      Tests  1843 passed | 73 expected fail | 6 skipped (1922)
   Duration  24.84s (tests 94%, import 3%, transform 3%)
EXIT_CODE=0
