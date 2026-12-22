Command: ./node_modules/.bin/vitest run test/lockfile-policy.test.js test/ts-gate-s2.test.js

 RUN  v5.1.2 <repo>

 ❯ test/lockfile-policy.test.js (0 test)
 ❯ test/ts-gate-s2.test.js (3 tests | 3 failed) 17ms
   ❯ ts-gate-s2 admin patches (JAM-366) (3)
     × protected-paths patch applies cleanly before landing or matches live tree after 6ms
     × sdlc check workflow patch applies cleanly before landing or matches live tree after 9ms
     × ships a caller-repo sdlc.yml fragment and apply/rollback README 1ms

⎯⎯⎯⎯⎯⎯ Failed Suites 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  test/lockfile-policy.test.js [ test/lockfile-policy.test.js ]
Error: Cannot find module '../src/lib/lockfile-policy.js' imported from <repo>/test/lockfile-policy.test.js
 ❯ test/lockfile-policy.test.js:3:1
      1| // @ts-check
      2| import { describe, expect, it } from 'vitest'
      3| import {
       | ^
      4|   checkLockfilePolicy,
      5|   isCodeStandardsEnabled,

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/4]⎯


⎯⎯⎯⎯⎯⎯⎯ Failed Tests 3 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  test/ts-gate-s2.test.js > ts-gate-s2 admin patches (JAM-366) > protected-paths patch applies cleanly before landing or matches live tree after
AssertionError: expected false to be true // Object.is equality

- Expected
+ Received

- true
+ false

 ❯ test/ts-gate-s2.test.js:107:41
    105|       return
    106|     }
    107|     expect(existsSync(PROTECTED_PATCH)).toBe(true)
       |                                         ^
    108|     withPatchedClone([PROTECTED_PATCH], (repo) => {
    109|       assertProtectedPaths(readFileSync(join(repo, '.sdlc/protected-pa…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/4]⎯

 FAIL  test/ts-gate-s2.test.js > ts-gate-s2 admin patches (JAM-366) > sdlc check workflow patch applies cleanly before landing or matches live tree after
AssertionError: expected false to be true // Object.is equality

- Expected
+ Received

- true
+ false

 ❯ test/ts-gate-s2.test.js:119:40
    117|       return
    118|     }
    119|     expect(existsSync(WORKFLOW_PATCH)).toBe(true)
       |                                        ^
    120|     withPatchedClone([PROTECTED_PATCH, WORKFLOW_PATCH], (repo) => {
    121|       assertCheckWorkflow(readFileSync(join(repo, '.github/workflows/s…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[3/4]⎯

 FAIL  test/ts-gate-s2.test.js > ts-gate-s2 admin patches (JAM-366) > ships a caller-repo sdlc.yml fragment and apply/rollback README
Error: ENOENT: no such file or directory, open '<repo>/patches/ts-gate-s2/sdlc-check-job.yml.fragment'
 ❯ test/ts-gate-s2.test.js:126:26
    124|
    125|   it('ships a caller-repo sdlc.yml fragment and apply/rollback README'…
    126|     const fragmentText = readFileSync(FRAGMENT, 'utf8')
       |                          ^
    127|     const fragment = parseYaml(fragmentText)
    128|     expect(fragment?.check).toBeTruthy()

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[4/4]⎯


 Test Files  2 failed (2)
      Tests  3 failed (3)
   Start at  08:14:49
   Duration  256ms (transform 52%, import 31%, tests 12%, worker 5%)

EXIT_CODE=1
