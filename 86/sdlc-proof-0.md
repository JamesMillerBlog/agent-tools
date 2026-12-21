# JAM-356: opt-in finished-entry filtering

## Source

Head: `384f0698d73b1b940d19311d02f545c8f2474c3b`.
Changed only `scripts/cp6-detect.mjs`, `test/cp6-detect.test.js`, and `docs/cp6-detector.md`. Protected paths untouched. No live Orca calls or model calls used for detector verification.

## Tests first: red then green

Command: `npx --no-install vitest run test/cp6-detect.test.js`.

- Before implementation: actual exit **1**, 10 failed and 22 passed (32 total).
- After implementation: actual exit **0**, 32 passed, including all original 18 cases.
- Host runtime: Node v23.11.0 and Vitest 3.2.7; these differ from package constraints. Container verification recorded separately below.

Injected-runner cases cover done-only silence/count, mixed output/count, opt-in parser, unchanged no-flag output, unknown/missing/non-exact states, tool failures, ignored counts limited to otherwise-violating entries, and enforcement never stopping ignored entries.

## Actual process exit codes with injected runner

Command: `node /tmp/ignoredone-exit-proof.mjs <scenario>`; harness imports committed detector, returns canned worktree/worker-list results and assigns `process.exitCode = result.code`. It never invokes Orca.

| Scenario | Actual process exit | stdout bytes | stderr bytes |
| --- | --- | --- | --- |
| done-only, ignore enabled | 0 | 0 | 0 |
| mixed done/working, ignore enabled | 10 | 420 | 0 |
| done-only, flag absent | 10 | 397 | 0 |
| done plus unknown state, ignore enabled | 10 | 431 | 0 |
| tool failure, ignore enabled | 2 | 0 | 26 |

The mixed-state JSON contains `ignoredDone: 1` and only the working violation. Done-only CLI output is deliberately empty; injected API return carries `ignoredDone` so callers can inspect the silent successful count. No-flag report shape remains unchanged.

## Other checks

- `git diff --check`: actual exit **0**.
- `node scripts/cp6-detect.mjs --help`: actual exit **0**, lists new flag.
- Primary LSP: both JavaScript files clean, zero diagnostics.
- Session diagnostics: no issues across three edited files.
- Host `npm test`: actual exit **127**; seven relay acceptance tests passed, then npm could not find local `vitest`. Not claimed as a passing full suite.

## Pinned container full regression

Actual pipeline exit **0**:

```sh
set -o pipefail
git archive HEAD | docker run --rm -i --workdir /tmp/repo --entrypoint sh ghcr.io/jamesmillerblog/agent-tools/sdlc@sha256:a3b02e689dc80495fd54b374eb7c20cafafa1fc18c33b068258ed3f60b4f31fe -ec 'mkdir -p /tmp/repo; tar -xf -; node --version; npm ci --ignore-scripts; npm test'
```

Source revision matches head above. Image platform: linux/arm64. Actual runtime Node v22.19.0, Vitest v5.1.2. No host mounts, forwarded credentials, or real Orca calls.

- Relay acceptance: 7 passed, 0 failed.
- Vitest: 49 files passed, 1 skipped; 1334 passed, 90 expected failures, 21 skipped (1445 total).
- Existing expected failures/skips are not claimed as passing tests.
- Dependency installation reported one moderate vulnerability; no dependency changes made in this scoped task.

## Reproducible injected exit harness

Save as `/tmp/ignoredone-exit-proof.mjs`, run from repository root with scenario `done`, `mixed`, `no-flag`, `unknown`, or `tool-error`:

```js
import { pathToFileURL } from 'node:url';
const { cp6Detect } = await import(pathToFileURL(`${process.cwd()}/scripts/cp6-detect.mjs`));
const scenario = process.argv[2];
const agents = [{ address: 'term_done', state: 'done' }];
if (scenario === 'mixed') agents.push({ address: 'term_live', state: 'working' });
if (scenario === 'unknown') agents.push({ address: 'term_unknown', state: 'unrecognized' });
const runner = async args => {
  if (scenario === 'tool-error') return { code: 1, stdout: '', stderr: 'fixture failure' };
  const data = args[0] === 'worktree'
    ? { worktrees: [{ workspaceKind: 'git', repo: 'fixture', path: '/fixture/child', agents }] }
    : { workers: [] };
  return { code: 0, stdout: JSON.stringify({ result: data }), stderr: '' };
};
const result = await cp6Detect({ runner, ignoreDone: scenario !== 'no-flag' });
process.stdout.write(result.stdout);
process.stderr.write(result.stderr);
process.exitCode = result.code;
```
