
 RUN  v5.1.2 /private/tmp/jam359-failfirst-SNAEol/repo

 ❯ test/grant-job-workflow.test.js (28 tests | 2 failed | 1 skipped) 26ms
   ❯ native grant job YAML (agent-tools) (1)
     × parses desired YAML, one producer per required name, immutable verifier, minimal permissions, exact triggers 6ms
   ✓ native grant job YAML (blog) (1)
     ✓ parses desired YAML, one producer per required name, immutable verifier, minimal permissions, exact triggers 4ms
   × landed agent-tools workflows satisfy the same contract 6ms
   ↓ landed blog workflows satisfy the same contract
   ✓ native job glue uses existing verifier, live data, and no write API (9)
     ✓ accepts hidden live passkey comment and uses only GET 2ms
     ✓ fails closed for missing grant 1ms
     ✓ fails closed for wrong head grant 0ms
     ✓ fails closed for expired grant 0ms
     ✓ rejects stale original event head on rerun 0ms
     ✓ rejects shared-head PR and head moving during validation 1ms
     ✓ reopened event on unchanged head accepts the existing signed grant 1ms
     ✓ live-PR gate step accepts reopened event when live and event heads match 1ms
     ✓ rejects missing trusted credential and API errors 0ms
   ✓ trusted job rerun glue (15)
     ✓ schedule reruns exact native job only, never checks or gate 0ms
     ✓ workflow_dispatch reruns exact native job only, never checks or gate 0ms
     ✓ workflow_run reruns exact native job only, never checks or gate 0ms
     ✓ issue_comment reruns exact native job only, never checks or gate 0ms
     ✓ schedule never requeues a successful grant, even after another grant comment 0ms
     ✓ workflow_dispatch never requeues a successful grant, even after another grant comment 0ms
     ✓ workflow_run never requeues a successful grant, even after another grant comment 0ms
     ✓ issue_comment never requeues a successful grant, even after another grant comment 0ms
     ✓ schedule retries a failure grant job 0ms
     ✓ schedule retries a cancelled grant job 0ms
     ✓ a grant comment reruns that PR once without enumerating other open PRs 0ms
     ✓ ignores rerun completion and non-PR comments (no feedback loop) 0ms
     ✓ does not cancel running run or rerun outdated head 0ms
     ✓ skips legacy PR run with no native job, without publishing anything 0ms
     ✓ fails closed for duplicate native jobs 0ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  test/grant-job-workflow.test.js > native grant job YAML (agent-tools) > parses desired YAML, one producer per required name, immutable verifier, minimal permissions, exact triggers
AssertionError: expected { types: [ 'opened', …(3) ] } to be undefined

- Expected:
undefined

+ Received:
{
  "types": [
    "opened",
    "synchronize",
    "reopened",
    "edited",
  ],
}

 ❯ assertContracts test/grant-job-workflow.test.js:70:46
     68|   expect(refresh.jobs.recheck.steps[0].run).not.toMatch(/check-runs|ch…
     69|   for (const workflow of Object.values(all)) {
     70|     expect(workflow.on?.pull_request_target).toBeUndefined();
       |                                              ^
     71|     for (const producer of Object.values(workflow.jobs ?? {})) {
     72|       for (const step of producer.steps ?? []) expect(step.run ?? '').…
 ❯ test/grant-job-workflow.test.js:99:5

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯

 FAIL  test/grant-job-workflow.test.js > landed agent-tools workflows satisfy the same contract
AssertionError: expected { types: [ 'opened', …(3) ] } to be undefined

- Expected:
undefined

+ Received:
{
  "types": [
    "opened",
    "synchronize",
    "reopened",
    "edited",
  ],
}

 ❯ assertContracts test/grant-job-workflow.test.js:70:46
     68|   expect(refresh.jobs.recheck.steps[0].run).not.toMatch(/check-runs|ch…
     69|   for (const workflow of Object.values(all)) {
     70|     expect(workflow.on?.pull_request_target).toBeUndefined();
       |                                              ^
     71|     for (const producer of Object.values(workflow.jobs ?? {})) {
     72|       for (const step of producer.steps ?? []) expect(step.run ?? '').…
 ❯ test/grant-job-workflow.test.js:110:3

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/2]⎯


 Test Files  1 failed (1)
      Tests  2 failed | 25 passed | 1 skipped (28)
   Start at  09:09:02
   Duration  242ms (import 55%, transform 26%, tests 18%, worker 2%)

EXIT_CODE=1
