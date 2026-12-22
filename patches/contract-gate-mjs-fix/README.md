# Contract gate `ERR_UNKNOWN_FILE_EXTENSION` (`.txt`) fix

Admin patch for `.github/workflows/contract-gate.yml` (locked workflow file) and its pinned template `patches/proofs-activation-v3/contract-gate.yml.txt`.

## Root cause

After Patricia enabled the Actions event policy allowing `pull_request_target` on `JamesMillerBlog/agent-tools`, `contract-gate.yml` started creating jobs and `classify` passed (runs `51071600432`, `51071904780`).
Both `contract-gate-enrolled` (line 109) and `contract-gate-not-enrolled` (line 146) then failed at:

```sh
node patches/proofs-activation-v3/run-contract-gate.mjs.txt
```

with:

```text
TypeError [ERR_UNKNOWN_FILE_EXTENSION]: Unknown file extension ".txt" for /home/runner/work/agent-tools/agent-tools/patches/proofs-activation-v3/run-contract-gate.mjs.txt
```

Why existing tests missed it: `test/contract-gate-enrolment.test.js:460` copied `run-contract-gate.mjs.txt` to a temp `.mjs` file and rewrote `../../src/lib/contract-gate.js` before invoking Node.

## Fix

In both `contract-gate-enrolled` and `contract-gate-not-enrolled`, copy `run-contract-gate.mjs.txt` to a sibling `.mjs` file inside `patches/proofs-activation-v3/`, remove it on exit via `trap`, and run it with `node`:

```yaml
        run: |
          cp patches/proofs-activation-v3/run-contract-gate.mjs.txt patches/proofs-activation-v3/run-contract-gate.mjs
          trap 'rm -f patches/proofs-activation-v3/run-contract-gate.mjs' EXIT
          node patches/proofs-activation-v3/run-contract-gate.mjs
```

- Preserves the relative import `import { runContractGate } from "../../src/lib/contract-gate.js";` (resolves cleanly to `<repo>/src/lib/contract-gate.js`).
- Keeps immutable default-branch tip (`github.sha`) semantics with zero PR head code execution.
- Leaves `patches/proofs-activation-v3/run-contract-gate.mjs.txt` untouched so existing tests continue to pass.
- Keeps `.github/workflows/contract-gate.yml` and `patches/proofs-activation-v3/contract-gate.yml.txt` byte-identical.

## `blog` repo

`JamesMillerBlog/blog` does not contain `.github/workflows/contract-gate.yml` (checked via `gh api repos/JamesMillerBlog/blog/contents/.github/workflows`).

## Apply

```sh
git apply --check patches/contract-gate-mjs-fix/agent-tools.patch
git apply patches/contract-gate-mjs-fix/agent-tools.patch
```

Note: `actionlint` is not installed in this workspace environment; YAML syntax was verified with Ruby Psych.
