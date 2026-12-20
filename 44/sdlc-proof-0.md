# CP5 (JAM-355) proof record
Real exit codes only. A, B, C only take effect live after image rebuild + admin bump of image.lock and gate.yml pin; until then "host-made PR fails gate" is proven by local fixture tests.

## A. Requires gate (PR #38)
- `npm test` on branch jam-355/requires-gate: exit 0 (573 passed)
- `bin/push-from-container.sh jam-355/requires-gate`: exit 0 -> https://github.com/JamesMillerBlog/agent-tools/pull/38
- `bin/pr-ready.sh JamesMillerBlog/agent-tools 38`: exit 0 {"ready":true,"reasons":[]}; checks test/sdlc gate/smoke amd64+arm64/GitGuardian SUCCESS; mergeStateStatus BLOCKED only by pending human grant (by design)
- Acceptance (test/requires.test.js, in `npm test` exit 0): PR declaring `sdlc:requires containment-proof` fails when proof missing, mismatched with image.lock, or layer fails; passes when proof matches; unknown name fails closed.

## C. Protected-path gate (trusted base)
- `npm test` on jam-355/protected-path-gate: exit 0 (546 passed). Acceptance in test/ci.test.js: PR touching .github/workflows/** fails `protected-changes`; PR editing the list itself cannot unprotect (base list used); rename away from protected path flagged; missing/empty/invalid list at base fails closed; glob unit cases; admin patch `git apply --check` passes (exit 0).

## B. Container attestation (branch jam-355/attestation, stacked on C)
- `npm test`: exit 0 (573 passed). Acceptance in test/ci.test.js "attestation in the gate": container-made App PR passes; host-made PR (author JamesMillerBlog, no attestation) fails; literal v1 marker only fails; attestation for another head fails; cert from untrusted CA fails; cert for another repo fails; expired cert fails vs PR updated_at; tampered signature fails; missing anchor fails closed.
- test/attest.test.js: CA init stores PEM via stdin only, no private key printed, cert chain verifies, no private key crosses host/container, renew path, no-CA => not issued.
- test/pr.test.js: open embeds attestation for pushed HEAD; `pr attest` replaces stale block, refuses when local HEAD != PR head; real gitleaks/denylist scan accepts the block.
- KEYGEN_SCRIPT executed locally: produced 60-char public key, key file mode 0600 (exit 0).

## D. Token refresh (branch jam-355/token-refresh)
- `npm test`: exit 0 (537 passed): watcher timing (refresh ~every 50 min over 4 h, never lapses), retry, give-up after 5 failures with no error text logged, stops when container gone, create spawns watcher without host GH credentials, `refresh-token --watch` writes token only via docker stdin; gh shim reads tmpfs token per call.
- LIVE (/tmp/cp5-live-refresh.sh, real container, real mint, no token printed):
  create_exit=0; refresh1_exit=0; refresh2_exit=0; token_expires_at first=2026-12-20T09:16:38Z second=2026-12-20T09:16:42Z advanced=yes;
  `git ls-remote origin HEAD` inside container after refresh: exit 0; /run/sdlc/token mode 600 owner agent (exit 0); destroy_exit=0. The detached watcher that create started exited by itself within ~20 s of destroy (state file gone).
- Not live-proven: a real 50-minute wait across the 1 h expiry (timing proven by fake-clock tests only).

## E. PR artifacts (branch jam-355/pr-artifacts)
- `gh pr-artifact --help` on the host: exit 1 `unknown command` (extension not installed; it is `github/gh-pr-artifact`, public preview per GitHub docs).
- LIVE probe (/tmp/cp5-live-artifact.sh, container, App token, no token printed): list 200; `PUT /repos/.../pulls/43/artifacts/sdlc-proofs` with `commit_oid` = PR head -> 201; then deleted (204) so no probe artifact is left.
- `npm test`: see below. test/publish-pr-artifacts.test.js: publishes with --commit <head> and --attach; HTML/SVG/unsafe names/symlinks/empty skipped; invalid URL or sha exit 2; publish failure exit 1 with no content echoed; workflow patch is valid YAML, head-bound, same-repo only, no `${{ }}` inside run blocks.
- NOT proven live: the CI workflow (needs admin to land patches/cp5/pr-artifacts.yml.txt; GITHUB_TOKEN permission untested).
- E npm test: exit 0 (540 passed)
