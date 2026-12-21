# JAM-359 proof-spec stage — actual execution evidence

Source tested: ed2a2c3be257005a9b9ca17262507f2dcaed02f3 (adds REQ-PROOF-6 to 6fceb46), committed
acceptance tests and design only. Earlier REQ-1..5 evidence below was first taken at f38bf93.
Image: ghcr.io/jamesmillerblog/agent-tools/sdlc@sha256:a3b02e689dc80495fd54b374eb7c20cafafa1fc18c33b068258ed3f60b4f31fe
Runtime: Node v22.19.0; image architecture arm64.
Transfer: `git archive HEAD` streamed to `docker run --rm -i --workdir /tmp/repo IMAGE sh -c ...`; no mounts, host credentials, secret paths or model calls.
Captured log of the ed2a2c3 run: /tmp/proof-req6-rerun.log (local only).

## Exact commands and observed exit codes (ed2a2c3, in image)

```sh
npm ci --ignore-scripts
# INSTALL_EXIT=0
npm test -- test/proof-gate.test.js test/proof-run.test.js
# FOCUSED_EXIT=0: 2 files passed; 2 passing controls + 47 expected failures (49 cases)
SDLC_SPEC_RED=1 npm test -- test/proof-gate.test.js -t REQ-PROOF-6
# REQ6_RAW_RED_EXIT=1: 13 failed, 19 skipped (ordinary RED, expected)
npm test
# FULL_EXIT=0: 40 files passed, 1 skipped; 1094 passed, 47 expected fail, 21 skipped
```

Full suite is green at ed2a2c3 (the mergefix failures seen at f38bf93 no longer occur on this base).

## REQ-PROOF-6 — missing proof entries or "None supplied" fail unless strictly docs-only

Plain requirement: gate must FAIL when managed SDLC block has `Proofs: - None supplied` or no
entry for a required REQ, unless trusted changed-path inspection proves docs-only diff.
SPEC PASS: 13 expected-red cases exist (7 named + 6 table rows) and fail for the right reason.
How: focused command exit 0 under it.fails accounting; raw SDLC_SPEC_RED=1 run exit 1.
Actual RED reason: current gate returns exitCode 0 and no `proofs-required` check
(`expected +0 to be 1`; checks lack `proofs-required`). Cases: no proofs on code diff -> fail;
listed verified proofs -> pass; docs-only, no entry -> skip(docs-only); docs-only plus one code
file -> fail; literal None supplied with docs-only diff -> skip; one REQ listed cannot hide another;
unlisted record cannot bypass None supplied; docs/check.js, test/README.md,
.github/workflows/README.md, package.json, empty diff, docs/../src/check.md -> never exempt.
Docs-only rule (docs/proofs-design.md): nonempty trusted diff, every path `.md` at repo root or
under docs/, no code/workflow/test/config, symlink/gitlink/mode/rename checked, fail closed.
Motivating observation (PRs 62 and 67 had None supplied with green sdlc / gate) came from task
text and was not re-verified here. Gate not implemented; spec only.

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

Corrected publication completed with exit 0 via recipe-container App identity:
PR https://github.com/JamesMillerBlog/agent-tools/pull/70, source head
f38bf93fe699bbe198b6f4f06c673869f8159f70; `sdlc pr open` attested true,
then explicit `sdlc pr attest 70 --json` attested true at the same head.
Attached pre-publication snapshot:
https://github.com/JamesMillerBlog/agent-tools/blob/4c220235c23373144fba0fc3851373907b9c7f9d/70/proof-proofs-spec.md
Local file adds this publication receipt after snapshot upload; it is not the uploaded byte snapshot.
Read-only PR verification shows App author, only three allowed added files, BLOCKED while CI
is pending. `gh_pr checks` observed test, artifact publish and sdlc gate pending; no green claim.

## Earlier regression failure (at f38bf93; superseded)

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
