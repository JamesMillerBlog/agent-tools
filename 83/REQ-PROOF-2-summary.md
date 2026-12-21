### PR Artifacts

DEMO-ONLY: trusted context provisioned by the coordinator-approved demo step; production enrollment activates only via the admin patch.

| Requirement | Proof | PASS/FAIL | How verified |
| --- | --- | --- | --- |
| REQ-PROOF-2 | missing immutable record URL | PASS | npx vitest run test/proof-security.test.js; CI replay PENDING; recording status only, not gate PASS |

#### REQ-PROOF-2
each proof opens with requirement in plain words, concrete PASS/FAIL claim,&#10;and exact check plus expected/actual values. PR Artifacts includes one entry per REQ and table.
PASS: Safe per-requirement artifacts renderer unit acceptance exits zero
How: npx vitest run test/proof-security.test.js
exitCode expected: 0; actual: 0
Record: missing immutable record URL; CI replay PENDING; recording status only, not gate PASS.
