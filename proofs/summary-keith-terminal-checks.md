# Keith terminal checks: real exit-code evidence

## Claim and scope

REQ-KEITH-04 transport acceptance passes; the complete operator-configured requirement
is **not proven in production**. **No production enrollment exists yet.** Signed proof
uses only coordinator-approved ephemeral `demoOnly: true` context. CI replay is PENDING.
No locked paths or recipe enrollment behavior changed.

Implementation source: `43d04681293991a0ec64b02b893c9cbf1cf9c2b3`.
Detailed evidence: `proofs/jam-358-keith-terminal-checks.md`.

## Commands and actual exits

| Command | Exit | Observed result |
| --- | ---: | --- |
| Acceptance tests before implementation: `node_modules/.bin/vitest run test/keith-computer-lib.test.js` | 1 | Expected red: 5 failed, 20 passed |
| `npm test` | 0 | 7 Node acceptance tests passed; 54 Vitest files, 1449 passed, 73 expected failures, 2 skipped |
| Recipe container `npm ci --ignore-scripts` | 0 | Installed without lifecycle scripts |
| `node bin/sdlc proof run --req REQ-KEITH-04 --claim 'Demo-only injected acceptance tests verify supervised Keith check transport and fail-closed results; no production enrollment exists.' -- node node_modules/vitest/vitest.mjs run test/keith-computer-lib.test.js test/keith-computer-spec.test.js test/keith-observer-context.test.js` | 0 | Real child exit 0; 104 tests passed; signed demo-only result PASS, replay PENDING |

Injected tests cover explicit environment/worktree routing, create/send/close, JSON
retrieval from unique files, timeout FAIL and bounded polling, cleanup on failures,
nonzero/absent runner exit handling, process exit handling, correlation separation and
explicit Docker fallback. Existing probe/mount/credential/rollback tests passed.

## Live read-only terminal observations

Host adapter invoked the existing runner through paired Orca terminals, not Docker exec.
Each check created with `--environment keith-computer`,
`--worktree path:/work/agent-tools`, `--keep-open`; sent with `--enter`; retrieved its
JSON/exit files; closed its exact handle; removed its files. Enclosing command exit: **0**.

| Check | Exit | Verified | Correlation |
| --- | ---: | --- | --- |
| `mail-inbox` | 0 | true | `terminal-live-1797861939039` |
| `only-app-token` | 0 | true | `terminal-live-1797861941697` |
| `vault-read` | 0 | true | `terminal-live-1797861951537` |

Follow-up terminal listing: exit **0**, `ok: true`, **0** remaining `keith-check` terminals.
Only metadata was returned; no credential values or vault content was logged.
Mutating checks, worker dispatch, host rollback and complete configured matrix were not
run live. Docker fallback intentionally lacks Orca runtime context and is never automatic.

## Artifact compatibility

Historical demo-only JSON record for source head
`3db92bd8d53c6944d9755a184ae96cb4608df638` is retained at its immutable proof-branch URL
linked in the detailed evidence. It is not proof for later heads.
`gh pr-artifact` accepts media attachments, not JSON; current PR attachments therefore
contain this Markdown summary only, which the publisher inlines into its report body.
