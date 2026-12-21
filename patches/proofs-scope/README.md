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

## Apply order (human/admin only; this patch STACKS on `patches/proofs/gate.patch`)

```sh
git apply --check patches/proofs/gate.patch && git apply patches/proofs/gate.patch   # follow patches/proofs/README.md first
git apply --check patches/proofs-scope/gate.patch && git apply patches/proofs-scope/gate.patch
npx vitest run
```

Applying this patch alone to main fails `git apply --check` (ci.js has no `proofChecks` hook yet). If the
proofs patch changes before landing (for example REQ-PROOF-8 work), regenerate this patch against it:
apply the proofs patch, commit that in a scratch worktree, redo the four edits above, `git diff > patches/proofs-scope/gate.patch`.

## Declaring scope (coordinator, before dispatching the worker)

Land `.sdlc/scope/JAM-359.json` on the base branch through a separately authorized change:

```json
{ "v": 1, "ticket": "JAM-359", "allow": ["src/lib/", "test/proof-scope.test.js", "docs/proofs-design.md"], "setBy": "coordinator", "setAt": "2027-01-15T07:00:00Z" }
```

`.sdlc/**` is protected, so a PR editing its own scope file fails both `protected-changes` and `scope`.
Widening mid-work = a new base commit; the recheck workflow re-evaluates the open PR.
Entries: exact path or `dir/`; no wildcards, empty, `/`, `./`, `..`, backslash or NUL. Case-sensitive.

## Verification of this handoff

Run against the tree after both patches: `npx vitest run` exits 0 (1577 passed, 13 expected fail from other
specs, 0 failed; the REQ-PROOF-7 cases pass as ordinary tests). Exit codes are in the PR proof records.

## Not done / limits

- Linear ticket-body scope source (design alternative 2) is not implemented; only the base-commit file is read.
- The ticket id comes from the agent-authored managed PR block. A PR naming another ticket is judged against
  that ticket's base scope; ticket-to-branch binding needs admin enrollment and is not part of this patch.
- The PR-open summary line is evidence computed from the local `origin/<base>`; the gate recomputes from the trusted base.
- Existing `.sdlc/scope/` files, the scope for this ticket and the workflow need no change beyond this patch.
