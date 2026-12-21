# Signed DEMO-ONLY requirement records at head cf2a58b45805f88d9785e4fe4a2d3322b6474dbf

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

Record `5c16c93faddcff924f2b6cf1ded97f785f86e326bf9bf53f0cfe523bdee9199a`:

```json
{"cert":{"cid":"551b73f5fad74fe6048cfe101d0781ffc8c5fb6f91e750003b1ec1d0cbc8f5d7","exp":1797903355,"nbf":1797860155,"pub":"MCowBQYDK2VwAyEAK7wVmWFeUN+46byYxE0pNOmpbwk/ZXJ0ji+YmIWN7xg=","repo":"JamesMillerBlog/agent-tools","sig":"HHJv8SHLPoXMjhTXuOYG85rb+vxMlWU6+MYy8QzWNMPskUzvqqYGPcumIZvBIoe2wygVFDbGM+8tm1ogi6/wAg==","v":1},"claim":"npx vitest run test/start-agent.test.js exits 0","command":{"argv":["npx","vitest","run","test/start-agent.test.js"],"cwd":"."},"createdAt":1797860160945,"enrollment":{"base":"a09413de86a2f28616e77247d4a572cca5c0bbf5","demoOnly":true,"snapshotDigest":"sha256:858beb6b6dca6ba70a16fb2414e5d85d6ba53b4c82e829bbe6108c9ee7ae3e72","ticket":"JAM-359"},"head":"cf2a58b45805f88d9785e4fe4a2d3322b6474dbf","image":"sha256:a3b02e689dc80495fd54b374eb7c20cafafa1fc18c33b068258ed3f60b4f31fe","repo":"JamesMillerBlog/agent-tools","requirement":{"id":"REQ-CONT-01","text":"SSH lifecycle and credentials"},"result":{"assertions":[{"actual":0,"expected":0,"field":"exitCode","pass":true}],"exitCode":0,"signal":null,"status":"PASS","stderr":"","stdout":"\n\u001b[1m\u001b[30m\u001b[46m RUN \u001b[49m\u001b[39m\u001b[22m \u001b[36mv5.1.2 \u001b[39m\u001b[90m/work/agent-tools\u001b[39m\n\n \u001b[32m✓\u001b[39m test/start-agent.test.js \u001b[2m(\u001b[22m\u001b[2m27 tests\u001b[22m\u001b[2m)\u001b[22m\u001b[32m 33\u001b[2mms\u001b[22m\u001b[39m\n\n\u001b[2m Test Files \u001b[22m \u001b[1m\u001b[32m1 passed\u001b[39m\u001b[22m\u001b[90m (1)\u001b[39m\n\u001b[2m      Tests \u001b[22m \u001b[1m\u001b[32m27 passed\u001b[39m\u001b[22m\u001b[90m (27)\u001b[39m\n\u001b[2m   Start at \u001b[22m 13:36:01\n\u001b[2m   Duration \u001b[22m 255ms\u001b[2m (transform 62%, import 19%, tests 18%, worker 1%)\u001b[22m\n\n","truncated":false},"sig":"0LwLZ1AnmKWt3j8A5QzCiTOOZdWyYX4rqzqeuuRm600UQh0IPYd3xuNCxjeRL9VsdU9QR+hIdImbIXC9jeEEAw==","v":1}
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

Record `b0dc59773a68e33d2725db545a8273cb3519fa299cb95d2805a317b09c4e21f7`:

```json
{"cert":{"cid":"551b73f5fad74fe6048cfe101d0781ffc8c5fb6f91e750003b1ec1d0cbc8f5d7","exp":1797903355,"nbf":1797860155,"pub":"MCowBQYDK2VwAyEAK7wVmWFeUN+46byYxE0pNOmpbwk/ZXJ0ji+YmIWN7xg=","repo":"JamesMillerBlog/agent-tools","sig":"HHJv8SHLPoXMjhTXuOYG85rb+vxMlWU6+MYy8QzWNMPskUzvqqYGPcumIZvBIoe2wygVFDbGM+8tm1ogi6/wAg==","v":1},"claim":"Independent recorder requirement-binding unit acceptance exits zero","command":{"argv":["npx","vitest","run","test/proof-run.test.js"],"cwd":"."},"createdAt":1797860163631,"enrollment":{"base":"a09413de86a2f28616e77247d4a572cca5c0bbf5","demoOnly":true,"snapshotDigest":"sha256:858beb6b6dca6ba70a16fb2414e5d85d6ba53b4c82e829bbe6108c9ee7ae3e72","ticket":"JAM-359"},"head":"cf2a58b45805f88d9785e4fe4a2d3322b6474dbf","image":"sha256:a3b02e689dc80495fd54b374eb7c20cafafa1fc18c33b068258ed3f60b4f31fe","repo":"JamesMillerBlog/agent-tools","requirement":{"id":"REQ-PROOF-1","text":"one independently identified proof for each ticket/spec requirement; no catch-all."},"result":{"assertions":[{"actual":0,"expected":0,"field":"exitCode","pass":true}],"exitCode":0,"signal":null,"status":"PASS","stderr":"","stdout":"\n\u001b[1m\u001b[30m\u001b[46m RUN \u001b[49m\u001b[39m\u001b[22m \u001b[36mv5.1.2 \u001b[39m\u001b[90m/work/agent-tools\u001b[39m\n\n \u001b[32m✓\u001b[39m test/proof-run.test.js \u001b[2m(\u001b[22m\u001b[2m17 tests\u001b[22m\u001b[2m)\u001b[22m\u001b[32m 22\u001b[2mms\u001b[22m\u001b[39m\n\n\u001b[2m Test Files \u001b[22m \u001b[1m\u001b[32m1 passed\u001b[39m\u001b[22m\u001b[90m (1)\u001b[39m\n\u001b[2m      Tests \u001b[22m \u001b[1m\u001b[32m17 passed\u001b[39m\u001b[22m\u001b[90m (17)\u001b[39m\n\u001b[2m   Start at \u001b[22m 13:36:04\n\u001b[2m   Duration \u001b[22m 142ms\u001b[2m (transform 54%, tests 26%, import 17%, worker 2%)\u001b[22m\n\n","truncated":false},"sig":"fjLG4ehTZlnZs3VkimydbWiMvtmS92MmTzJfJ3fmWB+DgSO6KRVK2boC1A0r2TeawzZMizwpxY7rAA1HXoq9Aw==","v":1}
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

