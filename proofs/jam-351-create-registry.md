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
- PR 60 changes the obsolete assumption that `gh auth status` must fail to a
  strict no-login-or-App-only identity check. No containment control or egress
  rule was relaxed here.

Full command exit ledger: `/tmp/proof-batch.md` on the dispatch host.
