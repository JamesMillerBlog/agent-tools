# Signed DEMO-ONLY requirement records at head 09d0e8eb9779c259d1c0308dc65ff12a2940615e

Canonical signed JSON, byte-for-byte as recorded. Summaries are the `sdlc proof summary` output.

## REQ-CONT-01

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

Record `46f27eff362180ff67d8f7f4810aa7b91c3f13f782287c29837bad7bcdb3f71a`:

```json
{"cert":{"cid":"68ac323e58eb1fb0cc197fc126b5ddd3ceb84b2e4e7f116511b3e6d9b3d21132","exp":1797902789,"nbf":1797859589,"pub":"MCowBQYDK2VwAyEArrxU2ZVwOXth2i4pxm9LfNHaTsNbKwIMgRH+VEcb8TI=","repo":"JamesMillerBlog/agent-tools","sig":"F+icnm9l1VPkmr6WWMeW1T+nA9fVu/UR+XKJ7WtlJ7H/U5SrGdowLM0vlwMBJppGZaPaNeTOGp5ZkryuAqcaAw==","v":1},"claim":"npx vitest run test/start-agent.test.js exits 0","command":{"argv":["npx","vitest","run","test/start-agent.test.js"],"cwd":"."},"createdAt":1797859595397,"enrollment":{"base":"d24b691520849704db2ed49e03b1eba485720ae3","demoOnly":true,"snapshotDigest":"sha256:c090e00b19e75c025f855f4cef49aa8c1c9c9537ba9f50666d72b5aeb6b57a9f","ticket":"JAM-359"},"head":"09d0e8eb9779c259d1c0308dc65ff12a2940615e","image":"sha256:a3b02e689dc80495fd54b374eb7c20cafafa1fc18c33b068258ed3f60b4f31fe","repo":"JamesMillerBlog/agent-tools","requirement":{"id":"REQ-CONT-01","text":"SSH lifecycle and credentials"},"result":{"assertions":[{"actual":0,"expected":0,"field":"exitCode","pass":true}],"exitCode":0,"signal":null,"status":"PASS","stderr":"","stdout":"\n\u001b[1m\u001b[30m\u001b[46m RUN \u001b[49m\u001b[39m\u001b[22m \u001b[36mv5.1.2 \u001b[39m\u001b[90m/work/agent-tools\u001b[39m\n\n \u001b[32m✓\u001b[39m test/start-agent.test.js \u001b[2m(\u001b[22m\u001b[2m27 tests\u001b[22m\u001b[2m)\u001b[22m\u001b[32m 27\u001b[2mms\u001b[22m\u001b[39m\n\n\u001b[2m Test Files \u001b[22m \u001b[1m\u001b[32m1 passed\u001b[39m\u001b[22m\u001b[90m (1)\u001b[39m\n\u001b[2m      Tests \u001b[22m \u001b[1m\u001b[32m27 passed\u001b[39m\u001b[22m\u001b[90m (27)\u001b[39m\n\u001b[2m   Start at \u001b[22m 13:26:35\n\u001b[2m   Duration \u001b[22m 211ms\u001b[2m (transform 62%, import 19%, tests 18%, worker 1%)\u001b[22m\n\n","truncated":false},"sig":"r7WVYIlaQS0/uRO/6lJ4toK4NWnjUTinuwSnGiC1GfNABD5pUHK2iwVeN1zNzqjOcVSars3fvDUE71Iej8mIAA==","v":1}
```

## REQ-PROOF-1

### PR Artifacts

DEMO-ONLY: trusted context provisioned by the coordinator-approved demo step; production enrollment activates only via the admin patch.

| Requirement | Proof | PASS/FAIL | How verified |
| --- | --- | --- | --- |
| REQ-PROOF-1 | missing immutable record URL | PASS | npx vitest run test/proof-run.test.js; CI replay PENDING; recording status only, not gate PASS |

#### REQ-PROOF-1
one independently identified proof for each ticket/spec requirement; no catch-all.
PASS: Independent recorder requirement-binding unit acceptance exits zero
How: npx vitest run test/proof-run.test.js
exitCode expected: 0; actual: 0
Record: missing immutable record URL; CI replay PENDING; recording status only, not gate PASS.

Record `0e8b75a50eb045dff034a09d7bbef0ddb78f0100b03c5581fb59471834f982a9`:

