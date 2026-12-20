# JAM-347 container publication proof

- Executor: Pi, configured model `openai-codex/gpt-6.1-sol`, effort `medium`.
- Repository: `JamesMillerBlog/agent-tools`.
- Topic branch: `JamesMillerBlog/pr-ready-no-coderabbit-wait`.
- Original commit: `9d7d67599393d6710629f73128f7a298f75ac453`.
- Main synced by `git fetch origin main && git merge --ff-only origin/main`: exit **0**, head `ba7ef3aa3ff52d2ba51ddd4d7c22e3c04388da52`.
- First exact-original-commit live helper run: exit **1**; stderr `docker failed (exit 2); subprocess output withheld`. Original branch lacked required `.github/pull_request_template.md`; helper suppresses inner command output, so specific inner failure is inferred rather than directly logged.
- Coordinator authorized merge of main, preserving original commit, without force-push or manual workflow edits.
- Merge command: `git -c user.name=agent-sdlc-tools[bot] -c user.email=371016669+agent-sdlc-tools[bot]@users.noreply.github.com merge --no-ff origin/main -m 'Merge main after container publication support (JAM-347)'`: exit **0**.
- Merge SHA: `380c85c765c4a6d817ffa3e1bb1890ba31ad2af4`.
- `git merge-base --is-ancestor 9d7d675 HEAD`: exit **0**.
- PR diff relative to main: `bin/coderabbit-drip.sh`, `bin/lib/coderabbit.sh`, `bin/pr-ready.sh`, `docs/coderabbit-drip.md`, `test/coderabbit.test.js` only. Workflow files unchanged relative to main.
- No host push commands used. Helper provisions app-authenticated disposable Docker container and runs checkout-local `node bin/sdlc pr open` there; no host GitHub tokens forwarded.

## Successful publication

- Merged-branch live helper command: `bin/push-from-container.sh JamesMillerBlog/pr-ready-no-coderabbit-wait`.
- Actual helper process exit: **0**.
- PR: **29**, https://github.com/JamesMillerBlog/agent-tools/pull/29 .
- Read-only GitHub verification: author `app/agent-sdlc-tools` (`is_bot: true`); base `main`; head `380c85c765c4a6d817ffa3e1bb1890ba31ad2af4`; open and mergeable.
- Initial checks: tests, SDLC gate and both architecture image smoke jobs running; GitGuardian successful; CodeRabbit skipped; Mergify neutral. None claimed green yet.

## Direct second-PR verification

Pending direct in-container `sdlc pr open` repeat, proof attachment and shepherd results. No merge performed.

- Direct repeat inside fresh app-authenticated recipe container: `node bin/sdlc pr open --ticket JAM-347 --reqs REQ-CONT-01 --json`; actual exit **0**.
- Direct repeat result: `{"ok":true,"command":"pr","data":{"number":29,"url":"https://github.com/JamesMillerBlog/agent-tools/pull/29","proofs":[]},"errors":[]}`.

- `node bin/sdlc pr shepherd 29 --timeout 0 --json` inside container: actual exit **3**.
- Shepherd snapshot: `{"ok":false,"command":"pr","data":{"number":29,"head":"380c85c765c4a6d817ffa3e1bb1890ba31ad2af4","checks":[{"name":"GitGuardian Security Checks","status":"completed","conclusion":"success"},{"name":"CodeRabbit","status":"completed","conclusion":"skipped"},{"name":"smoke (amd64)","status":"in_progress","conclusion":null},{"name":"smoke (arm64)","status":"in_progress","conclusion":null},{"name":"test","status":"completed","conclusion":"success"},{"name":"sdlc / gate","status":"completed","conclusion":"success"},{"name":"Mergify Merge Queue","status":"completed","conclusion":"neutral"}],"unresolvedThreads":0,"headChanged":false,"status":"NOT READY","outstanding":{"failedChecks":[],"pendingChecks":["smoke (amd64)","smoke (arm64)"],"threads":[],"conflict":false,"mergeUnknown":false,"changesRequested":[]}},"errors":["PR pending at timeout: checks smoke (amd64), smoke (arm64)"]}`.
