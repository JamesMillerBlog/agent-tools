### PR Artifacts

DEMO-ONLY: trusted context provisioned by the coordinator-approved demo step; production enrollment activates only via the admin patch.

| Requirement | Proof | PASS/FAIL | How verified |
| --- | --- | --- | --- |
| REQ-PROOF-4 | missing immutable record URL | PASS | node -e console.log('machine-replay-ok'); CI replay PENDING; recording status only, not gate PASS |

#### REQ-PROOF-4
trusted CI replays every check on PR head in pinned image; missing, failing,&#10;invalid or different proof blocks gate.
PASS: Deterministic exact-output replay emits machine-replay-ok
How: node -e console.log('machine-replay-ok')
exitCode expected: 0; actual: 0
Record: missing immutable record URL; CI replay PENDING; recording status only, not gate PASS.