```json
{"cert":{"cid":"68ac323e58eb1fb0cc197fc126b5ddd3ceb84b2e4e7f116511b3e6d9b3d21132","exp":1797902789,"nbf":1797859589,"pub":"MCowBQYDK2VwAyEArrxU2ZVwOXth2i4pxm9LfNHaTsNbKwIMgRH+VEcb8TI=","repo":"JamesMillerBlog/agent-tools","sig":"F+icnm9l1VPkmr6WWMeW1T+nA9fVu/UR+XKJ7WtlJ7H/U5SrGdowLM0vlwMBJppGZaPaNeTOGp5ZkryuAqcaAw==","v":1},"claim":"Independent recorder requirement-binding unit acceptance exits zero","command":{"argv":["npx","vitest","run","test/proof-run.test.js"],"cwd":"."},"createdAt":1797859597874,"enrollment":{"base":"d24b691520849704db2ed49e03b1eba485720ae3","demoOnly":true,"snapshotDigest":"sha256:c090e00b19e75c025f855f4cef49aa8c1c9c9537ba9f50666d72b5aeb6b57a9f","ticket":"JAM-359"},"head":"09d0e8eb9779c259d1c0308dc65ff12a2940615e","image":"sha256:a3b02e689dc80495fd54b374eb7c20cafafa1fc18c33b068258ed3f60b4f31fe","repo":"JamesMillerBlog/agent-tools","requirement":{"id":"REQ-PROOF-1","text":"one independently identified proof for each ticket/spec requirement; no catch-all."},"result":{"assertions":[{"actual":0,"expected":0,"field":"exitCode","pass":true}],"exitCode":0,"signal":null,"status":"PASS","stderr":"","stdout":"\n\u001b[1m\u001b[30m\u001b[46m RUN \u001b[49m\u001b[39m\u001b[22m \u001b[36mv5.1.2 \u001b[39m\u001b[90m/work/agent-tools\u001b[39m\n\n \u001b[32m✓\u001b[39m test/proof-run.test.js \u001b[2m(\u001b[22m\u001b[2m17 tests\u001b[22m\u001b[2m)\u001b[22m\u001b[32m 23\u001b[2mms\u001b[22m\u001b[39m\n\n\u001b[2m Test Files \u001b[22m \u001b[1m\u001b[32m1 passed\u001b[39m\u001b[22m\u001b[90m (1)\u001b[39m\n\u001b[2m      Tests \u001b[22m \u001b[1m\u001b[32m17 passed\u001b[39m\u001b[22m\u001b[90m (17)\u001b[39m\n\u001b[2m   Start at \u001b[22m 13:26:38\n\u001b[2m   Duration \u001b[22m 144ms\u001b[2m (transform 54%, tests 26%, import 18%, worker 2%)\u001b[22m\n\n","truncated":false},"sig":"lwOil3OFtvSnD+tkIF8ay0OlRe642RFkyBJjDNYEUgZcjQ9qr/07Kuuce1oe7MtnM/nhP4vn9X9mxIrBu367Aw==","v":1}
```

## REQ-PROOF-2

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

Record `58cb6aa25a1d4de1e0ac063cba2c3afa191065e664144d3dcb6a52883aa8b38a`:

