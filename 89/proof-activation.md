# JAM-359 activation bundle proof (head 985bf03, base df4f750)

DEMO-ONLY recordings; CI replay PENDING; none of this is production-trusted or a gate PASS.
Exit codes below were observed in this session; anything not listed is not proven.

| Check | Command | Exit |
| --- | --- | --- |
| New activation tests RED (before layout stacking, tests from head against 2871713 bundle) | npx vitest run test/proofs-activation.test.js | 1 (2 failed, 11 passed) at prior head; workflow-env tests also red exit 1 with the patch file absent |
| Same tests GREEN at head | npx vitest run test/proofs-activation.test.js | 0 (14 passed) |
| Bundle verify with real digest sha256:483ffb2e... (scratch main + gate.patch + layout.patch, full suite) | node patches/proofs-activation/verify-bundle.mjs --base HEAD --digest <real> | 0 (61 files, 1610 passed, 43 expected fail, 2 skipped) |
| Worktree full suite | npx vitest run | 0 (59 files, 1576 passed, 73 expected fail, 2 skipped) |
| REQ-ACTIVATION-01 recording (recipe container, DEMO-ONLY) | sdlc proof run ... check.mjs fill | 0 |
| REQ-ACTIVATION-02 recording | sdlc proof run ... check.mjs enrollment | 0 |
| REQ-ACTIVATION-03 recording | sdlc proof run ... check.mjs bundle | 0 |

Not proven: image 483ffb2 contents/publication; layout.patch against an image containing PR 91 code (image predates it);
REQ-PROOF-7 and REQ-PROOF-8 enrollment; trusted replay URL (unset); PR 93 scope patch landed (only checked to apply, git apply --check).
