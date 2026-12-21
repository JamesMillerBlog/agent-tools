### PR Artifacts

DEMO-ONLY: trusted context provisioned by the coordinator-approved demo step; production enrollment activates only via the admin patch.

| Requirement | Proof | PASS/FAIL | How verified |
| --- | --- | --- | --- |
| REQ-PROOF-6 | missing immutable record URL | PASS | npx vitest run test/proof-security.test.js; CI replay PENDING; recording status only, not gate PASS |

#### REQ-PROOF-6
missing proof entries or managed SDLC &#96;Proofs: - None supplied&#96; fail the gate,&#10;unless trusted changed-path inspection establishes the strict docs-only exemption below.
PASS: Strict trusted Markdown diff and proof presence unit acceptance exits zero
How: npx vitest run test/proof-security.test.js
exitCode expected: 0; actual: 0
Record: missing immutable record URL; CI replay PENDING; recording status only, not gate PASS.