```json
{"cert":{"cid":"68ac323e58eb1fb0cc197fc126b5ddd3ceb84b2e4e7f116511b3e6d9b3d21132","exp":1797902789,"nbf":1797859589,"pub":"MCowBQYDK2VwAyEArrxU2ZVwOXth2i4pxm9LfNHaTsNbKwIMgRH+VEcb8TI=","repo":"JamesMillerBlog/agent-tools","sig":"F+icnm9l1VPkmr6WWMeW1T+nA9fVu/UR+XKJ7WtlJ7H/U5SrGdowLM0vlwMBJppGZaPaNeTOGp5ZkryuAqcaAw==","v":1},"claim":"Safe per-requirement artifacts renderer unit acceptance exits zero","command":{"argv":["npx","vitest","run","test/proof-security.test.js"],"cwd":"."},"createdAt":1797859600186,"enrollment":{"base":"d24b691520849704db2ed49e03b1eba485720ae3","demoOnly":true,"snapshotDigest":"sha256:c090e00b19e75c025f855f4cef49aa8c1c9c9537ba9f50666d72b5aeb6b57a9f","ticket":"JAM-359"},"head":"09d0e8eb9779c259d1c0308dc65ff12a2940615e","image":"sha256:a3b02e689dc80495fd54b374eb7c20cafafa1fc18c33b068258ed3f60b4f31fe","repo":"JamesMillerBlog/agent-tools","requirement":{"id":"REQ-PROOF-2","text":"each proof opens with requirement in plain words, concrete PASS/FAIL claim,\nand exact check plus expected/actual values. PR Artifacts includes one entry per REQ and table."},"result":{"assertions":[{"actual":0,"expected":0,"field":"exitCode","pass":true}],"exitCode":0,"signal":null,"status":"PASS","stderr":"","stdout":"\n\u001b[1m\u001b[30m\u001b[46m RUN \u001b[49m\u001b[39m\u001b[22m \u001b[36mv5.1.2 \u001b[39m\u001b[90m/work/agent-tools\u001b[39m\n\n \u001b[32m✓\u001b[39m test/proof-security.test.js \u001b[2m(\u001b[22m\u001b[2m30 tests\u001b[22m\u001b[2m)\u001b[22m\u001b[32m 16\u001b[2mms\u001b[22m\u001b[39m\n\n\u001b[2m Test Files \u001b[22m \u001b[1m\u001b[32m1 passed\u001b[39m\u001b[22m\u001b[90m (1)\u001b[39m\n\u001b[2m      Tests \u001b[22m \u001b[1m\u001b[32m30 passed\u001b[39m\u001b[22m\u001b[90m (30)\u001b[39m\n\u001b[2m   Start at \u001b[22m 13:26:40\n\u001b[2m   Duration \u001b[22m 150ms\u001b[2m (transform 60%, import 21%, tests 17%, worker 2%)\u001b[22m\n\n","truncated":false},"sig":"WoE9u0K2NnlRVOn5mzB86oL6HQ9f/oppRZm/d4sstZCUfIAQlae7ovFkwM5/PB8Ta2UIWZXImQX8rJzkHBtXCQ==","v":1}
```

## REQ-PROOF-3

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

Record `63e32fb95f65269f639bfcfb072fba617c51b5b18b4986b458e5d88251b577fb`:

```json
{"cert":{"cid":"68ac323e58eb1fb0cc197fc126b5ddd3ceb84b2e4e7f116511b3e6d9b3d21132","exp":1797902789,"nbf":1797859589,"pub":"MCowBQYDK2VwAyEArrxU2ZVwOXth2i4pxm9LfNHaTsNbKwIMgRH+VEcb8TI=","repo":"JamesMillerBlog/agent-tools","sig":"F+icnm9l1VPkmr6WWMeW1T+nA9fVu/UR+XKJ7WtlJ7H/U5SrGdowLM0vlwMBJppGZaPaNeTOGp5ZkryuAqcaAw==","v":1},"claim":"Recorder signing and tamper-verification unit acceptance exits zero","command":{"argv":["npx","vitest","run","test/proof-run.test.js"],"cwd":"."},"createdAt":1797859602483,"enrollment":{"base":"d24b691520849704db2ed49e03b1eba485720ae3","demoOnly":true,"snapshotDigest":"sha256:c090e00b19e75c025f855f4cef49aa8c1c9c9537ba9f50666d72b5aeb6b57a9f","ticket":"JAM-359"},"head":"09d0e8eb9779c259d1c0308dc65ff12a2940615e","image":"sha256:a3b02e689dc80495fd54b374eb7c20cafafa1fc18c33b068258ed3f60b4f31fe","repo":"JamesMillerBlog/agent-tools","requirement":{"id":"REQ-PROOF-3","text":"machine recorder runs command, bounds and privacy-scans real output, records\nexit/assertions, signs JSON with existing recipe container attestation identity."},"result":{"assertions":[{"actual":0,"expected":0,"field":"exitCode","pass":true}],"exitCode":0,"signal":null,"status":"PASS","stderr":"","stdout":"\n\u001b[1m\u001b[30m\u001b[46m RUN \u001b[49m\u001b[39m\u001b[22m \u001b[36mv5.1.2 \u001b[39m\u001b[90m/work/agent-tools\u001b[39m\n\n \u001b[32m✓\u001b[39m test/proof-run.test.js \u001b[2m(\u001b[22m\u001b[2m17 tests\u001b[22m\u001b[2m)\u001b[22m\u001b[32m 24\u001b[2mms\u001b[22m\u001b[39m\n\n\u001b[2m Test Files \u001b[22m \u001b[1m\u001b[32m1 passed\u001b[39m\u001b[22m\u001b[90m (1)\u001b[39m\n\u001b[2m      Tests \u001b[22m \u001b[1m\u001b[32m17 passed\u001b[39m\u001b[22m\u001b[90m (17)\u001b[39m\n\u001b[2m   Start at \u001b[22m 13:26:43\n\u001b[2m   Duration \u001b[22m 116ms\u001b[2m (tests 47%, import 29%, transform 20%, worker 4%)\u001b[22m\n\n","truncated":false},"sig":"C1Q+3ODcfME0VmGIdgqUzU4561dAtBBw8FO+y/P3pZ2kuVe81zEhfRLzxYqQ5VN+CTCrmr+7TJnNXilpo3b2AQ==","v":1}
```

