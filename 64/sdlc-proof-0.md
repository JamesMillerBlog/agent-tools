# JAM-361 shepherd acceptance specification proof

Source commit: ee02dffac4f28ade492c0b1f2c6e7de9dd624d82.
Only docs/pr-blocked-investigation.md, docs/pr-shepherd-design.md and test/pr-shepherd-spec.test.js changed. No feature implementation, locked-path edit, workflow dispatch, merge or settings mutation.

## Final committed source, full suite

Executed with shell pipefail:

```sh
git archive ee02dffac4f28ade492c0b1f2c6e7de9dd624d82 | docker run --rm -i --user agent --workdir /tmp sha256:a3b02e689dc80495fd54b374eb7c20cafafa1fc18c33b068258ed3f60b4f31fe sh -ec 'mkdir /tmp/shepherd-final; cd /tmp/shepherd-final; tar -xf -; node --version; npm ci --ignore-scripts; npm test'
```

Observed exit code: 0.
Node v22.19.0, Vitest v5.1.2. npm ci: 37 packages, zero vulnerabilities.
Test Files: 38 passed, 1 skipped (39).
Tests: 1064 passed, 13 expected fail, 20 skipped (1097).
Duration: 67.65 seconds.
No bind mounts, host credential variables or secret injection. Source transferred by git archive stdin.

## Focused run

On staged tree 49e744fb6adc8eb36e9e0f8546929f5c3b8291ab, same pinned Node22 image:
`npm test -- test/pr-shepherd-spec.test.js test/pr.test.js test/grant-s3.test.js`
Observed exit code: 0; 180 passes, 13 expected failures (193 total).

## Meaning of expected-red cases

13 Vitest it.fails cases explicitly specify missing --sync-base mode and missing pre-grant synchronization barrier; three ordinary passing controls characterize current behavior and pending-check refusal. Removing .fails and implementing behavior is future work, not delivered here. Current unsupported --sync-base returns exit 2 before git/network I/O. No module-import error is being counted as an acceptance failure. All external effects are injected synthetic fixtures.

`git diff --cached --check` before commit: exit 0.
`node --check test/pr-shepherd-spec.test.js`: exit 0.
`git diff --check` after commit: exit 0.
LSP: missing host Vitest dependency types only; real dependencies/tests resolved in container.

## Read-only investigation evidence

Detailed query equivalents and outputs are in docs/pr-blocked-investigation.md. Structured GitHub tools do not expose process exit codes; none are invented.
PR61 required failed gate runs: 156415149041 (suite 136969878469) and 156415172539 (suite 136969899013), GraphQL isRequired=true; later same-name success is a different suite.
PR59: active required contexts success; optional publish 156413985940 cancelled, isRequired=false; exact BLOCKED cause unresolved. Operator-only diagnostic rerun recommendation: original run 50689743946, not performed.
Required grant-valid app integration 15368 matches observed app. Strict policy false; no additional effective rules found.
Successful comparator PR58: GraphQL rollup SUCCESS; rule suite 5976725158 required_status_checks pass, not bypass. No historical CLEAN transition snapshot claimed.
Fresh grant workflow 50731379104 confirmed successful, not evidence of repaired merge evaluation.

Complete local command log, including failed discovery attempts and actual exit codes, remains /tmp/proof-shepherd.md. This public snapshot omits unrelated host/container inventory and filesystem details.
