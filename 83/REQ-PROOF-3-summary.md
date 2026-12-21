### PR Artifacts

DEMO-ONLY: trusted context provisioned by the coordinator-approved demo step; production enrollment activates only via the admin patch.

| Requirement | Proof | PASS/FAIL | How verified |
| --- | --- | --- | --- |
| REQ-PROOF-3 | missing immutable record URL | PASS | npx vitest run test/proof-run.test.js; CI replay PENDING; recording status only, not gate PASS |

#### REQ-PROOF-3
machine recorder runs command, bounds and privacy-scans real output, records&#10;exit/assertions, signs JSON with existing recipe container attestation identity.
PASS: Recorder signing and tamper-verification unit acceptance exits zero
How: npx vitest run test/proof-run.test.js
exitCode expected: 0; actual: 0
Record: missing immutable record URL; CI replay PENDING; recording status only, not gate PASS.