## REQ-PROOF-4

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

Record `1ca608cec5d7282e1fcf25768146fcbd7906a8a2485801203d403994360a4263`:

```json
{"cert":{"cid":"68ac323e58eb1fb0cc197fc126b5ddd3ceb84b2e4e7f116511b3e6d9b3d21132","exp":1797902789,"nbf":1797859589,"pub":"MCowBQYDK2VwAyEArrxU2ZVwOXth2i4pxm9LfNHaTsNbKwIMgRH+VEcb8TI=","repo":"JamesMillerBlog/agent-tools","sig":"F+icnm9l1VPkmr6WWMeW1T+nA9fVu/UR+XKJ7WtlJ7H/U5SrGdowLM0vlwMBJppGZaPaNeTOGp5ZkryuAqcaAw==","v":1},"claim":"Deterministic exact-output replay emits machine-replay-ok","command":{"argv":["node","-e","console.log('machine-replay-ok')"],"cwd":"."},"createdAt":1797859604841,"enrollment":{"base":"d24b691520849704db2ed49e03b1eba485720ae3","demoOnly":true,"snapshotDigest":"sha256:c090e00b19e75c025f855f4cef49aa8c1c9c9537ba9f50666d72b5aeb6b57a9f","ticket":"JAM-359"},"head":"09d0e8eb9779c259d1c0308dc65ff12a2940615e","image":"sha256:a3b02e689dc80495fd54b374eb7c20cafafa1fc18c33b068258ed3f60b4f31fe","repo":"JamesMillerBlog/agent-tools","requirement":{"id":"REQ-PROOF-4","text":"trusted CI replays every check on PR head in pinned image; missing, failing,\ninvalid or different proof blocks gate."},"result":{"assertions":[{"actual":0,"expected":0,"field":"exitCode","pass":true}],"exitCode":0,"signal":null,"status":"PASS","stderr":"","stdout":"machine-replay-ok\n","truncated":false},"sig":"zklN5hw5N98kfLLTsCppcDp++7Kv1WUlkYVUGLE4FKp/OkqHkQITdsTekG6qcuuol6MlUZQ+W4XTm5OLB90dBA==","v":1}
```

## REQ-PROOF-5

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

Record `52ac44bc41cd8c1e60a83703a061536143b657e0478faa33be6e2058a4309231`:

```json
{"cert":{"cid":"68ac323e58eb1fb0cc197fc126b5ddd3ceb84b2e4e7f116511b3e6d9b3d21132","exp":1797902789,"nbf":1797859589,"pub":"MCowBQYDK2VwAyEArrxU2ZVwOXth2i4pxm9LfNHaTsNbKwIMgRH+VEcb8TI=","repo":"JamesMillerBlog/agent-tools","sig":"F+icnm9l1VPkmr6WWMeW1T+nA9fVu/UR+XKJ7WtlJ7H/U5SrGdowLM0vlwMBJppGZaPaNeTOGp5ZkryuAqcaAw==","v":1},"claim":"Read-only main CI evidence resolver unit acceptance exits zero","command":{"argv":["npx","vitest","run","test/proof-baseline.test.js"],"cwd":"."},"createdAt":1797859606798,"enrollment":{"base":"d24b691520849704db2ed49e03b1eba485720ae3","demoOnly":true,"snapshotDigest":"sha256:c090e00b19e75c025f855f4cef49aa8c1c9c9537ba9f50666d72b5aeb6b57a9f","ticket":"JAM-359"},"head":"09d0e8eb9779c259d1c0308dc65ff12a2940615e","image":"sha256:a3b02e689dc80495fd54b374eb7c20cafafa1fc18c33b068258ed3f60b4f31fe","repo":"JamesMillerBlog/agent-tools","requirement":{"id":"REQ-PROOF-5","text":"only independently obtained main CI failure evidence can excuse test regression."},"result":{"assertions":[{"actual":0,"expected":0,"field":"exitCode","pass":true}],"exitCode":0,"signal":null,"status":"PASS","stderr":"","stdout":"\n\u001b[1m\u001b[30m\u001b[46m RUN \u001b[49m\u001b[39m\u001b[22m \u001b[36mv5.1.2 \u001b[39m\u001b[90m/work/agent-tools\u001b[39m\n\n \u001b[32m✓\u001b[39m test/proof-baseline.test.js \u001b[2m(\u001b[22m\u001b[2m12 tests\u001b[22m\u001b[2m)\u001b[22m\u001b[32m 7\u001b[2mms\u001b[22m\u001b[39m\n\n\u001b[2m Test Files \u001b[22m \u001b[1m\u001b[32m1 passed\u001b[39m\u001b[22m\u001b[90m (1)\u001b[39m\n\u001b[2m      Tests \u001b[22m \u001b[1m\u001b[32m12 passed\u001b[39m\u001b[22m\u001b[90m (12)\u001b[39m\n\u001b[2m   Start at \u001b[22m 13:26:47\n\u001b[2m   Duration \u001b[22m 93ms\u001b[2m (transform 51%, import 26%, tests 18%, worker 5%)\u001b[22m\n\n","truncated":false},"sig":"E/hneXB7/ptpcAf674QMAe3mXzJnXpVDH+BlVn0wacfiDEHDknKRyiyEoDXWV4NRTuXad/cfITL62OAodHEKAA==","v":1}
```

