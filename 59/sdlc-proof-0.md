# Proof: s3e grant comment trigger (JAM-358)

Runner: node v22.24.0, vitest 5.1.2 (docker node:22), actionlint 1.7.12 (docker). Scratch clones only.

| Step | Exit |
| --- | --- |
| git apply --check patches/s3e/grant-valid-trigger-contains.patch on landed agent-tools (main 3f29933 + 7 landing commits) | 0 |
| git apply --check patches/s3e/blog.grant-valid-trigger-contains.patch on landed blog (bb89be2 + 3 commits) | 0 |
| actionlint on the patched grant-valid.yml, agent-tools (all workflows) | 0 |
| actionlint on the patched grant-valid.yml, blog | 0 |
| vitest, landed agent-tools, patch not applied: 38 files, 1056 passed, 21 skipped | 0 |
| vitest, landed agent-tools, patch applied: 38 files, 1056 passed, 21 skipped | 0 |
| vitest, this PR branch on current main (clean clone): 38 files, 1056 passed, 21 skipped | 0 |

New test test/s3e-trigger-contains.test.js: raw body matches, tidy relay body matches, unrelated comments and a grant on a plain issue do not;
the old startsWith filter is shown to miss the tidy body.
