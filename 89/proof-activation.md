# JAM-359 ready-to-land activation bundle — DEMO-ONLY Artifacts

Head: 96b46a7b741901cf04ca9f240ad3515d62af192b.
Reviewed main/source: eca277cda433653868f028218bb609a4ea385df5 (merged PR 83).
Actual supplied image: sha256:483ffb2ebe23d5a09dac74db8efd7a61ff747d25042e4826bb3f947fc91697da.
Image builder reports multi-arch publication, verify-published and smoke success; this worker does not independently claim registry or runtime rollout proof.

## Real commands and exit codes

- `npm ci --offline --ignore-scripts`: exit 0.
- Tests first, before bundle implementation: `npx --no-install vitest run test/proofs-activation.test.js`: exit 1 (expected RED, missing bundle).
- First GREEN attempt: same command, exit 1 (10 failed / 1 passed). macOS /tmp realpath CLI guard prevented execution; fixed.
- Second GREEN attempt: same command, exit 1 (1 failed / 10 passed). Pin count guard correctly refused broad matching that included enrollment snapshots; no bundle writes. Stopped and escalated at two failures.
- Coordinator explicitly authorized one diagnosed pin fix. Narrowed to exact workflow/image.lock pin lines; same unit command exit 0 (11 passed). Enrollment snapshots remain unchanged during fill and re-pin.
- `git apply --check patches/proofs-activation/gate.patch` before fill: exit 0.
- First scratch full-suite dry run: `node patches/proofs-activation/verify-bundle.mjs --dry-run --keep`: exit 1. Patch application and fill exited 0; full Vitest had 1480 passed, 43 expected failures, 2 skipped, 3 failures. Shared image.lock consumers in grant workflows and desired-state fixtures retained old pins. Fixed atomically inside bundle, preserving assertions. A zero-context patch-generation check exited 1; regenerated normal context hunks, check exit 0.
- `node patches/proofs-activation/verify-bundle.mjs --digest sha256:483ffb2ebe23d5a09dac74db8efd7a61ff747d25042e4826bb3f947fc91697da --keep`: exit 0. Clone/checkout, pre-fill check, fill, filled check, and apply each exit 0. `npx vitest run` in LANDED scratch: exit 0, 56 files passed, 1483 passed, 43 expected failures, 2 skipped.
- `node patches/proofs-activation/fill-digest.mjs sha256:483ffb2ebe23d5a09dac74db8efd7a61ff747d25042e4826bb3f947fc91697da`: exit 0; gate.patch 11 pins, gate.yml.txt 2 pins, bundled image.lock 1 pin.
- `git apply --check patches/proofs-activation/gate.patch` after real fill: exit 0.
- Final focused `npx --no-install vitest run test/proofs-activation.test.js`: exit 0, 11 passed; exercises unresolved-token and filled input, idempotence, re-pin, malformed/placeholder refusal, unchanged enrollment snapshots, production loader, verbatim main sources and snapshot tamper refusal.
- Submitted source-tree `npx --no-install vitest run`: exit 0, 55 files passed, 1451 passed, 73 expected failures, 2 skipped. Final token-input extension was separately rerun in focused suite above.
- Focused check wrapper first attempts for fill/enrollment: exit 1 because Vitest prints a reporter notice before stdout JSON; fixed to use isolated JSON report files. Both focused commands then exit 0 with deterministic PASS output; focused bundle application command exits 0.
- `git diff --check` and staged diff check: exit 0.
- Primary LSP on scripts/unit test: zero errors; session lens error check: zero errors, stale files explicitly noted by tool.
- Recipe container create using supplied real image: exit 0. Approved DEMO-ONLY context provisioning: exit 0. No keys or tokens manually read or printed.

## Authority and limits

Enrollment contains full verbatim REQ-PROOF-1..7 paragraphs and REQ-KEITH-01..05 sections from immutable main, with real canonical snapshot digests. Live protected paths are untouched; all activation changes live under patches/proofs-activation. No merge, deployment, worker cutover or production activation occurred.

REQ-PROOF-7 file-scope enforcement is still unimplemented and explicitly expected-red; command-prefix policy is not a substitute. Enrolling it preserves coverage obligations rather than pretending it passed. Existing agent-readable signer is not isolated machine-only authority. Demo recordings must have demoOnly=true; production gate rejects them. A recording PASS with replay PENDING is not trusted replay success.

Docs-only policy: root Markdown or docs/**/*.md only, nonempty regular-file diff, no code/workflow/test/config, trusted rename/mode inspection. This code/test PR is not exempt.

## Admin commands (Patricia only, after human merges inert bundle PR)

```sh
npm ci --offline --ignore-scripts
node patches/proofs-activation/verify-bundle.mjs --base main --digest sha256:483ffb2ebe23d5a09dac74db8efd7a61ff747d25042e4826bb3f947fc91697da
node patches/proofs-activation/fill-digest.mjs sha256:483ffb2ebe23d5a09dac74db8efd7a61ff747d25042e4826bb3f947fc91697da
git apply --check patches/proofs-activation/gate.patch
git apply patches/proofs-activation/gate.patch
npx vitest run
git diff --check
git diff --stat
```

Only after all exit zero, review, commit and push the activated files together through separately authorized admin procedure. Do not apply legacy patches/proofs/gate.patch too. James host-worker hold remains active.

## Actual machine recordings

Initial shell harness: exit 2 (pair argument was not split by shell; no valid requirement recorded). Corrected explicit argv harness then completed all three recorder commands with exit 0:

- `sdlc --json proof run --req REQ-ACTIVATION-01 --claim <DEMO-ONLY claim> -- node patches/proofs-activation/check.mjs fill`: exit 0, PASS, demoOnly=true, replay=PENDING.
- `sdlc --json proof run --req REQ-ACTIVATION-02 --claim <DEMO-ONLY claim> -- node patches/proofs-activation/check.mjs enrollment`: exit 0, PASS, demoOnly=true, replay=PENDING.
- `sdlc --json proof run --req REQ-ACTIVATION-03 --claim <DEMO-ONLY claim> -- node patches/proofs-activation/check.mjs bundle`: exit 0, PASS, demoOnly=true, replay=PENDING.

All three bind head 96b46a7b741901cf04ca9f240ad3515d62af192b and the supplied real image. Bundle-apply focused check uses a dummy valid-shaped digest solely in disposable scratch; full landed suite with real digest is proven separately above. No claim of production enrollment or trusted replay.
