| Requirement | PASS/FAIL | How verified | Signed record |
| --- | --- | --- | --- |
| Run Keith checks through an explicit paired-environment Orca terminal, preserve correlation and real exit r... | ✅ PASS | keith-computer-lib tests: 104 of 104 pass | record e9ccf948a5e7 (in details) |

Files changed: all within allowed scope: n/a (not enforced yet)

<details>
<summary>REQ-KEITH-04: command and output</summary>

Requirement: Run Keith checks through an explicit paired-environment Orca terminal, preserve correlation and real exit results, bound waiting, close terminal on failure, retain explicit Docker fallback.

````text
$ node node_modules/vitest/vitest.mjs run test/keith-computer-lib.test.js test/keith-compu
ter-spec.test.js test/keith-observer-context.test.js
exit code: 0
status: PASS (recording only; CI replay PENDING)

--- stdout ---

 RUN  v5.1.2 /work/agent-tools

 ✓ test/keith-computer-spec.test.js (66 tests) 20ms
 ✓ test/keith-observer-context.test.js (11 tests) 11ms
 ✓ test/keith-computer-lib.test.js (27 tests) 23ms

 Test Files  3 passed (3)
      Tests  104 passed (104)
   Start at  14:10:56
   Duration  167ms (import 40%, transform 39%, tests 20%, worker 2%)
````

Signed record (pretty-printed and wrapped for display):

````json
{
  "cert": {
    "cid": "6347aceeab6f3007b9ce4d1d8416effdee5549061ce13a77fca36fb358e96a54",
    "exp": 1797905148,
    "nbf": 1797861948,
    "pub": "MCowBQYDK2VwAyEAw0Bnb7NCOrZz+NZcbrbHGPWfnfhlLbmzbMTE8Lws1oY=",
    "repo": "JamesMillerBlog/agent-tools",
    "sig": "mRH3UOcY7IPu9dwJMLzafqK8oQPB6iDS1OBUOJmeN0VVvHzH1BbgafsNF/3AZ0J2W/NUTJcOjVRKZv
8Y83BGCQ==",
    "v": 1
  },
  "claim": "Demo-only injected acceptance tests verify supervised Keith check transport an
d fail-closed results; no production enrollment exists.",
  "command": {
    "argv": [
      "node",
      "node_modules/vitest/vitest.mjs",
      "run",
      "test/keith-computer-lib.test.js",
      "test/keith-computer-spec.test.js",
      "test/keith-observer-context.test.js"
    ],
    "cwd": "."
  },
  "createdAt": 1797862255755,
  "enrollment": {
    "base": "eca277cda433653868f028218bb609a4ea385df5",
    "demoOnly": true,
    "snapshotDigest": "sha256:e11eec88f6d78881c24c49db68a66741bc1347419b7059fee835d6556208
dda1",
    "ticket": "JAM-358"
  },
  "head": "3db92bd8d53c6944d9755a184ae96cb4608df638",
  "image": "sha256:a3b02e689dc80495fd54b374eb7c20cafafa1fc18c33b068258ed3f60b4f31fe",
  "repo": "JamesMillerBlog/agent-tools",
  "requirement": {
    "id": "REQ-KEITH-04",
    "text": "Run Keith checks through an explicit paired-environment Orca terminal, preser
ve correlation and real exit results, bound waiting, close terminal on failure, retain exp
licit Docker fallback."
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
6mv5.1.2 \u001b[39m\u001b[90m/work/agent-tools\u001b[39m\n\n \u001b[32m✓\u001b[39m test/ke
ith-computer-spec.test.js \u001b[2m(\u001b[22m\u001b[2m66 tests\u001b[22m\u001b[2m)\u001b[
22m\u001b[32m 20\u001b[2mms\u001b[22m\u001b[39m\n \u001b[32m✓\u001b[39m test/keith-observe
r-context.test.js \u001b[2m(\u001b[22m\u001b[2m11 tests\u001b[22m\u001b[2m)\u001b[22m\u001
b[32m 11\u001b[2mms\u001b[22m\u001b[39m\n \u001b[32m✓\u001b[39m test/keith-computer-lib.te
st.js \u001b[2m(\u001b[22m\u001b[2m27 tests\u001b[22m\u001b[2m)\u001b[22m\u001b[32m 23\u00
1b[2mms\u001b[22m\u001b[39m\n\n\u001b[2m Test Files \u001b[22m \u001b[1m\u001b[32m3 passed
\u001b[39m\u001b[22m\u001b[90m (3)\u001b[39m\n\u001b[2m      Tests \u001b[22m \u001b[1m\u0
01b[32m104 passed\u001b[39m\u001b[22m\u001b[90m (104)\u001b[39m\n\u001b[2m   Start at \u00
1b[22m 14:10:56\n\u001b[2m   Duration \u001b[22m 167ms\u001b[2m (import 40%, transform 39%
, tests 20%, worker 2%)\u001b[22m\n\n",
    "truncated": false
  },
  "sig": "Ixiyv1KlNofzYubQK6DzbhQptxpEZVAgWQarw/ovn6BcIFwiqcVpBI/4k7TcCPD7u80mJ2jA8OiJTHbH
qBRYCQ==",
  "v": 1
}
````

</details>
