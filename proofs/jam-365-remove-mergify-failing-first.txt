
 RUN  v5.1.2 <repo>

 ❯ test/remove-mergify.test.js (4 tests | 4 failed) 64ms
   ❯ remove-mergify admin patch and cleanup (JAM-365) (4)
     × ships a README documenting apply order and rollback 4ms
     × removes Mergify docs, patch bundle, and stale tests from the normal tree 1ms
     × leaves no active reference to mergify or queue-bypass outside patches/remove-mergify 58ms
     × applies cleanly before landing or matches the landed state afterwards 1ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 4 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  test/remove-mergify.test.js > remove-mergify admin patch and cleanup (JAM-365) > ships a README documenting apply order and rollback
AssertionError: expected false to be true // Object.is equality

- Expected
+ Received

- true
+ false

 ❯ test/remove-mergify.test.js:82:32
     80| describe('remove-mergify admin patch and cleanup (JAM-365)', () => {
     81|   it('ships a README documenting apply order and rollback', () => {
     82|     expect(existsSync(README)).toBe(true)
       |                                ^
     83|     const readme = readFileSync(README, 'utf8')
     84|     expect(readme).toContain('agent-tools.patch')

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/4]⎯

 FAIL  test/remove-mergify.test.js > remove-mergify admin patch and cleanup (JAM-365) > removes Mergify docs, patch bundle, and stale tests from the normal tree
AssertionError: docs/merge-queue.md should be removed: expected true to be false // Object.is equality

- Expected
+ Received

- false
+ true

 ❯ test/remove-mergify.test.js:92:71
     90|   it('removes Mergify docs, patch bundle, and stale tests from the nor…
     91|     for (const rel of REMOVED_DOCS_AND_BUNDLES) {
     92|       expect(existsSync(join(ROOT, rel)), `${rel} should be removed`).…
       |                                                                       ^
     93|     }
     94|   })

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/4]⎯

 FAIL  test/remove-mergify.test.js > remove-mergify admin patch and cleanup (JAM-365) > leaves no active reference to mergify or queue-bypass outside patches/remove-mergify
AssertionError: unexpected references: bin/lib/coderabbit.sh, bin/lib/pr-ready-app.mjs, bin/pr-ready.sh, src/lib/contract-format.js, docs/coderabbit-drip.md, docs/merge-queue.md, docs/pr-ready-app.md, test/coderabbit.test.js, test/fixtures/merge-queue/agent-tools/after/.mergify.yml, test/fixtures/merge-queue/agent-tools/after/.sdlc/protected-paths, test/fixtures/merge-queue/agent-tools/after/docs/merge-queue.md, test/fixtures/merge-queue/blog/after/.mergify.yml, test/fixtures/merge-queue/blog/after/.sdlc/protected-paths, test/fixtures/merge-queue/blog/after/docs/merge-queue.md, test/fixtures/merge-queue/documented-keys.json, test/grant-job-workflow.test.js, test/merge-queue.test.js: expected [ 'bin/lib/coderabbit.sh', …(16) ] to deeply equal []

- Expected
+ Received

- []
+ [
+   "bin/lib/coderabbit.sh",
+   "bin/lib/pr-ready-app.mjs",
+   "bin/pr-ready.sh",
+   "src/lib/contract-format.js",
+   "docs/coderabbit-drip.md",
+   "docs/merge-queue.md",
+   "docs/pr-ready-app.md",
+   "test/coderabbit.test.js",
+   "test/fixtures/merge-queue/agent-tools/after/.mergify.yml",
+   "test/fixtures/merge-queue/agent-tools/after/.sdlc/protected-paths",
+   "test/fixtures/merge-queue/agent-tools/after/docs/merge-queue.md",
+   "test/fixtures/merge-queue/blog/after/.mergify.yml",
+   "test/fixtures/merge-queue/blog/after/.sdlc/protected-paths",
+   "test/fixtures/merge-queue/blog/after/docs/merge-queue.md",
+   "test/fixtures/merge-queue/documented-keys.json",
+   "test/grant-job-workflow.test.js",
+   "test/merge-queue.test.js",
+ ]

 ❯ test/remove-mergify.test.js:107:63
    105|       }
    106|     }
    107|     expect(hits, `unexpected references: ${hits.join(', ')}`).toEqual(…
       |                                                               ^
    108|   })
    109|

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[3/4]⎯

 FAIL  test/remove-mergify.test.js > remove-mergify admin patch and cleanup (JAM-365) > applies cleanly before landing or matches the landed state afterwards
AssertionError: expected false to be true // Object.is equality

- Expected
+ Received

- true
+ false

 ❯ test/remove-mergify.test.js:115:31
    113|       return
    114|     }
    115|     expect(existsSync(PATCH)).toBe(true)
       |                               ^
    116|     const scratch = mkdtempSync(join(tmpdir(), 'remove-mergify-'))
    117|     const repo = join(scratch, 'repo')

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[4/4]⎯


 Test Files  1 failed (1)
      Tests  4 failed (4)
   Start at  09:03:05
   Duration  193ms (tests 55%, transform 30%, import 13%, worker 2%)

EXIT_CODE=1
