# Proof: s3 refresh-loop test no longer depends on the real clock
Head: 022225d1ce8405f5c036a2df99098bb58e45e25d

Cause: the test pinned Date.now to a fixed NOW (2026-12-20T12:00Z) but built the grant expiry from the real clock + 1h; once real time passed NOW+23h (2026-12-21T11:00Z) the expiry exceeded the maximum grant lifetime and the test failed on every run from then on.

Before: on unmodified main at 2026-12-21T11:20Z, npx vitest run test/s3-grant-valid.test.js -> 1 failed | 21 passed (main refresh loop).

Command: npx vitest run test/s3-grant-valid.test.js
exit code: 0
 Test Files  1 passed (1)
      Tests  22 passed (22)
PASS: exit 0 (expected 0), 22 of 22 tests

Note: a full local npm test inside this container shows 4 failures in test/privacy.test.js (container attestation key changes sdlc pr behaviour); that is the container environment, the real full-suite check is the CI test job on this head.
