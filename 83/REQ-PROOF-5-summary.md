### PR Artifacts

DEMO-ONLY: trusted context provisioned by the coordinator-approved demo step; production enrollment activates only via the admin patch.

| Requirement | Proof | PASS/FAIL | How verified |
| --- | --- | --- | --- |
| REQ-PROOF-5 | missing immutable record URL | PASS | npx vitest run test/proof-baseline.test.js; CI replay PENDING; recording status only, not gate PASS |

#### REQ-PROOF-5
only independently obtained main CI failure evidence can excuse test regression.
PASS: Read-only main CI evidence resolver unit acceptance exits zero
How: npx vitest run test/proof-baseline.test.js
exitCode expected: 0; actual: 0
Record: missing immutable record URL; CI replay PENDING; recording status only, not gate PASS.