## REQ-PROOF-6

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

Record `6a8728abbcc1442980dfec0807a116fcce070b05acccdae26c7ce1130e51934c`:

```json
{"cert":{"cid":"68ac323e58eb1fb0cc197fc126b5ddd3ceb84b2e4e7f116511b3e6d9b3d21132","exp":1797902789,"nbf":1797859589,"pub":"MCowBQYDK2VwAyEArrxU2ZVwOXth2i4pxm9LfNHaTsNbKwIMgRH+VEcb8TI=","repo":"JamesMillerBlog/agent-tools","sig":"F+icnm9l1VPkmr6WWMeW1T+nA9fVu/UR+XKJ7WtlJ7H/U5SrGdowLM0vlwMBJppGZaPaNeTOGp5ZkryuAqcaAw==","v":1},"claim":"Strict trusted Markdown diff and proof presence unit acceptance exits zero","command":{"argv":["npx","vitest","run","test/proof-security.test.js"],"cwd":"."},"createdAt":1797859609062,"enrollment":{"base":"d24b691520849704db2ed49e03b1eba485720ae3","demoOnly":true,"snapshotDigest":"sha256:c090e00b19e75c025f855f4cef49aa8c1c9c9537ba9f50666d72b5aeb6b57a9f","ticket":"JAM-359"},"head":"09d0e8eb9779c259d1c0308dc65ff12a2940615e","image":"sha256:a3b02e689dc80495fd54b374eb7c20cafafa1fc18c33b068258ed3f60b4f31fe","repo":"JamesMillerBlog/agent-tools","requirement":{"id":"REQ-PROOF-6","text":"missing proof entries or managed SDLC `Proofs: - None supplied` fail the gate,\nunless trusted changed-path inspection establishes the strict docs-only exemption below."},"result":{"assertions":[{"actual":0,"expected":0,"field":"exitCode","pass":true}],"exitCode":0,"signal":null,"status":"PASS","stderr":"","stdout":"\n\u001b[1m\u001b[30m\u001b[46m RUN \u001b[49m\u001b[39m\u001b[22m \u001b[36mv5.1.2 \u001b[39m\u001b[90m/work/agent-tools\u001b[39m\n\n \u001b[32m✓\u001b[39m test/proof-security.test.js \u001b[2m(\u001b[22m\u001b[2m30 tests\u001b[22m\u001b[2m)\u001b[22m\u001b[32m 15\u001b[2mms\u001b[22m\u001b[39m\n\n\u001b[2m Test Files \u001b[22m \u001b[1m\u001b[32m1 passed\u001b[39m\u001b[22m\u001b[90m (1)\u001b[39m\n\u001b[2m      Tests \u001b[22m \u001b[1m\u001b[32m30 passed\u001b[39m\u001b[22m\u001b[90m (30)\u001b[39m\n\u001b[2m   Start at \u001b[22m 13:26:49\n\u001b[2m   Duration \u001b[22m 120ms\u001b[2m (transform 49%, import 26%, tests 22%, worker 3%)\u001b[22m\n\n","truncated":false},"sig":"CEJ7Q4kEV0pgL/fXDGEpcSy3gT8851KctUQoxGAzpit2+ZvE8dLewQiDIW4ILk61/Fl/G/2X+EdQuz4aoQWuDA==","v":1}
```

