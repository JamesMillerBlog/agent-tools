# CP2 / JAM-352 protected-path follow-up proof

Scope: admin-only configuration patch plus regression test, as coordinator approved.
Target PR: https://github.com/JamesMillerBlog/agent-tools/pull/31.
Parent implementation: 214491765f9e2c23cf1722405d4ff49d75ac316e.
Original full proof: https://github.com/JamesMillerBlog/agent-tools/blob/5d421788d11412e8dd5ca54a4e8384af87d66169/31/proof-cp2.md.

## Delivery

`patches/cp2/grant-valid.protected-paths.patch` adds exactly:

```text
bin/grant-valid.mjs
patches/cp2/**
.github/workflows/grant-valid.yml
```

Target is `.sdlc/protected-paths`, but that locked file is NOT edited by this worker.
Existing locks are preserved. Workflow path is explicitly listed even though already
covered by `.github/workflows/**`. Patricia alone reviews/applies the patch.

**Limitation:** current S0 gate validates list syntax only; adding these entries
alone does not flag weakening PRs in CI. Trusted-base changed-path enforcement
is deferred to CP5, per coordinator instruction. No enforcement claim is made
for this patch before that work. Existing SHA-bound grant logic is unchanged.

## Actual container results

Container: `orca-mac-docker-cp2-jam352`, created through `sdlc recipe create`.
Node v22.19.0; original hardened image and egress unchanged.
Source changes and tests performed inside container as agent; no host credentials,
app key access, workflow edits, protected config edits, ruleset writes or merges.

| Command | Result | Real exit |
| --- | --- | --- |
| `npm test -- test/grant-valid.test.js` | 29 passed, including patch target, exact three additions and no lock removals | 0 |
| `npm test` | 431 passed, 18 skipped; 12 test files passed, 1 skipped | 0 |
| `git apply --check patches/cp2/grant-valid.protected-paths.patch` | Patch applicable; NOT applied | 0 |
| `git diff --exit-code HEAD -- .sdlc/protected-paths .github/workflows` | Locked files unchanged | 0 |
| `git diff --check` | Clean | 0 |

Full suite output: container `/tmp/cp2-protected-full-tests.log`, duration 16.27s.
Primary LSP check of changed regression test: confirmed clean (tool result, not shell exit).

Installation details and limitation also recorded in `docs/merge-grant.md`.
Push must use `bin/push-from-container.sh`; PR cleanliness is checked separately
at the published head via `sdlc pr shepherd`, not inferred from these local tests.
Admin patch application and live merge refusal proof remain Patricia-owned.
