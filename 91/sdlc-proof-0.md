# JAM-359 REQ-PROOF-8: proof layout enforced by tools (agent-tools PR C)

DEMO-ONLY: all records are in-memory fixtures; no production enrollment, no live CI replay and no live `gh pr-artifact` call is claimed.

## Real exit codes (this worktree, Node v23.11.0)

| Run | Exit | Result |
| --- | --- | --- |
| New/changed tests against unmodified main (red) | 1 | 4 files failed, 37 failed / 33 passed (70) |
| Same 4 test files on this branch (green) | 0 | 4 passed, 112 tests |
| `npm test` full suite | 0 | 56 files passed; 1528 passed, 73 expected-fail, 2 skipped |

Red files: test/proof-layout.test.js, test/proof-layout-patch.test.js, test/proof-run.test.js, test/publish-pr-artifacts.test.js.

## Sample generated artifact (demo fixture record, unsigned, rendered by `renderProofArtifact`)

    # REQ-PROOF-8: Demo fixture: generated artifact has all seven parts
    
    **PASS**
    
    ## What this tries to prove
    
    The proof layout is enforced by tools, never by convention.
    
    ## Evidence
    
    1. 42 layout tests passed, exit 0.
    
    ## Why this proves it
    
    The renderer is the only producer of the layout and tests check every part.
    
    Does NOT cover: Real CI replay and production enrollment (demo-only).
    
    ## Result
    
    **PASS** (recorded exit 0, status PASS)
    
    - exitCode: expected 0, actual 0 (match)
    
    ## Where to check
    
    | What | Where |
    | --- | --- |
    | Source at head SHA | [src/lib/proof-layout.js L150-L200](https://github.com/JamesMillerBlog/agent-tools/blob/ff3c362c42a01808f2477a3eddbca550cc0c03fb/src/lib/proof-layout.js#L150-L200) |
    | CI replay | PENDING: not yet replayed by trusted CI; the recorded verdict above is not a gate PASS |
    | Signed record | [record](https://github.com/JamesMillerBlog/agent-tools/blob/cccccccccccccccccccccccccccccccccccccccc/0/demo.json) |
    | Head SHA | `ff3c362c42a01808f2477a3eddbca550cc0c03fb` |
    | Recorded at | 2026-12-21T17:00:00.000Z |
    | Record digest (sha256) | `a613be825f1b19d08f93dcfda3a70f330494a69bf3961acbd43e38a428d3cc3c` |
    
    ## Reproduce
    
    ```
    npx vitest run test/proof-layout.test.js
    ```
    
    ### PR Artifacts
    
    One generated artifact per requirement is in the PR Artifacts tab, named `<REQ-ID> <short title>`.
    
    | ID | Verdict | Link |
    | --- | --- | --- |
    | REQ-PROOF-8 | PASS | missing |
    

## Not verified

- `gh pr-artifact delete` (stale legacy artifact removal) is best effort; the extension is not installed here.
- Gate patch tested against a scratch copy of src/ with injected record download; not run in real CI.
