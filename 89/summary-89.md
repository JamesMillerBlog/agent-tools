| Requirement | PASS/FAIL | How verified | Signed record |
| --- | --- | --- | --- |
| fill-digest validates/rewrites idempotently and refuses bad digests. | ✅ PASS | DEMO-ONLY activation fill check passes; not production-trusted | record 08d2fab24908 (in details) |
| enrollment file passes the real loader with the real snapshotDigest check. | ✅ PASS | DEMO-ONLY activation enrollment check passes; not production-trusted | record 8f2636c6cea8 (in details) |
| bundle applies cleanly on a temp copy of main. | ✅ PASS | DEMO-ONLY activation bundle check passes; not production-trusted | record 320e912216ac (in details) |

Files changed: all within allowed scope: n/a (not enforced yet)

<details>
<summary>REQ-ACTIVATION-01: command and output</summary>

Requirement: fill-digest validates/rewrites idempotently and refuses bad digests.

````text
$ node patches/proofs-activation/check.mjs fill
exit code: 0
status: PASS (recording only; CI replay PENDING)

--- stdout ---
PASS fill; DEMO-ONLY; not production-trusted
````

Signed record (pretty-printed and wrapped for display):

````json
{
  "cert": {
    "cid": "e07ddf5067fab98dbb20106ad0ca72b6aea1d08e5a66c4d14a4f8340d0562fc5",
    "exp": 1797905041,
    "nbf": 1797861841,
    "pub": "MCowBQYDK2VwAyEAiCSRIiscRCFFHM3a9epcryr2AQrdbMcKgz/iAiDnTmo=",
    "repo": "JamesMillerBlog/agent-tools",
    "sig": "MIPIzBZfRw45XvY2KL/ELHkMTCRag84jxKHU3WQ8hz2KOuEJm+xahyu5nd+No76lnnq1qK82HW9PKG
fsmVNPBg==",
    "v": 1
  },
  "claim": "DEMO-ONLY activation fill check passes; not production-trusted",
  "command": {
    "argv": [
      "node",
      "patches/proofs-activation/check.mjs",
      "fill"
    ],
    "cwd": "."
  },
  "createdAt": 1797862267053,
  "enrollment": {
    "base": "eca277cda433653868f028218bb609a4ea385df5",
    "demoOnly": true,
    "snapshotDigest": "sha256:1c7d74d917edde89ebd92a40aeddd74b4bfc843b519d8960fc0ab715c6f0
3d62",
    "ticket": "JAM-359"
  },
  "head": "96b46a7b741901cf04ca9f240ad3515d62af192b",
  "image": "sha256:483ffb2ebe23d5a09dac74db8efd7a61ff747d25042e4826bb3f947fc91697da",
  "repo": "JamesMillerBlog/agent-tools",
  "requirement": {
    "id": "REQ-ACTIVATION-01",
    "text": "fill-digest validates/rewrites idempotently and refuses bad digests."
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
    "stdout": "PASS fill; DEMO-ONLY; not production-trusted\n",
    "truncated": false
  },
  "sig": "XfQpcct/32LbAlQi5bkhjs0N+/sUa78vtUwG5qi+ohLy6TOE2W6eRBzAGpjvcq2EfOvoT7GQaN6uNGMk
xZwxCw==",
  "v": 1
}
````

</details>

<details>
<summary>REQ-ACTIVATION-02: command and output</summary>

Requirement: enrollment file passes the real loader with the real snapshotDigest check.

````text
$ node patches/proofs-activation/check.mjs enrollment
exit code: 0
status: PASS (recording only; CI replay PENDING)

--- stdout ---
PASS enrollment; DEMO-ONLY; not production-trusted
````

Signed record (pretty-printed and wrapped for display):

