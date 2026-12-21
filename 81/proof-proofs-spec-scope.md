# JAM-359 REQ-PROOF-7 (pre-declared change scope) — spec-stage evidence

Source tested: 8a437e3 (branch JamesMillerBlog/JAM-359-proofs-spec-scope, rebased onto origin/main d7181b6 after PR 70 merged; replaces earlier 2a46d07).
Image: ghcr.io/jamesmillerblog/agent-tools/sdlc@sha256:a3b02e689dc80495fd54b374eb7c20cafafa1fc18c33b068258ed3f60b4f31fe, Node v22.19.0, arm64. `git archive HEAD` streamed in; no mounts or credentials.

## Observed exit codes
```
npm ci --ignore-scripts                                  # INSTALL_EXIT=0
npm test -- test/proof-gate.test.js test/proof-run.test.js   # FOCUSED_EXIT=0: 2 controls, 77 expected fail (79)
SDLC_SPEC_RED=1 npm test -- test/proof-gate.test.js -t REQ-PROOF-7   # exit 1: 30 failed, 32 skipped (ordinary RED)
npm test                                                 # FULL_EXIT=1: 1 failed, 1212 passed, 148 expected fail, 21 skipped
```
Full-suite failure: test/ci.test.js > admin protected-paths patch (JAM-355) > applies cleanly to the current list and yields a valid list. This is the known red test on main until PR 80 lands; untouched here, not caused by these docs/test additions, and not excused by trusted main CI evidence. Full suite is NOT claimed green.

## REQ-PROOF-7 status
SPEC PASS: 30 expected-red cases (18 test bodies incl. table rows) fail for the right reason: current gate exits 0 and emits no `scope` check (`expected +0 to be 1`, `expected undefined to match object`). Covered: all in scope pass with summary line; one file outside fails; scope in PR head ignored; PR widening base scope fails; rename (both paths); deletion; mode change; symlink/gitlink refused; `..`/absolute/backslash paths refused; invalid scope entries (`**`, `src/*.js`, empty, `/`, `..`); case sensitivity and prefix boundary; no scope fails closed; docs-only exemption with/without declared scope; unreadable diff/scope; mid-work scope update; ticket mismatch; failing summary cap. Enforcement not implemented; needs admin gate change (see docs/proofs-design.md REQ-PROOF-7).
