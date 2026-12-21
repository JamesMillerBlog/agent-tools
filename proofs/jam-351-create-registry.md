# Create registry postcondition (item 82, JAM-351)

## Scope and root-cause limits

The coordinator reported that a fresh create printed success but the next
remote repo list was empty. Original create was piped through tail, so its
actual exit code is unavailable. The historical cause of missing persistence
is **unproven**. No destructive recreation was performed during this repair.

Current main already registers both repos outside `if (!state.paired)` and
removes the state file on destroy. Therefore a pairing-condition skip is not
supported by source inspection. A real defect is that successful create had no
required-path readback: a reachable `ok: true` empty registry could still be
reported as success. This change fails closed on empty, partial, malformed, or
failed readback and reconciles registrations on every create, including saved
paired state.

## Verification

- Tests written before implementation: `vitest run test/computer-repos.test.js`,
  exit 1 (new module absent).
- First implementation test run: exit 1 (two incorrectly shaped `it.each` rows;
  42 tests passed). Coordinator authorized correcting this test-authoring error.
- Corrected `vitest run test/computer-repos.test.js test/computer.test.js`,
  exit 0, 44 passed. Cases cover fresh and saved pairing, a simulated destroyed
  remote registry with surviving host pairing, repeated reconciliation, clone
  failure, failed add, and empty/partial/malformed readback. This is not an
  end-to-end destructive destroy/create test.
- Full isolated pinned image suite at implementation commit `8117312`:
  `git archive 8117312 | docker run ... npm ci --ignore-scripts && npm test`,
  exit 0, 1,071 passed and 20 skipped, Node v22.19.0. No host mounts or
  credentials. Subsequent changes affect this proof document only.
- Changed-file primary TypeScript LSP diagnostics: zero errors.
- `node bin/container-computer.mjs create` from this branch on the existing
  computer: exit 0, including required repo readback.
- Immediate repeat of the same create: exit 0; same container identity.

## Containment observation (separate PR 60)

- Main lifecycle `node bin/container-computer.mjs prove`: exit 1,
  `Containment proof exit 1`.
- Probe launched through the same Orca remote-terminal path: actual probe exit
  1; empty effective and bounding capabilities true; all network checks passed;
  only `ghLoginUnavailable` false. A plain docker exec probe is not equivalent.
- Exact PR 60 fixed probe through the same Orca-terminal path: exit 0; every
  containment and network check passed, including `ghLoginAppOnly` and empty
  bounding capabilities. No lifecycle proof marker was minted from this probe.
- Full lifecycle using exact PR 60 source: exit 1 earlier at
  `Container GLM did not return the exact proof marker; output withheld`.
  The model exact-answer requirement remains unchanged; no further full
  lifecycle retries were performed after these two distinct failures at this
  checkpoint. A coordinator-authorized contained diagnostic subsequently
  returned model exit 0 and sanitized error class `none` (exact marker matched).
  Key-file existence was checked by metadata only; no raw model output or
  credential content was printed.
- PR 60 changes the obsolete assumption that `gh auth status` must fail to a
  strict no-login-or-App-only identity check. No containment control or egress
  rule was relaxed here.

Full command exit ledger: `/tmp/proof-batch.md` on the dispatch host.
