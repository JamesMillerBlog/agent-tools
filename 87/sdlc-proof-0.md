# JAM-358: supervised observer context proof

## Change

Run the capability observer through a terminal on the paired computer, as a child
of the supervised runtime, instead of starting that observer with Docker exec.
Reuse an extracted shared helper for the existing lifecycle containment proof.
Register the existing bot-home mount as a folder workspace only when absent.
No capability checks are weakened: nonzero effective or bounding sets still fail
with `CREDENTIAL_BOUNDARY`. Root-side filesystem and stdin scans remain unchanged.

## Verification

| Command or check | Actual result |
| --- | --- |
| `npm ci` | Exit 0; 37 packages installed. npm reported one moderate audit finding and engine warnings; dependencies were not changed. |
| `npx vitest run test/keith-observer-context.test.js` before implementation, with the legacy runner explicitly mocked | Exit 1; 11 tests failed, expected red. |
| `npx vitest run test/keith-observer-context.test.js` after implementation | Exit 0; 11 tests passed. |
| `npm test` | Exit 0; Node acceptance 7/7 passed; Vitest 51 files passed, 1350 passed, 90 expected failures, 2 skipped (1442 total). Expected failures and skips are not new live acceptance evidence. |
| `git diff --check` | Exit 0. |
| Primary LSP diagnostics on the three changed modules and regression test | Four files checked; zero diagnostics. Tool result, not a shell exit code. |
| Session diagnostic error scan | No blocking errors; a pre-existing intentional JSON-input rejection was marked false positive. Tool result, not a shell exit code. |

Regression coverage uses injected runners only: supervised terminal invocation,
empty capability sets passing, either nonzero set failing, workspace reuse,
terminal closure on success and failure, bounded missing-exit polling, malformed
exit/output rejection, closure failure, and unchanged root-side scans with stdin
used for piped metadata. Temporary metadata-file cleanup is attempted even when
terminal closure fails.

Environment: host Node v23.11.0, npm 10.9.2, Vitest 5.1.2. Host Node is outside
this repository's declared `>=22.12 <23` range; passing host tests do not establish
Node 22 interoperability. Required CI checks must still be inspected separately.

## Evidence boundary and lapse

Initial unguarded regression execution, including automatic file-write test
analysis, reached the legacy default collector before injected-runner support
existed and spawned live Docker exec observer commands. Those test processes were
terminated; their final exit codes and observation results were not captured.
This was an execution-boundary lapse, not valid acceptance evidence. No container
was created for that attempt. The regression file now explicitly mocks the legacy
default process runner before tests run, so both the recorded expected-red and
green runs cannot reach host Docker or Orca tools through that runner.

## Not proven and operator actions

Live probe execution, actual capability inheritance, live folder registration and
reuse, and live terminal cleanup are NOT PROVEN here: no successful live result or
exit code is available. The operator owns these checks on the existing paired
computer. No live acceptance is claimed from fixtures or from the aborted attempt.
Publication through the approved wrapper may use its authorized transient recipe
container; that is not live target-computer acceptance.

## Risks

Paired Orca must support folder workspace registration and terminal creation by
path. Probe failure is closed if registration, observation, JSON parsing, or
cleanup fails. The shared terminal helper also serves existing lifecycle proofs,
so operator acceptance should confirm that path when next exercised. Polling uses
90 attempts with 500 ms backoff; individual runner calls retain their own process
timeout. No image rebuild, deployment, live acceptance or merge is claimed.
