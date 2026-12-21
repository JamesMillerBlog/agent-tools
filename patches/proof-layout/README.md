# REQ-PROOF-8 admin patch: enforce the proof layout in the gate (NOT active enforcement)

`src/commands/ci.js` is locked for workers, so the gate wiring ships as `gate.patch`. All real logic
is already in unlocked code on main after this PR: `src/lib/proof-layout.js` (schema, renderer,
link rules) and `src/lib/proof-layout-gate.js` (the `proof-layout` check). The patch only imports
the check, adds one `checks.push(...)` line and an optional injected-dependencies argument.

The new check fails a PR whose proof records
1. miss any layout field (claim, evidence, whyItProves, notCovered, sources, media rules, expected-fail flag) or lack the `presentation` block,
2. have source permalinks that do not resolve to THIS repo at the head SHA (file absent at head, or line range past the end), a record for another repo or head, or any PR-body GitHub blob link that is a foreign repo or not pinned to the head SHA (signed records on `sdlc-proofs` are allowed only as `<pr>/<name>.json`),
3. carry a CI link in the PR body that is not the trusted replay run (`SDLC_REPLAY_RUN_ID`, else the gate's own `GITHUB_RUN_ID`), or has no job step.

With no proofs supplied it is `skip` (coverage stays the `proofs-required` check from `patches/proofs/`).

## Apply (admin, in a clean tree on main)

```sh
git apply --check patches/proof-layout/gate.patch
git apply patches/proof-layout/gate.patch
npx vitest run test/proof-layout-patch.test.js test/ci.test.js test/proof-layout.test.js
```

`test/proof-layout-patch.test.js` applies the patch to a scratch copy of `src/` (skipping if it already landed) and runs the patched `sdlc ci gate`. Existing `test/ci.test.js` bodies carry no proofs, so the check is `skip` there.

## Not covered by this patch

- `patches/proofs/gate.patch` (PR 83, also edits `ci.js`) has not landed. If it lands first, re-apply this three-line wiring by hand next to its proof checks.
- Workflow wiring (admin): in `.github/workflows/pr-artifacts.yml` set `SDLC_PROOFS_COMMIT` (the fetched `sdlc-proofs` commit, `git rev-parse FETCH_HEAD`) and `SDLC_REPLAY_URL` (trusted replay job-step URL) for the publish step; the renderer refuses to publish without the commit and says replay PENDING without the URL. The gate job must export `SDLC_REPLAY_RUN_ID` if it is not the replay run itself.
- Stale artifact deletion uses `gh pr-artifact delete --name sdlc-proofs` best effort; that subcommand was not verifiable here (extension not installed).
- Fixtures and demo records only: no production enrollment is claimed.
