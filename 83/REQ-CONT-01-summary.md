### PR Artifacts

DEMO-ONLY: trusted context provisioned by the coordinator-approved demo step; production enrollment activates only via the admin patch.

| Requirement | Proof | PASS/FAIL | How verified |
| --- | --- | --- | --- |
| REQ-CONT-01 | missing immutable record URL | PASS | npx vitest run test/start-agent.test.js; CI replay PENDING; recording status only, not gate PASS |

#### REQ-CONT-01
SSH lifecycle and credentials
PASS: npx vitest run test/start-agent.test.js exits 0
How: npx vitest run test/start-agent.test.js
exitCode expected: 0; actual: 0
Record: missing immutable record URL; CI replay PENDING; recording status only, not gate PASS.