````json
{
  "cert": {
    "cid": "e07ddf5067fab98dbb20106ad0ca72b6aea1d08e5a66c4d14a4f8340d0562fc5",
    "exp": 1797905041,
    "nbf": 1797861841,
    "pub": "MCowBQYDK2VwAyEAiCSRIiscRCFFHM3a9epcryr2AQrdbMcKgz/iAiDnTmo=",
    "repo": "JamesMillerBlog/agent-tools",
    "sig": "MIPIzBZfRw45XvY2KL/ELHkMTCRag84jxKHU3WQ8hz2KOuEJm+xahyu5nd+No76lnnq1qK82HW9PKG
fsmVNPBg==",
    "v": 1
  },
  "claim": "DEMO-ONLY activation enrollment check passes; not production-trusted",
  "command": {
    "argv": [
      "node",
      "patches/proofs-activation/check.mjs",
      "enrollment"
    ],
    "cwd": "."
  },
  "createdAt": 1797862269881,
  "enrollment": {
    "base": "eca277cda433653868f028218bb609a4ea385df5",
    "demoOnly": true,
    "snapshotDigest": "sha256:1c7d74d917edde89ebd92a40aeddd74b4bfc843b519d8960fc0ab715c6f0
3d62",
    "ticket": "JAM-359"
  },
  "head": "96b46a7b741901cf04ca9f240ad3515d62af192b",
  "image": "sha256:483ffb2ebe23d5a09dac74db8efd7a61ff747d25042e4826bb3f947fc91697da",
  "repo": "JamesMillerBlog/agent-tools",
  "requirement": {
    "id": "REQ-ACTIVATION-02",
    "text": "enrollment file passes the real loader with the real snapshotDigest check."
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
    "stdout": "PASS enrollment; DEMO-ONLY; not production-trusted\n",
    "truncated": false
  },
  "sig": "ND2iHGhXhjHSCUqjfY7RDgniHcKRrSZ85tsNInisCLrqo7zeGDD5NaoYRh6ukeAW4qZh6UrGwL7gIO9q
yRLyAQ==",
  "v": 1
}
````

</details>

<details>
<summary>REQ-ACTIVATION-03: command and output</summary>

Requirement: bundle applies cleanly on a temp copy of main.

````text
$ node patches/proofs-activation/check.mjs bundle
exit code: 0
status: PASS (recording only; CI replay PENDING)

--- stdout ---
PASS bundle; DEMO-ONLY; not production-trusted
````

Signed record (pretty-printed and wrapped for display):

````json
{
  "cert": {
    "cid": "e07ddf5067fab98dbb20106ad0ca72b6aea1d08e5a66c4d14a4f8340d0562fc5",
    "exp": 1797905041,
    "nbf": 1797861841,
    "pub": "MCowBQYDK2VwAyEAiCSRIiscRCFFHM3a9epcryr2AQrdbMcKgz/iAiDnTmo=",
    "repo": "JamesMillerBlog/agent-tools",
    "sig": "MIPIzBZfRw45XvY2KL/ELHkMTCRag84jxKHU3WQ8hz2KOuEJm+xahyu5nd+No76lnnq1qK82HW9PKG
fsmVNPBg==",
    "v": 1
  },
  "claim": "DEMO-ONLY activation bundle check passes; not production-trusted",
  "command": {
    "argv": [
      "node",
      "patches/proofs-activation/check.mjs",
      "bundle"
    ],
    "cwd": "."
  },
  "createdAt": 1797862272121,
  "enrollment": {
    "base": "eca277cda433653868f028218bb609a4ea385df5",
    "demoOnly": true,
    "snapshotDigest": "sha256:1c7d74d917edde89ebd92a40aeddd74b4bfc843b519d8960fc0ab715c6f0
3d62",
    "ticket": "JAM-359"
  },
  "head": "96b46a7b741901cf04ca9f240ad3515d62af192b",
  "image": "sha256:483ffb2ebe23d5a09dac74db8efd7a61ff747d25042e4826bb3f947fc91697da",
  "repo": "JamesMillerBlog/agent-tools",
  "requirement": {
    "id": "REQ-ACTIVATION-03",
    "text": "bundle applies cleanly on a temp copy of main."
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
    "stdout": "PASS bundle; DEMO-ONLY; not production-trusted\n",
    "truncated": false
  },
  "sig": "+VBnKH749FAVwNZS6l9wzP4Y5GopVvhheXbb00ZgLKNRvsBZ6mgsY17Wmyruow9jMmTOA8GmMrELCjdr
v8vTAQ==",
  "v": 1
}
````

</details>
