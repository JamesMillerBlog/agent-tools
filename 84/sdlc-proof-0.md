# Proof: keith relay host optional (JAM-358, Keith item 90)
- Red (tests before code): `npx vitest run test/keith-relay-optional.test.js` -> exit 1 (22 failed, 7 passed)
- Green (new tests): same command after change -> exit 0 (29 passed)
- Full suite: `npx vitest run` -> exit 0 (50 files passed; 1339 passed, 60 expected fail, 2 skipped)
- No docker/computer command run; no container created.
