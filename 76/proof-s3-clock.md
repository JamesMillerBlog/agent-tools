# Proof: s3 refresh-loop test no longer depends on the real clock
Head: 022225d1ce8405f5c036a2df99098bb58e45e25d

Cause: the test pinned Date.now to a fixed NOW (2026-12-20T12:00Z) but built the grant exp from the real clock + 1h; once real time passed NOW+23h (2026-12-21T11:00Z) exp exceeded the maximum lifetime and the test failed on every CI run from then on.

Command: npm test
exit code: 1
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 4 ⎯⎯⎯⎯⎯⎯⎯
 Test Files  1 failed | 37 passed | 1 skipped (39)
      Tests  4 failed | 1090 passed | 21 skipped (1115)
FAIL: exit 1
