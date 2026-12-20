# Protected-path enforcement (JAM-355, REQ-CI-01)

`sdlc ci gate` reads `.sdlc/protected-paths` from the **PR base commit** (`git show <base>:.sdlc/protected-paths`),
never from the PR checkout, so a PR cannot edit its own list. It then lists paths changed in
`git diff --no-renames <base>...<head>` and fails `protected-changes` when any path matches an entry.
`--no-renames` makes a move away from a protected path count as a change to it.

Glob rules: `**` any characters including `/`, `*` any except `/`, `?` one except `/`, everything else literal,
whole-path match. `dir/**` covers all descendants, not `dir` itself.

Requires a checkout with base..head history (`fetch-depth: 0`, already set in `gate.yml`). Fail-closed:
unreadable event, missing/invalid list at base, or a git failure fails the gate.

PRs touching protected paths therefore fail the gate by design: they land through an admin (human) merge.
`patches/cp5/protected-paths.patch` is the admin-only patch that adds the gate code, the attestation code and
trust anchor (`rules/attest-ca.pub`, baked into the pinned image), `image.lock` and `patches/cp5/**` to the list (`.sdlc/**` is locked, so a worker cannot apply it).