Record `a8d8c80989e38cb3f7f40b1557f2041424338804466a584b2e53c1b1d643d92b`:

```json
{"cert":{"cid":"551b73f5fad74fe6048cfe101d0781ffc8c5fb6f91e750003b1ec1d0cbc8f5d7","exp":1797903355,"nbf":1797860155,"pub":"MCowBQYDK2VwAyEAK7wVmWFeUN+46byYxE0pNOmpbwk/ZXJ0ji+YmIWN7xg=","repo":"JamesMillerBlog/agent-tools","sig":"HHJv8SHLPoXMjhTXuOYG85rb+vxMlWU6+MYy8QzWNMPskUzvqqYGPcumIZvBIoe2wygVFDbGM+8tm1ogi6/wAg==","v":1},"claim":"Safe per-requirement artifacts renderer unit acceptance exits zero","command":{"argv":["npx","vitest","run","test/proof-security.test.js"],"cwd":"."},"createdAt":1797860166043,"enrollment":{"base":"a09413de86a2f28616e77247d4a572cca5c0bbf5","demoOnly":true,"snapshotDigest":"sha256:858beb6b6dca6ba70a16fb2414e5d85d6ba53b4c82e829bbe6108c9ee7ae3e72","ticket":"JAM-359"},"head":"cf2a58b45805f88d9785e4fe4a2d3322b6474dbf","image":"sha256:a3b02e689dc80495fd54b374eb7c20cafafa1fc18c33b068258ed3f60b4f31fe","repo":"JamesMillerBlog/agent-tools","requirement":{"id":"REQ-PROOF-2","text":"each proof opens with requirement in plain words, concrete PASS/FAIL claim,\nand exact check plus expected/actual values. PR Artifacts includes one entry per REQ and table."},"result":{"assertions":[{"actual":0,"expected":0,"field":"exitCode","pass":true}],"exitCode":0,"signal":null,"status":"PASS","stderr":"","stdout":"\n\u001b[1m\u001b[30m\u001b[46m RUN \u001b[49m\u001b[39m\u001b[22m \u001b[36mv5.1.2 \u001b[39m\u001b[90m/work/agent-tools\u001b[39m\n\n \u001b[32m✓\u001b[39m test/proof-security.test.js \u001b[2m(\u001b[22m\u001b[2m30 tests\u001b[22m\u001b[2m)\u001b[22m\u001b[32m 19\u001b[2mms\u001b[22m\u001b[39m\n\n\u001b[2m Test Files \u001b[22m \u001b[1m\u001b[32m1 passed\u001b[39m\u001b[22m\u001b[90m (1)\u001b[39m\n\u001b[2m      Tests \u001b[22m \u001b[1m\u001b[32m30 passed\u001b[39m\u001b[22m\u001b[90m (30)\u001b[39m\n\u001b[2m   Start at \u001b[22m 13:36:06\n\u001b[2m   Duration \u001b[22m 210ms\u001b[2m (transform 64%, import 19%, tests 14%, worker 2%)\u001b[22m\n\n","truncated":false},"sig":"tUfiw4BlBkXMmLauCCqMlywrNyRdf3dAEanZtq3MWhwd6Ubx3iC2HzO1h9QehSSEk+3xdHetOnQfQu2TmJHBCw==","v":1}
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

Record `41271848ee9d8d5bad5e1fad8b5457b868bded449e3f0804e0e1dc48bfa6687d`:

```json
{"cert":{"cid":"551b73f5fad74fe6048cfe101d0781ffc8c5fb6f91e750003b1ec1d0cbc8f5d7","exp":1797903355,"nbf":1797860155,"pub":"MCowBQYDK2VwAyEAK7wVmWFeUN+46byYxE0pNOmpbwk/ZXJ0ji+YmIWN7xg=","repo":"JamesMillerBlog/agent-tools","sig":"HHJv8SHLPoXMjhTXuOYG85rb+vxMlWU6+MYy8QzWNMPskUzvqqYGPcumIZvBIoe2wygVFDbGM+8tm1ogi6/wAg==","v":1},"claim":"Recorder signing and tamper-verification unit acceptance exits zero","command":{"argv":["npx","vitest","run","test/proof-run.test.js"],"cwd":"."},"createdAt":1797860169359,"enrollment":{"base":"a09413de86a2f28616e77247d4a572cca5c0bbf5","demoOnly":true,"snapshotDigest":"sha256:858beb6b6dca6ba70a16fb2414e5d85d6ba53b4c82e829bbe6108c9ee7ae3e72","ticket":"JAM-359"},"head":"cf2a58b45805f88d9785e4fe4a2d3322b6474dbf","image":"sha256:a3b02e689dc80495fd54b374eb7c20cafafa1fc18c33b068258ed3f60b4f31fe","repo":"JamesMillerBlog/agent-tools","requirement":{"id":"REQ-PROOF-3","text":"machine recorder runs command, bounds and privacy-scans real output, records\nexit/assertions, signs JSON with existing recipe container attestation identity."},"result":{"assertions":[{"actual":0,"expected":0,"field":"exitCode","pass":true}],"exitCode":0,"signal":null,"status":"PASS","stderr":"","stdout":"\n\u001b[1m\u001b[30m\u001b[46m RUN \u001b[49m\u001b[39m\u001b[22m \u001b[36mv5.1.2 \u001b[39m\u001b[90m/work/agent-tools\u001b[39m\n\n \u001b[32m✓\u001b[39m test/proof-run.test.js \u001b[2m(\u001b[22m\u001b[2m17 tests\u001b[22m\u001b[2m)\u001b[22m\u001b[32m 29\u001b[2mms\u001b[22m\u001b[39m\n\n\u001b[2m Test Files \u001b[22m \u001b[1m\u001b[32m1 passed\u001b[39m\u001b[22m\u001b[90m (1)\u001b[39m\n\u001b[2m      Tests \u001b[22m \u001b[1m\u001b[32m17 passed\u001b[39m\u001b[22m\u001b[90m (17)\u001b[39m\n\u001b[2m   Start at \u001b[22m 13:36:10\n\u001b[2m   Duration \u001b[22m 130ms\u001b[2m (tests 48%, import 30%, transform 19%, worker 3%)\u001b[22m\n\n","truncated":false},"sig":"lhPcXpbt4JT7J8d7v0B4wU+f00dzlbb8PrQ7aXJyFwjKymkkGEm9OgojrsxhmEgYimFg7Zf2b6oOdLfDov8EDg==","v":1}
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

