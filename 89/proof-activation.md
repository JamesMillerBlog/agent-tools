# JAM-359 activation bundle proof (head 19fdf63, base 0b1b616)

DEMO-ONLY recordings; CI replay PENDING; none of this is production-trusted or a gate PASS.
Exit codes below were observed in this session; anything not listed is not proven.

| Check | Command | Exit |
| --- | --- | --- |
| Activation tests RED (new tests against previous bundle with workflow-env.patch still present) | npx vitest run test/proofs-activation.test.js | 1 (2 failed, 12 passed) |
| Same tests GREEN at head | npx vitest run test/proofs-activation.test.js | 0 (14 passed) |
| Bundle verify, digest sha256:f6f881dd... (scratch main + gate.patch + layout.patch + proofs-scope/gate.patch, full suite) | node patches/proofs-activation/verify-bundle.mjs --base HEAD --digest <digest> | 0 (63 files, 1696 passed, 13 expected fail, 2 skipped) |
| Worktree full suite | npx vitest run | 0 (61 files, 1632 passed, 73 expected fail, 2 skipped) |
| REQ-ACTIVATION-01/02/03 recordings (recipe container, DEMO-ONLY) | sdlc proof run ... check.mjs fill / enrollment / bundle | 0 / 0 / 0 |

Not proven: image contents or registry publication (image builder's evidence); trusted replay URL (unset); REQ-PROOF-8 enrollment (absent);
REQ-PROOF-7 enforcement active (patch applies and passes tests only; not landed).
