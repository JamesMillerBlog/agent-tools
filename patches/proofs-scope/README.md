# JAM-359 REQ-PROOF-7 admin handoff: declared change scope (NOT active enforcement)

`src/lib/proof-scope.js` (engine, base-commit loader, trusted diff) is ordinary unlocked code with its own
tests. Only the gate wiring touches locked `src/commands/ci.js`, so it ships here as an inert patch. Nothing in
this directory changes `.github/workflows/**`, `.sdlc/**`, `rules/**` or any other locked path.

## What the patch does

- `src/commands/ci.js`: after `proofChecks`, `checks.push(...await scopeChecks(context, dependencies))`.
  The `scope` check runs next to `protected-paths`, never instead of it.
- `test/proof-gate.test.js`: the REQ-PROOF-7 cases become ordinary `it` (they were `it.fails`).
- `test/ci.test.js`, `test/requires.test.js`: mock `proof-scope.js` like `proof-gate.js` so legacy checks stay isolated.

Behaviour: scope is `.sdlc/scope/<TICKET>.json` read with `git ls-tree`/`git show` at `pull_request.base.sha`.
The loader receives only `{ticket, base}`, never the head. The ticket comes from the managed SDLC block. The
diff is `git diff --raw -z --no-renames base...head`, so renames show both sides. Every changed path must match
an exact file or a `/`-terminated directory prefix. Symlinks, gitlinks, type changes, unknown modes, `..`/`.`/
absolute/backslash/NUL paths, empty diffs, unreadable scope or diff and a missing scope all fail closed.
No scope plus a strictly docs-only diff is `skip` (REQ-PROOF-6 rule). A declared scope binds docs PRs too.

## Apply order (human/admin only; STACKS on proofs, then layout)

```sh
git apply --check patches/proofs/gate.patch && git apply patches/proofs/gate.patch          # PR 83 wiring; follow patches/proofs/README.md first
git apply --check patches/proofs-scope/layout-on-proofs.patch && git apply patches/proofs-scope/layout-on-proofs.patch   # REQ-PROOF-8 wiring (patches/proof-layout/) re-based onto the proofs hunk
git apply --check patches/proofs-scope/gate.patch && git apply patches/proofs-scope/gate.patch
npx vitest run
```

`patches/proof-layout/gate.patch` itself does not apply once `patches/proofs/gate.patch` has changed `run(...)`; `layout-on-proofs.patch` is the same
two ci.js lines (import and `proofLayoutCheck` push) plus the test updates this stack needs (`test/ci.test.js` expects the extra `proof-layout`
skip; `test/proof-gate.test.js` mocks the layout check because its synthetic records carry no presentation block). If you apply
`patches/proof-layout/gate.patch` on a tree WITHOUT the proofs patch, skip the middle command. Applying `gate.patch` alone to main fails `git apply --check`.
If any earlier patch in the stack changes again, regenerate the later ones the same way (apply, commit in a scratch worktree, redo edits, `git diff`).

## Declaring scope (coordinator, before dispatching the worker)

Land `.sdlc/scope/JAM-359.json` on the base branch through a separately authorized change:

```json
{ "v": 1, "ticket": "JAM-359", "allow": ["src/lib/", "test/proof-scope.test.js", "docs/proofs-design.md"], "setBy": "coordinator", "setAt": "2027-01-15T07:00:00Z" }
```

`.sdlc/**` is protected, so a PR editing its own scope file fails both `protected-changes` and `scope`.
Widening mid-work = a new base commit; the recheck workflow re-evaluates the open PR.
Entries: exact path or `dir/`; no wildcards, empty, `/`, `./`, `..`, backslash or NUL. Case-sensitive.

## Verification of this handoff

Run against the tree after the full stack (proofs, layout-on-proofs, scope): `npx vitest run` exits 0 (1678 passed, 13 expected fail from other
specs, 0 failed; the REQ-PROOF-7 cases pass as ordinary tests). Exit codes are in the PR proof records.

## Not done / limits

- Linear ticket-body scope source (design alternative 2) is not implemented; only the base-commit file is read.
- The ticket id comes from the agent-authored managed PR block. A PR naming another ticket is judged against
  that ticket's base scope; ticket-to-branch binding needs admin enrollment and is not part of this patch.
- The PR-open summary line is evidence computed from the local `origin/<base>`; the gate recomputes from the trusted base.
