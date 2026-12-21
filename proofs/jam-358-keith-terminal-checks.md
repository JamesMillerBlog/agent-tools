# JAM-358: supervised Keith check transport

Date: 2026-12-21. Implementation commit: `43d04681293991a0ec64b02b893c9cbf1cf9c2b3`.

## Requirement and claim

REQ-KEITH-04: execute container checks through an Orca terminal in the paired
`keith-computer` environment, as the supervised user; retain correlation, structured
results, bounded waiting, cleanup, and an explicit Docker diagnostic fallback.

PASS for injected transport acceptance and the three live read-only checks below.
This does **not** prove every configured Keith workflow or REQ-KEITH-04 in production.

## Real command results

| Command / observation | Exit | Result |
| --- | ---: | --- |
| Acceptance tests before implementation: `node_modules/.bin/vitest run test/keith-computer-lib.test.js` | 1 | Expected red: 5 failed, 20 passed; terminal executor not yet implemented |
| `npm test` on implementation | 0 | Node acceptance: 7 passed; Vitest: 54 files, 1449 passed, 73 expected failures, 2 skipped |
| Recipe container `npm ci --ignore-scripts` | 0 | Dependencies installed without lifecycle scripts |
| `node bin/sdlc proof run --req REQ-KEITH-04 --claim 'Demo-only injected acceptance tests verify supervised Keith check transport and fail-closed results; no production enrollment exists.' -- node node_modules/vitest/vitest.mjs run test/keith-computer-lib.test.js test/keith-computer-spec.test.js test/keith-observer-context.test.js` | 0 | Signed **demo-only** record; actual child exit 0, 104 tests passed |
| `git diff --check` | 0 | No whitespace errors |

The signed demo record was produced inside an isolated recipe container using the pinned
image `sha256:a3b02e689dc80495fd54b374eb7c20cafafa1fc18c33b068258ed3f60b4f31fe`.
The initial implementation record ID was
`a3088a49fa840f75f54ea2f1c755918ee472acef5261d7f5b789d3c0cfab9472`.
The signed demo record for historical head `3db92bd8d53c6944d9755a184ae96cb4608df638`
is preserved at [its immutable proof-branch URL](https://github.com/JamesMillerBlog/agent-tools/blob/7aafa81945142f861b097c900804d4067cc189c7/88/e9ccf948a5e773eb0f0c370e0885cfd285f5636847bc7ad1cbde78aa0e1764dc.json).
It is historical evidence, not a signed claim about subsequent heads. Current PR
attachments are Markdown-only: `gh pr-artifact` rejects JSON attachments, so
`proofs/summary-keith-terminal-checks.md` supplies inlined evidence instead.

**No production enrollment exists yet.** Coordinator explicitly approved only an
existing `demoOnly: true` ephemeral context in `/run/sdlc/proof-context.json` for this
demo. No enrollment policy, recipe provisioning behavior, locked path, key or token was
modified. CI replay remains **PENDING**, not PASS. The demo record is not production proof.

## Live terminal evidence

Executed the committed host adapter `defaultExecute()` and existing `commandFor()` for
`mail-inbox`, `only-app-token`, and `vault-read`, targeting
`orca-mac-docker-keith-computer`. The surrounding Node command exited **0**. Each adapter
created its own terminal using explicit `--environment keith-computer`,
`--worktree path:/work/agent-tools`, and `--keep-open`; submitted the existing runner via
`terminal send --enter`; read per-run JSON/exit files; then closed the exact handle.
No bot configuration or mounted vault file was changed.

| Existing runner check | Reported exit | Verified | Run correlation ID |
| --- | ---: | --- | --- |
| `mail-inbox` | 0 | true | `terminal-live-1797861939039` |
| `only-app-token` | 0 | true | `terminal-live-1797861941697` |
| `vault-read` | 0 | true | `terminal-live-1797861951537` |

`mail-inbox` evidence reported `command: orca`, `matched: true`; the Orca subprocess
succeeded under supervised runtime context. `only-app-token` verified the existing
UID/auth-boundary assertions and returned only token-path metadata, never token contents.
`vault-read` returned only mount/readability metadata, never vault content.
A subsequent explicit-environment/workspace terminal listing exited **0**, returned
`ok: true`, and showed **0 remaining `keith-check` terminals**.

## Fail-closed acceptance and limits

Injected tests exercise explicit environment/worktree routing on create/send/close,
JSON-file parsing, correlation IDs, bounded missing-exit polling, terminal closure on
submission/JSON errors, preservation of nonzero or absent runner exits, nonzero process
exits, explicit Docker fallback, and separation of run correlation from Patricia reply
correlation. Existing credential/mount/probe/rollback suites remain green.

Not exercised live: Patricia roundtrip, item writes/comments, contained-worker dispatch,
vault write refusal, host rollback, timeout failure, or the complete operator-configured
check matrix. Those may mutate bot state or require additional configuration. A live
read-only subset is not proof that all checks pass. Docker fallback intentionally lacks
Orca runtime context; it is diagnostic only, never automatic. Pairing/workspace setup and
transport availability remain operational prerequisites.