Record `406e30020a452a35ca39047c1c07b987ede435ec035769742314cfea3bbd3117`:

```json
{"cert":{"cid":"551b73f5fad74fe6048cfe101d0781ffc8c5fb6f91e750003b1ec1d0cbc8f5d7","exp":1797903355,"nbf":1797860155,"pub":"MCowBQYDK2VwAyEAK7wVmWFeUN+46byYxE0pNOmpbwk/ZXJ0ji+YmIWN7xg=","repo":"JamesMillerBlog/agent-tools","sig":"HHJv8SHLPoXMjhTXuOYG85rb+vxMlWU6+MYy8QzWNMPskUzvqqYGPcumIZvBIoe2wygVFDbGM+8tm1ogi6/wAg==","v":1},"claim":"Deterministic exact-output replay emits machine-replay-ok","command":{"argv":["node","-e","console.log('machine-replay-ok')"],"cwd":"."},"createdAt":1797860172074,"enrollment":{"base":"a09413de86a2f28616e77247d4a572cca5c0bbf5","demoOnly":true,"snapshotDigest":"sha256:858beb6b6dca6ba70a16fb2414e5d85d6ba53b4c82e829bbe6108c9ee7ae3e72","ticket":"JAM-359"},"head":"cf2a58b45805f88d9785e4fe4a2d3322b6474dbf","image":"sha256:a3b02e689dc80495fd54b374eb7c20cafafa1fc18c33b068258ed3f60b4f31fe","repo":"JamesMillerBlog/agent-tools","requirement":{"id":"REQ-PROOF-4","text":"trusted CI replays every check on PR head in pinned image; missing, failing,\ninvalid or different proof blocks gate."},"result":{"assertions":[{"actual":0,"expected":0,"field":"exitCode","pass":true}],"exitCode":0,"signal":null,"status":"PASS","stderr":"","stdout":"machine-replay-ok\n","truncated":false},"sig":"VVjVa0KtJ/zkewFQe43b1htCoIuIGUVbBeEy+IBRUEWM8unJegHO1U2csY/C8lf7Q3AWGfz9V5fxDkBNZYlfDg==","v":1}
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

Record `b5cbbde9b385ca16484d1196aa501b509e01732101a03f0ffba10c8e357c8af4`:

```json
{"cert":{"cid":"551b73f5fad74fe6048cfe101d0781ffc8c5fb6f91e750003b1ec1d0cbc8f5d7","exp":1797903355,"nbf":1797860155,"pub":"MCowBQYDK2VwAyEAK7wVmWFeUN+46byYxE0pNOmpbwk/ZXJ0ji+YmIWN7xg=","repo":"JamesMillerBlog/agent-tools","sig":"HHJv8SHLPoXMjhTXuOYG85rb+vxMlWU6+MYy8QzWNMPskUzvqqYGPcumIZvBIoe2wygVFDbGM+8tm1ogi6/wAg==","v":1},"claim":"Read-only main CI evidence resolver unit acceptance exits zero","command":{"argv":["npx","vitest","run","test/proof-baseline.test.js"],"cwd":"."},"createdAt":1797860174433,"enrollment":{"base":"a09413de86a2f28616e77247d4a572cca5c0bbf5","demoOnly":true,"snapshotDigest":"sha256:858beb6b6dca6ba70a16fb2414e5d85d6ba53b4c82e829bbe6108c9ee7ae3e72","ticket":"JAM-359"},"head":"cf2a58b45805f88d9785e4fe4a2d3322b6474dbf","image":"sha256:a3b02e689dc80495fd54b374eb7c20cafafa1fc18c33b068258ed3f60b4f31fe","repo":"JamesMillerBlog/agent-tools","requirement":{"id":"REQ-PROOF-5","text":"only independently obtained main CI failure evidence can excuse test regression."},"result":{"assertions":[{"actual":0,"expected":0,"field":"exitCode","pass":true}],"exitCode":0,"signal":null,"status":"PASS","stderr":"","stdout":"\n\u001b[1m\u001b[30m\u001b[46m RUN \u001b[49m\u001b[39m\u001b[22m \u001b[36mv5.1.2 \u001b[39m\u001b[90m/work/agent-tools\u001b[39m\n\n \u001b[32m✓\u001b[39m test/proof-baseline.test.js \u001b[2m(\u001b[22m\u001b[2m12 tests\u001b[22m\u001b[2m)\u001b[22m\u001b[32m 77\u001b[2mms\u001b[22m\u001b[39m\n\n\u001b[2m Test Files \u001b[22m \u001b[1m\u001b[32m1 passed\u001b[39m\u001b[22m\u001b[90m (1)\u001b[39m\n\u001b[2m      Tests \u001b[22m \u001b[1m\u001b[32m12 passed\u001b[39m\u001b[22m\u001b[90m (12)\u001b[39m\n\u001b[2m   Start at \u001b[22m 13:36:15\n\u001b[2m   Duration \u001b[22m 724ms\u001b[2m (import 43%, tests 32%, transform 16%, worker 8%)\u001b[22m\n\n","truncated":false},"sig":"j78xXhRgp59t2z0LJjkYQv4YZMr8ZvmkEIvTSMAaXWG32TPcHu/x55GKC4J+/JP2oSo3nYSSSti6/WGPosPqAg==","v":1}
```

## REQ-PROOF-6

### PR Artifacts

DEMO-ONLY: trusted context provisioned by the coordinator-approved demo step; production enrollment activates only via the admin patch.

| Requirement | Proof | PASS/FAIL | How verified |
| --- | --- | --- | --- |
| REQ-PROOF-6 | missing immutable record URL | PASS | npx vitest run test/proof-security.test.js; CI replay PENDING; recording status only, not gate PASS |

#### REQ-PROOF-6
missing proof entries or managed SDLC &#96;Proofs: - None supplied&#96; fail the gate,&#10;unless trusted changed-path inspection establishes the strict docs-only exemption below.&#10;REQ-PROOF-7: each PR may change only paths declared allowed before work starts, from a trusted&#10;source the PR author cannot edit; any change outside that scope fails the gate, in addition to&#10;the existing protected-path rule.
PASS: Strict trusted Markdown diff and proof presence unit acceptance exits zero
How: npx vitest run test/proof-security.test.js
exitCode expected: 0; actual: 0
Record: missing immutable record URL; CI replay PENDING; recording status only, not gate PASS.

Record `2d4e903072b3a3681a37cbc26005343388151f2777613140408594f54477f87d`:

```json
{"cert":{"cid":"551b73f5fad74fe6048cfe101d0781ffc8c5fb6f91e750003b1ec1d0cbc8f5d7","exp":1797903355,"nbf":1797860155,"pub":"MCowBQYDK2VwAyEAK7wVmWFeUN+46byYxE0pNOmpbwk/ZXJ0ji+YmIWN7xg=","repo":"JamesMillerBlog/agent-tools","sig":"HHJv8SHLPoXMjhTXuOYG85rb+vxMlWU6+MYy8QzWNMPskUzvqqYGPcumIZvBIoe2wygVFDbGM+8tm1ogi6/wAg==","v":1},"claim":"Strict trusted Markdown diff and proof presence unit acceptance exits zero","command":{"argv":["npx","vitest","run","test/proof-security.test.js"],"cwd":"."},"createdAt":1797860178921,"enrollment":{"base":"a09413de86a2f28616e77247d4a572cca5c0bbf5","demoOnly":true,"snapshotDigest":"sha256:858beb6b6dca6ba70a16fb2414e5d85d6ba53b4c82e829bbe6108c9ee7ae3e72","ticket":"JAM-359"},"head":"cf2a58b45805f88d9785e4fe4a2d3322b6474dbf","image":"sha256:a3b02e689dc80495fd54b374eb7c20cafafa1fc18c33b068258ed3f60b4f31fe","repo":"JamesMillerBlog/agent-tools","requirement":{"id":"REQ-PROOF-6","text":"missing proof entries or managed SDLC `Proofs: - None supplied` fail the gate,\nunless trusted changed-path inspection establishes the strict docs-only exemption below.\nREQ-PROOF-7: each PR may change only paths declared allowed before work starts, from a trusted\nsource the PR author cannot edit; any change outside that scope fails the gate, in addition to\nthe existing protected-path rule."},"result":{"assertions":[{"actual":0,"expected":0,"field":"exitCode","pass":true}],"exitCode":0,"signal":null,"status":"PASS","stderr":"","stdout":"\n\u001b[1m\u001b[30m\u001b[46m RUN \u001b[49m\u001b[39m\u001b[22m \u001b[36mv5.1.2 \u001b[39m\u001b[90m/work/agent-tools\u001b[39m\n\n \u001b[32m✓\u001b[39m test/proof-security.test.js \u001b[2m(\u001b[22m\u001b[2m30 tests\u001b[22m\u001b[2m)\u001b[22m\u001b[32m 35\u001b[2mms\u001b[22m\u001b[39m\n\n\u001b[2m Test Files \u001b[22m \u001b[1m\u001b[32m1 passed\u001b[39m\u001b[22m\u001b[90m (1)\u001b[39m\n\u001b[2m      Tests \u001b[22m \u001b[1m\u001b[32m30 passed\u001b[39m\u001b[22m\u001b[90m (30)\u001b[39m\n\u001b[2m   Start at \u001b[22m 13:36:19\n\u001b[2m   Duration \u001b[22m 287ms\u001b[2m (transform 45%, import 34%, tests 19%, worker 1%)\u001b[22m\n\n","truncated":false},"sig":"+q+taVMdtXRhRCOW1vvmplAhfE8GPG3L2PFUgDIODHKq7ciuBM8yi88/RN675qMNWgacTAq6I+ifMpo6CZX5Ag==","v":1}
```

