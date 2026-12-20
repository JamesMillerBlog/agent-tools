# CP2b workflow fix proof

Date: 2026-12-20T08:07:47Z. Real outputs below.

## Cause (read-only, app token + public run page)
Run 50599565674 (PR 38, event pull_request_target) = `startup_failure`, 0 jobs. Its public annotation reads:

> GitHub restricts `pull_request_target` on public repositories by default. To allow the event trigger, configure an Actions policy. https://gh.io/securely-using-pull_request_target#default-policy-for-pull_request_target

Not a YAML/syntax issue: actionlint accepts the old and new files. Both repos are public (private=false). All 6 pull_request_target runs on agent-tools ended startup_failure (first one 07:56 was simply the first PR after merge); only workflow_dispatch (05:52 agent-tools, 07:41 blog) ever succeeded. No schedule run has ever appeared on either repo; a schedule-only restriction could not be read from the API (Actions policy endpoints return 403 to the app), so the post-landing verify script is the real test.

## Fix
Replace `pull_request_target` with `workflow_run` (workflows: [sdlc], types: [completed]). The workflow file still always comes from the default branch, PR code is never checked out/run, permissions unchanged. Schedule + dispatch kept. Alternative for Patricia (admin, no workflow change): allow `pull_request_target` in Settings > Actions > General policy. Without it only schedule/workflow_run can refresh checks.

## actionlint v1.7.7 on patched workflow (scratch copy, patch applied with git apply)
```
actionlint exit=0
```

## Patch applicability
```
agent-tools main: git apply --check exit=0
blog main (container clone, no push): git apply --check exit=0
```

## Full suite, PR tree (patches pending)
```
 Test Files  16 passed (16)
      Tests  545 passed (545)
unpatched exit=0
```

## Full suite, patches applied (post-landing state)
```
 Test Files  16 passed (16)
      Tests  545 passed (545)
patched exit=0
```

## Not provable before landing
A real pull_request_target/workflow_run run needs the workflow on the default branch. After landing run, inside a recipe container (app token):
`node bin/cp2b-verify-run.mjs JamesMillerBlog/agent-tools` and `... JamesMillerBlog/blog`.
Exit 0 + `{"ok":true,...}` = run succeeded (not startup_failure) and `sdlc / grant-valid` was reported (failure, ungranted). Exit 1 = assertion failed, 2 = usage. It never merges and closes its throwaway PR. Its logic is dry-run tested in test/cp2b-grant-valid.test.js.
