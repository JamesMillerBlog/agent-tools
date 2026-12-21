# JAM-359 proof-spec stage — actual execution evidence

Source tested: f38bf93 (full SHA resolvable from this branch), committed acceptance tests and design only.
Image: ghcr.io/jamesmillerblog/agent-tools/sdlc@sha256:a3b02e689dc80495fd54b374eb7c20cafafa1fc18c33b068258ed3f60b4f31fe
Runtime: Node v22.19.0; image architecture arm64.
Transfer: `git archive HEAD` streamed to `docker run --rm -i --workdir /tmp/repo IMAGE sh -c ...`; no mounts, host credentials, secret paths or model calls.
Local complete captured outer log: /tmp/proof-proofs-spec-tests.log.

## Exact commands and observed exit codes

Inside fresh image after archive extraction:

```sh
npm ci --ignore-scripts
# exit 0
npm test -- test/proof-run.test.js test/proof-gate.test.js
# exit 0: 2 files passed; 2 passing controls; 34 expected failures; 36 cases total
SDLC_SPEC_RED=1 npm test -- test/proof-run.test.js test/proof-gate.test.js
# exit 1: 34 failed; 2 passed; 2 files failed (intentional ordinary RED)
npm test
# exit 1: 5 failed files, 34 passed files, 1 skipped file
# 7 failed tests, 1019 passed, 34 expected failures, 57 skipped (1117 total)
```

Outer test pipeline exit: 1, because full regression run failed. Full regression is NOT green.
`git diff --cached --check` before f38bf93: exit 0.
LSP: missing host Vitest types plus inferred-fixture warnings; no claim of authoritative typecheck.

## REQ-PROOF-1 — one proof per requirement, no catch-all

Plain requirement: each declared requirement gets exactly one independently identified record.
SPEC PASS: acceptance suite executes; desired behavior remains RED, not implemented.
How: focused command exit 0 under explicit expected-red accounting; ordinary RED command exit 1.
Cases require distinct paths/records for two REQs, reject ALL/wildcards/comma lists/repeated
--req/undeclared IDs, fail duplicate and missing gate coverage.
Expected: `proof run` records one check per ID; actual: existing command rejects unsupported
`run` with exact `usage: sdlc proof verify containment [--json]`, exit 2 before runner/signing I/O.
Passing current-boundary control asserts that exact reason, not missing imports or infrastructure.

## REQ-PROOF-2 — requirement, result, exact how, artifacts table

Plain requirement: explain requirement and concrete outcome, expected versus actual, per-REQ artifacts.
SPEC PASS: expected-red rendering assertion exists; implementation FAIL/missing.
How: focused exit 0 / ordinary RED exit 1 as above. Renderer receives two proposed structured
records; expected `### PR Artifacts`, per-ID entries, PASS claim, exact argv, expected/actual
exit and requirement/proof/PASS-FAIL/how table. Current renderer only emits legacy Proofs URLs.
This evidence document is supplementary spec-stage evidence, not a signed product proof.

## REQ-PROOF-3 — machine-made signed JSON, bounded private output

Plain requirement: real command result and assertions are recorded and edits rejected by verification.
SPEC PASS: expected-red acceptance contract defined; machine recorder not implemented.
How: focused exit 0 / ordinary RED exit 1. Tests specify exact command, exit, output and assertions;
nonzero exit, wrong output, signals, privacy refusal, unavailable signer and overflow; valid-signature
round trip followed by claim/head/output edits and unsigned-record rejection.
Actual RED stops at unsupported `proof run`, exit 2, rather than asserting existing tamper detection.
Only synthetic memory-only signing fixtures used. No real key or token read or printed.
Design states signature integrity alone cannot stop agent re-signing with accessible key; mandatory
isolated CI replay remains authority, isolated signer is stronger follow-up trust boundary.

## REQ-PROOF-4 — deterministic replay in pinned image, fail closed

Plain requirement: CI replays each requirement on exact PR head and approved image.
SPEC PASS: desired replay/coverage assertions expected-red; replay gate not implemented.
How: focused exit 0 / ordinary RED exit 1. Tests demand verifier and replay invocation for each
record, exact head/image binding, reject unsigned/stale/duplicate/missing proofs, reject changed
stdout despite exit zero. Passing control proves current gate can return exit 0 with REQs and no
proofs, while all unrelated fixture prerequisites pass. No hidden prerequisite failure masks gap.

## REQ-PROOF-5 — only main CI data can support baseline exception

Plain requirement: agent prose is never sufficient to excuse failed test.
SPEC PASS: explicit expected-red main-evidence cases; resolver not implemented.
How: focused exit 0 / ordinary RED exit 1. Prose-only failure rejected; trusted matching main CI
run classification shown separately; untrusted/wrong test/repo/image/branch/command/successful-main
evidence rejected. Confirmed baseline never converts FAIL requirement proof to PASS.
Full regression failure in this run is NOT excused: no trusted main CI evidence collected.

## Publication attempt audit

First recipe publication attempt exited 1 before PR open: temporary orchestration script expected
raw recipe receipt although `--json` returns `{data: ...}` envelope; error `Invalid recipe receipt`.
No remote PR write occurred in that attempt. Recipe cleanup ran. Temporary orchestration was
corrected to unwrap receipt, without changing repository code. One corrected attempt permitted;
second failure requires stop/report rather than further retries.

## Real regression failure and remaining work

Full suite exited 1. Captured tail shows existing `test/mergefix-grant-valid.test.js` failures:

```
Command failed: git apply /tmp/repo/patches/mergefix/grant-valid-completed-only.patch
error: patch failed: bin/grant-valid.mjs:111
error: bin/grant-valid.mjs: patch does not apply
```

The outer log retained full focused output, last 90 lines of ordinary RED, and last 40 lines of
full regression output; full per-test regression output was in removed disposable container.
Therefore not every failing file/test is enumerated here. No baseline exemption or merge-readiness
claim. Protected implementation/workflow/grant files remain untouched. Coordinator must resolve
regression gate status separately; do not weaken checks. Build, secure replay sandbox, authoritative
requirement enrollment, main evidence retrieval, signer isolation and admin image/workflow rollout
remain future work. This PR must not implement or merge feature.
