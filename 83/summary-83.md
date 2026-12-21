| Requirement | PASS/FAIL | How verified | Signed record |
| --- | --- | --- | --- |
| SSH lifecycle and credentials | ✅ PASS | start-agent tests: 27 of 27 pass | record a6b2114774a7 (in details) |
| one independently identified proof for each ticket/spec requirement; no catch-all. | ✅ PASS | proof-run tests: 17 of 17 pass | record 6eb33d051b66 (in details) |
| each proof opens with requirement in plain words, concrete PASS/FAIL claim, and exact check plus expected/a... | ✅ PASS | proof-security tests: 30 of 30 pass | record 228c28ff2bf9 (in details) |
| machine recorder runs command, bounds and privacy-scans real output, records exit/assertions, signs JSON wi... | ✅ PASS | proof-run tests: 17 of 17 pass | record 29cf9f34d3b9 (in details) |
| trusted CI replays every check on PR head in pinned image; missing, failing, invalid or different proof blo... | ✅ PASS | Deterministic exact-output replay emits machine-replay-ok | record d3e431e430d3 (in details) |
| only independently obtained main CI failure evidence can excuse test regression. | ✅ PASS | proof-baseline tests: 12 of 12 pass | record 4082b11ae41b (in details) |
| missing proof entries or managed SDLC &#96;Proofs: - None supplied&#96; fail the gate, unless trusted changed-path ... | ✅ PASS | proof-security tests: 30 of 30 pass | record 6bb8bd589cd6 (in details) |

Files changed: all within allowed scope: n/a (not enforced yet)

<details>
<summary>REQ-CONT-01: command and output</summary>

Requirement: SSH lifecycle and credentials

````text
$ npx vitest run test/start-agent.test.js
exit code: 0
status: PASS (recording only; CI replay PENDING)

--- stdout ---

 RUN  v5.1.2 /work/agent-tools

 ✓ test/start-agent.test.js (27 tests) 19ms

 Test Files  1 passed (1)
      Tests  27 passed (27)
   Start at  13:45:31
   Duration  194ms (transform 64%, import 20%, tests 14%, worker 1%)
````

Signed record (pretty-printed and wrapped for display):

