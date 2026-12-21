# authtest-computer proof (JAM-349)

- Red: `npx vitest run test/authtest-computer.test.js` on the tests-only commit 89aea51 exited 1 (module `bin/lib/authtest-computer.mjs` missing).
- Green: `npm test` on the implementation commit exited 0: 55 test files passed, 1485 tests passed, 73 expected fail, 2 skipped.
- sdlc-computer and keith-computer profiles, keith plan output and docker run arguments are compared byte-for-byte with `test/golden/computer-profiles-baseline.json`, captured before any source edit.
- No container was created, restarted or modified, and no sign-in was done.