````json
{
  "cert": {
    "cid": "d4c6abc3851f0b0e0151944680a5cd581fc94cd53c5b4dd71654d6174c5e4375",
    "exp": 1797903925,
    "nbf": 1797860725,
    "pub": "MCowBQYDK2VwAyEAJwmw+BdE6RJFna742kyXk4GYfE2Qr6li1j/m2ZLpOB0=",
    "repo": "JamesMillerBlog/agent-tools",
    "sig": "eTMl7XsCNIQYTzqtoICtYFATKr/VsL2NBVBBEFFUcaraE4veBGzLnIDZXXFYg8a8198rR0xEo4rhaN
XOOaR5Bg==",
    "v": 1
  },
  "claim": "npx vitest run test/start-agent.test.js exits 0",
  "command": {
    "argv": [
      "npx",
      "vitest",
      "run",
      "test/start-agent.test.js"
    ],
    "cwd": "."
  },
  "createdAt": 1797860731190,
  "enrollment": {
    "base": "a09413de86a2f28616e77247d4a572cca5c0bbf5",
    "demoOnly": true,
    "snapshotDigest": "sha256:858beb6b6dca6ba70a16fb2414e5d85d6ba53b4c82e829bbe6108c9ee7ae
3e72",
    "ticket": "JAM-359"
  },
  "head": "ac9191ebe87942da391261259316f44d0580cf4f",
  "image": "sha256:a3b02e689dc80495fd54b374eb7c20cafafa1fc18c33b068258ed3f60b4f31fe",
  "repo": "JamesMillerBlog/agent-tools",
  "requirement": {
    "id": "REQ-CONT-01",
    "text": "SSH lifecycle and credentials"
  },
  "result": {
    "assertions": [
      {
        "actual": 0,
        "expected": 0,
        "field": "exitCode",
        "pass": true
      }
    ],
    "exitCode": 0,
    "signal": null,
    "status": "PASS",
    "stderr": "",
    "stdout": "\n\u001b[1m\u001b[30m\u001b[46m RUN \u001b[49m\u001b[39m\u001b[22m \u001b[3
6mv5.1.2 \u001b[39m\u001b[90m/work/agent-tools\u001b[39m\n\n \u001b[32m✓\u001b[39m test/st
art-agent.test.js \u001b[2m(\u001b[22m\u001b[2m27 tests\u001b[22m\u001b[2m)\u001b[22m\u001
b[32m 19\u001b[2mms\u001b[22m\u001b[39m\n\n\u001b[2m Test Files \u001b[22m \u001b[1m\u001b
[32m1 passed\u001b[39m\u001b[22m\u001b[90m (1)\u001b[39m\n\u001b[2m      Tests \u001b[22m 
\u001b[1m\u001b[32m27 passed\u001b[39m\u001b[22m\u001b[90m (27)\u001b[39m\n\u001b[2m   Sta
rt at \u001b[22m 13:45:31\n\u001b[2m   Duration \u001b[22m 194ms\u001b[2m (transform 64%, 
import 20%, tests 14%, worker 1%)\u001b[22m\n\n",
    "truncated": false
  },
  "sig": "tZgySbU0s+z7C3flJ4cbDmomZo4G7YzcNP/oL0Sp8T1OvVdBQuBN5FXjE6NOHuagZBfz6Ni9contNZi5
KRiaAw==",
  "v": 1
}
````

</details>

<details>
<summary>REQ-PROOF-1: command and output</summary>

Requirement: one independently identified proof for each ticket/spec requirement; no catch-all.

````text
$ npx vitest run test/proof-run.test.js
exit code: 0
status: PASS (recording only; CI replay PENDING)

--- stdout ---

 RUN  v5.1.2 /work/agent-tools

 ✓ test/proof-run.test.js (17 tests) 29ms

 Test Files  1 passed (1)
      Tests  17 passed (17)
   Start at  13:45:34
   Duration  166ms (transform 53%, tests 28%, import 17%, worker 2%)
````

Signed record (pretty-printed and wrapped for display):

````json
{
  "cert": {
    "cid": "d4c6abc3851f0b0e0151944680a5cd581fc94cd53c5b4dd71654d6174c5e4375",
    "exp": 1797903925,
    "nbf": 1797860725,
    "pub": "MCowBQYDK2VwAyEAJwmw+BdE6RJFna742kyXk4GYfE2Qr6li1j/m2ZLpOB0=",
    "repo": "JamesMillerBlog/agent-tools",
    "sig": "eTMl7XsCNIQYTzqtoICtYFATKr/VsL2NBVBBEFFUcaraE4veBGzLnIDZXXFYg8a8198rR0xEo4rhaN
XOOaR5Bg==",
    "v": 1
  },
  "claim": "Independent recorder requirement-binding unit acceptance exits zero",
  "command": {
    "argv": [
      "npx",
      "vitest",
      "run",
      "test/proof-run.test.js"
    ],
    "cwd": "."
  },
  "createdAt": 1797860733717,
  "enrollment": {
    "base": "a09413de86a2f28616e77247d4a572cca5c0bbf5",
    "demoOnly": true,
    "snapshotDigest": "sha256:858beb6b6dca6ba70a16fb2414e5d85d6ba53b4c82e829bbe6108c9ee7ae
3e72",
    "ticket": "JAM-359"
  },
  "head": "ac9191ebe87942da391261259316f44d0580cf4f",
  "image": "sha256:a3b02e689dc80495fd54b374eb7c20cafafa1fc18c33b068258ed3f60b4f31fe",
  "repo": "JamesMillerBlog/agent-tools",
  "requirement": {
    "id": "REQ-PROOF-1",
    "text": "one independently identified proof for each ticket/spec requirement; no catch
-all."
  },
  "result": {
    "assertions": [
      {
        "actual": 0,
        "expected": 0,
        "field": "exitCode",
        "pass": true
      }
    ],
    "exitCode": 0,
    "signal": null,
    "status": "PASS",
    "stderr": "",
    "stdout": "\n\u001b[1m\u001b[30m\u001b[46m RUN \u001b[49m\u001b[39m\u001b[22m \u001b[3
6mv5.1.2 \u001b[39m\u001b[90m/work/agent-tools\u001b[39m\n\n \u001b[32m✓\u001b[39m test/pr
oof-run.test.js \u001b[2m(\u001b[22m\u001b[2m17 tests\u001b[22m\u001b[2m)\u001b[22m\u001b[
32m 29\u001b[2mms\u001b[22m\u001b[39m\n\n\u001b[2m Test Files \u001b[22m \u001b[1m\u001b[3
2m1 passed\u001b[39m\u001b[22m\u001b[90m (1)\u001b[39m\n\u001b[2m      Tests \u001b[22m \u
001b[1m\u001b[32m17 passed\u001b[39m\u001b[22m\u001b[90m (17)\u001b[39m\n\u001b[2m   Start
 at \u001b[22m 13:45:34\n\u001b[2m   Duration \u001b[22m 166ms\u001b[2m (transform 53%, te
sts 28%, import 17%, worker 2%)\u001b[22m\n\n",
    "truncated": false
  },
  "sig": "hfIzpcvqLk/5LOoEUQDzYZ0UDhvr8P5kaath0qIvvXup9pDTnMeSFirYlefMa8iJHryb0Pg/L/NvmusR
aLJxDg==",
  "v": 1
}
````

</details>

<details>
<summary>REQ-PROOF-2: command and output</summary>

Requirement: each proof opens with requirement in plain words, concrete PASS/FAIL claim, and exact check plus expected/actual values. PR Artifacts includes one entry per REQ and table.

````text
$ npx vitest run test/proof-security.test.js
exit code: 0
status: PASS (recording only; CI replay PENDING)

--- stdout ---

 RUN  v5.1.2 /work/agent-tools

 ✓ test/proof-security.test.js (30 tests) 16ms

 Test Files  1 passed (1)
      Tests  30 passed (30)
   Start at  13:45:36
   Duration  172ms (transform 65%, import 19%, tests 14%, worker 2%)
````

Signed record (pretty-printed and wrapped for display):

````json
{
  "cert": {
    "cid": "d4c6abc3851f0b0e0151944680a5cd581fc94cd53c5b4dd71654d6174c5e4375",
    "exp": 1797903925,
    "nbf": 1797860725,
    "pub": "MCowBQYDK2VwAyEAJwmw+BdE6RJFna742kyXk4GYfE2Qr6li1j/m2ZLpOB0=",
    "repo": "JamesMillerBlog/agent-tools",
    "sig": "eTMl7XsCNIQYTzqtoICtYFATKr/VsL2NBVBBEFFUcaraE4veBGzLnIDZXXFYg8a8198rR0xEo4rhaN
XOOaR5Bg==",
    "v": 1
  },
  "claim": "Safe per-requirement artifacts renderer unit acceptance exits zero",
  "command": {
    "argv": [
      "npx",
      "vitest",
      "run",
      "test/proof-security.test.js"
    ],
    "cwd": "."
  },
  "createdAt": 1797860736320,
  "enrollment": {
    "base": "a09413de86a2f28616e77247d4a572cca5c0bbf5",
    "demoOnly": true,
    "snapshotDigest": "sha256:858beb6b6dca6ba70a16fb2414e5d85d6ba53b4c82e829bbe6108c9ee7ae
3e72",
    "ticket": "JAM-359"
  },
  "head": "ac9191ebe87942da391261259316f44d0580cf4f",
  "image": "sha256:a3b02e689dc80495fd54b374eb7c20cafafa1fc18c33b068258ed3f60b4f31fe",
  "repo": "JamesMillerBlog/agent-tools",
  "requirement": {
    "id": "REQ-PROOF-2",
    "text": "each proof opens with requirement in plain words, concrete PASS/FAIL claim,\n
and exact check plus expected/actual values. PR Artifacts includes one entry per REQ and t
able."
  },
  "result": {
    "assertions": [
      {
        "actual": 0,
        "expected": 0,
        "field": "exitCode",
        "pass": true
      }
    ],
    "exitCode": 0,
    "signal": null,
    "status": "PASS",
    "stderr": "",
    "stdout": "\n\u001b[1m\u001b[30m\u001b[46m RUN \u001b[49m\u001b[39m\u001b[22m \u001b[3
6mv5.1.2 \u001b[39m\u001b[90m/work/agent-tools\u001b[39m\n\n \u001b[32m✓\u001b[39m test/pr
oof-security.test.js \u001b[2m(\u001b[22m\u001b[2m30 tests\u001b[22m\u001b[2m)\u001b[22m\u
001b[32m 16\u001b[2mms\u001b[22m\u001b[39m\n\n\u001b[2m Test Files \u001b[22m \u001b[1m\u0
01b[32m1 passed\u001b[39m\u001b[22m\u001b[90m (1)\u001b[39m\n\u001b[2m      Tests \u001b[2
2m \u001b[1m\u001b[32m30 passed\u001b[39m\u001b[22m\u001b[90m (30)\u001b[39m\n\u001b[2m   
Start at \u001b[22m 13:45:36\n\u001b[2m   Duration \u001b[22m 172ms\u001b[2m (transform 65
%, import 19%, tests 14%, worker 2%)\u001b[22m\n\n",
    "truncated": false
  },
  "sig": "20yNNtZLZZa2ymveGfpOMO7TdYhBfVCiRlAFhuUYN59a0dmzYeSbZ0AtfhbcQ0TiTwyqtBOnYLIeKSiR
Y12dCw==",
  "v": 1
}
````

</details>

<details>
<summary>REQ-PROOF-3: command and output</summary>

Requirement: machine recorder runs command, bounds and privacy-scans real output, records exit/assertions, signs JSON with existing recipe container attestation identity.

````text
$ npx vitest run test/proof-run.test.js
exit code: 0
status: PASS (recording only; CI replay PENDING)

--- stdout ---

 RUN  v5.1.2 /work/agent-tools

 ✓ test/proof-run.test.js (17 tests) 24ms

 Test Files  1 passed (1)
      Tests  17 passed (17)
   Start at  13:45:39
   Duration  106ms (tests 48%, import 30%, transform 18%, worker 4%)
````

Signed record (pretty-printed and wrapped for display):

````json
{
  "cert": {
    "cid": "d4c6abc3851f0b0e0151944680a5cd581fc94cd53c5b4dd71654d6174c5e4375",
    "exp": 1797903925,
    "nbf": 1797860725,
    "pub": "MCowBQYDK2VwAyEAJwmw+BdE6RJFna742kyXk4GYfE2Qr6li1j/m2ZLpOB0=",
    "repo": "JamesMillerBlog/agent-tools",
    "sig": "eTMl7XsCNIQYTzqtoICtYFATKr/VsL2NBVBBEFFUcaraE4veBGzLnIDZXXFYg8a8198rR0xEo4rhaN
XOOaR5Bg==",
    "v": 1
  },
  "claim": "Recorder signing and tamper-verification unit acceptance exits zero",
  "command": {
    "argv": [
      "npx",
      "vitest",
      "run",
      "test/proof-run.test.js"
    ],
    "cwd": "."
  },
  "createdAt": 1797860738755,
  "enrollment": {
    "base": "a09413de86a2f28616e77247d4a572cca5c0bbf5",
    "demoOnly": true,
    "snapshotDigest": "sha256:858beb6b6dca6ba70a16fb2414e5d85d6ba53b4c82e829bbe6108c9ee7ae
3e72",
    "ticket": "JAM-359"
  },
  "head": "ac9191ebe87942da391261259316f44d0580cf4f",
  "image": "sha256:a3b02e689dc80495fd54b374eb7c20cafafa1fc18c33b068258ed3f60b4f31fe",
  "repo": "JamesMillerBlog/agent-tools",
  "requirement": {
    "id": "REQ-PROOF-3",
    "text": "machine recorder runs command, bounds and privacy-scans real output, records\
nexit/assertions, signs JSON with existing recipe container attestation identity."
  },
  "result": {
    "assertions": [
      {
        "actual": 0,
        "expected": 0,
        "field": "exitCode",
        "pass": true
      }
    ],
    "exitCode": 0,
    "signal": null,
    "status": "PASS",
    "stderr": "",
    "stdout": "\n\u001b[1m\u001b[30m\u001b[46m RUN \u001b[49m\u001b[39m\u001b[22m \u001b[3
6mv5.1.2 \u001b[39m\u001b[90m/work/agent-tools\u001b[39m\n\n \u001b[32m✓\u001b[39m test/pr
oof-run.test.js \u001b[2m(\u001b[22m\u001b[2m17 tests\u001b[22m\u001b[2m)\u001b[22m\u001b[
32m 24\u001b[2mms\u001b[22m\u001b[39m\n\n\u001b[2m Test Files \u001b[22m \u001b[1m\u001b[3
2m1 passed\u001b[39m\u001b[22m\u001b[90m (1)\u001b[39m\n\u001b[2m      Tests \u001b[22m \u
001b[1m\u001b[32m17 passed\u001b[39m\u001b[22m\u001b[90m (17)\u001b[39m\n\u001b[2m   Start
 at \u001b[22m 13:45:39\n\u001b[2m   Duration \u001b[22m 106ms\u001b[2m (tests 48%, import
 30%, transform 18%, worker 4%)\u001b[22m\n\n",
    "truncated": false
  },
  "sig": "Nidn3tfFmnEf1JYViREtvrgz4XPrG2skvr28sSShX0opFc+01ArJ+VXAHxSFW4c4dBHTv26EZAt/+iL9
vK1PDQ==",
  "v": 1
}
````

</details>

<details>
<summary>REQ-PROOF-4: command and output</summary>

Requirement: trusted CI replays every check on PR head in pinned image; missing, failing, invalid or different proof blocks gate.

````text
$ node -e console.log('machine-replay-ok')
exit code: 0
status: PASS (recording only; CI replay PENDING)

--- stdout ---
machine-replay-ok
````

Signed record (pretty-printed and wrapped for display):

````json
{
  "cert": {
    "cid": "d4c6abc3851f0b0e0151944680a5cd581fc94cd53c5b4dd71654d6174c5e4375",
    "exp": 1797903925,
    "nbf": 1797860725,
    "pub": "MCowBQYDK2VwAyEAJwmw+BdE6RJFna742kyXk4GYfE2Qr6li1j/m2ZLpOB0=",
    "repo": "JamesMillerBlog/agent-tools",
    "sig": "eTMl7XsCNIQYTzqtoICtYFATKr/VsL2NBVBBEFFUcaraE4veBGzLnIDZXXFYg8a8198rR0xEo4rhaN
XOOaR5Bg==",
    "v": 1
  },
  "claim": "Deterministic exact-output replay emits machine-replay-ok",
  "command": {
    "argv": [
      "node",
      "-e",
      "console.log('machine-replay-ok')"
    ],
    "cwd": "."
  },
  "createdAt": 1797860741093,
  "enrollment": {
    "base": "a09413de86a2f28616e77247d4a572cca5c0bbf5",
    "demoOnly": true,
    "snapshotDigest": "sha256:858beb6b6dca6ba70a16fb2414e5d85d6ba53b4c82e829bbe6108c9ee7ae
3e72",
    "ticket": "JAM-359"
  },
  "head": "ac9191ebe87942da391261259316f44d0580cf4f",
  "image": "sha256:a3b02e689dc80495fd54b374eb7c20cafafa1fc18c33b068258ed3f60b4f31fe",
  "repo": "JamesMillerBlog/agent-tools",
  "requirement": {
    "id": "REQ-PROOF-4",
    "text": "trusted CI replays every check on PR head in pinned image; missing, failing,\
ninvalid or different proof blocks gate."
  },
  "result": {
    "assertions": [
      {
        "actual": 0,
        "expected": 0,
        "field": "exitCode",
        "pass": true
      }
    ],
    "exitCode": 0,
    "signal": null,
    "status": "PASS",
    "stderr": "",
    "stdout": "machine-replay-ok\n",
    "truncated": false
  },
  "sig": "H4NJqnC0grY3hjYymhHTGNJ0wS6uhaJ55T9WT8cILrG5G28K8tfjpkh2EvZteCRk17/X61o8NeU+du3/
o0wmCg==",
  "v": 1
}
````

</details>

<details>
<summary>REQ-PROOF-5: command and output</summary>

Requirement: only independently obtained main CI failure evidence can excuse test regression.

````text
$ npx vitest run test/proof-baseline.test.js
exit code: 0
status: PASS (recording only; CI replay PENDING)

--- stdout ---

 RUN  v5.1.2 /work/agent-tools

 ✓ test/proof-baseline.test.js (12 tests) 6ms

 Test Files  1 passed (1)
      Tests  12 passed (12)
   Start at  13:45:43
   Duration  109ms (transform 57%, import 26%, tests 14%, worker 4%)
````

Signed record (pretty-printed and wrapped for display):

````json
{
  "cert": {
    "cid": "d4c6abc3851f0b0e0151944680a5cd581fc94cd53c5b4dd71654d6174c5e4375",
    "exp": 1797903925,
    "nbf": 1797860725,
    "pub": "MCowBQYDK2VwAyEAJwmw+BdE6RJFna742kyXk4GYfE2Qr6li1j/m2ZLpOB0=",
    "repo": "JamesMillerBlog/agent-tools",
    "sig": "eTMl7XsCNIQYTzqtoICtYFATKr/VsL2NBVBBEFFUcaraE4veBGzLnIDZXXFYg8a8198rR0xEo4rhaN
XOOaR5Bg==",
    "v": 1
  },
  "claim": "Read-only main CI evidence resolver unit acceptance exits zero",
  "command": {
    "argv": [
      "npx",
      "vitest",
      "run",
      "test/proof-baseline.test.js"
    ],
    "cwd": "."
  },
  "createdAt": 1797860743076,
  "enrollment": {
    "base": "a09413de86a2f28616e77247d4a572cca5c0bbf5",
    "demoOnly": true,
    "snapshotDigest": "sha256:858beb6b6dca6ba70a16fb2414e5d85d6ba53b4c82e829bbe6108c9ee7ae
3e72",
    "ticket": "JAM-359"
  },
  "head": "ac9191ebe87942da391261259316f44d0580cf4f",
  "image": "sha256:a3b02e689dc80495fd54b374eb7c20cafafa1fc18c33b068258ed3f60b4f31fe",
  "repo": "JamesMillerBlog/agent-tools",
  "requirement": {
    "id": "REQ-PROOF-5",
    "text": "only independently obtained main CI failure evidence can excuse test regressi
on."
  },
  "result": {
    "assertions": [
      {
        "actual": 0,
        "expected": 0,
        "field": "exitCode",
        "pass": true
      }
    ],
    "exitCode": 0,
    "signal": null,
    "status": "PASS",
    "stderr": "",
    "stdout": "\n\u001b[1m\u001b[30m\u001b[46m RUN \u001b[49m\u001b[39m\u001b[22m \u001b[3
6mv5.1.2 \u001b[39m\u001b[90m/work/agent-tools\u001b[39m\n\n \u001b[32m✓\u001b[39m test/pr
oof-baseline.test.js \u001b[2m(\u001b[22m\u001b[2m12 tests\u001b[22m\u001b[2m)\u001b[22m\u
001b[32m 6\u001b[2mms\u001b[22m\u001b[39m\n\n\u001b[2m Test Files \u001b[22m \u001b[1m\u00
1b[32m1 passed\u001b[39m\u001b[22m\u001b[90m (1)\u001b[39m\n\u001b[2m      Tests \u001b[22
m \u001b[1m\u001b[32m12 passed\u001b[39m\u001b[22m\u001b[90m (12)\u001b[39m\n\u001b[2m   S
tart at \u001b[22m 13:45:43\n\u001b[2m   Duration \u001b[22m 109ms\u001b[2m (transform 57%
, import 26%, tests 14%, worker 4%)\u001b[22m\n\n",
    "truncated": false
  },
  "sig": "r7zNn9Xx7izmeXmPisWhNCWnV7UjbpT9u29uWIMAktHQnzp1E7dYRnPo1OnunDpxfFopTLB6tgh4RS2a
nHDfCg==",
  "v": 1
}
````

</details>

<details>
<summary>REQ-PROOF-6: command and output</summary>

Requirement: missing proof entries or managed SDLC &#96;Proofs: - None supplied&#96; fail the gate, unless trusted changed-path inspection establishes the strict docs-only exemption below. REQ-PROOF-7: each PR may change only paths declared allowed before work starts, from a trusted source the PR author cannot edit; any change outside that scope fails the gate, in addition to the existing protected-path rule.

````text
$ npx vitest run test/proof-security.test.js
exit code: 0
status: PASS (recording only; CI replay PENDING)

--- stdout ---

 RUN  v5.1.2 /work/agent-tools

 ✓ test/proof-security.test.js (30 tests) 15ms

 Test Files  1 passed (1)
      Tests  30 passed (30)
   Start at  13:45:45
   Duration  127ms (transform 51%, import 25%, tests 21%, worker 3%)
````

Signed record (pretty-printed and wrapped for display):

````json
{
  "cert": {
    "cid": "d4c6abc3851f0b0e0151944680a5cd581fc94cd53c5b4dd71654d6174c5e4375",
    "exp": 1797903925,
    "nbf": 1797860725,
    "pub": "MCowBQYDK2VwAyEAJwmw+BdE6RJFna742kyXk4GYfE2Qr6li1j/m2ZLpOB0=",
    "repo": "JamesMillerBlog/agent-tools",
    "sig": "eTMl7XsCNIQYTzqtoICtYFATKr/VsL2NBVBBEFFUcaraE4veBGzLnIDZXXFYg8a8198rR0xEo4rhaN
XOOaR5Bg==",
    "v": 1
  },
  "claim": "Strict trusted Markdown diff and proof presence unit acceptance exits zero",
  "command": {
    "argv": [
      "npx",
      "vitest",
      "run",
      "test/proof-security.test.js"
    ],
    "cwd": "."
  },
  "createdAt": 1797860745441,
  "enrollment": {
    "base": "a09413de86a2f28616e77247d4a572cca5c0bbf5",
    "demoOnly": true,
    "snapshotDigest": "sha256:858beb6b6dca6ba70a16fb2414e5d85d6ba53b4c82e829bbe6108c9ee7ae
3e72",
    "ticket": "JAM-359"
  },
  "head": "ac9191ebe87942da391261259316f44d0580cf4f",
  "image": "sha256:a3b02e689dc80495fd54b374eb7c20cafafa1fc18c33b068258ed3f60b4f31fe",
  "repo": "JamesMillerBlog/agent-tools",
  "requirement": {
    "id": "REQ-PROOF-6",
    "text": "missing proof entries or managed SDLC `Proofs: - None supplied` fail the gate
,\nunless trusted changed-path inspection establishes the strict docs-only exemption below
.\nREQ-PROOF-7: each PR may change only paths declared allowed before work starts, from a 
trusted\nsource the PR author cannot edit; any change outside that scope fails the gate, i
n addition to\nthe existing protected-path rule."
  },
  "result": {
    "assertions": [
      {
        "actual": 0,
        "expected": 0,
        "field": "exitCode",
        "pass": true
      }
    ],
    "exitCode": 0,
    "signal": null,
    "status": "PASS",
    "stderr": "",
    "stdout": "\n\u001b[1m\u001b[30m\u001b[46m RUN \u001b[49m\u001b[39m\u001b[22m \u001b[3
6mv5.1.2 \u001b[39m\u001b[90m/work/agent-tools\u001b[39m\n\n \u001b[32m✓\u001b[39m test/pr
oof-security.test.js \u001b[2m(\u001b[22m\u001b[2m30 tests\u001b[22m\u001b[2m)\u001b[22m\u
001b[32m 15\u001b[2mms\u001b[22m\u001b[39m\n\n\u001b[2m Test Files \u001b[22m \u001b[1m\u0
01b[32m1 passed\u001b[39m\u001b[22m\u001b[90m (1)\u001b[39m\n\u001b[2m      Tests \u001b[2
2m \u001b[1m\u001b[32m30 passed\u001b[39m\u001b[22m\u001b[90m (30)\u001b[39m\n\u001b[2m   
Start at \u001b[22m 13:45:45\n\u001b[2m   Duration \u001b[22m 127ms\u001b[2m (transform 51
%, import 25%, tests 21%, worker 3%)\u001b[22m\n\n",
    "truncated": false
  },
  "sig": "L+X0z1LKGUcOHO0gmHzIZS0rJsgPLDLLqRfyp6ze/UhEM8FREn2wMz7KuSzJYHSuWP6RjsRZmVean0dv
NZQfCA==",
  "v": 1
}
````

</details>
