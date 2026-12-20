# CP2 / JAM-352 local proof

## Scope and identity

Source commit: 214491765f9e2c23cf1722405d4ff49d75ac316e.
Branch: JamesMillerBlog/jam-352-merge-gate.
Base at container clone: 43425a1bb9f37922210899c6e0e8aa1768379657.
Container: orca-mac-docker-cp2-jam352, created by checkout-local `sdlc recipe create mac-docker`.
Image: ghcr.io/jamesmillerblog/agent-tools/sdlc@sha256:008629d8b2f1bd9a12625ff3bff8305746f7b706de3c0c487ab06218fbf1044c.
Node v22.19.0. Source edits, package installation, tests and commit performed inside the container as agent; source/commit then exported to host workspace via Docker stream and local git bundle.
No host GitHub credentials used. App token consumed only inside container from /run/sdlc/token; no token or key printed. No egress changes, workflow file edits, ruleset mutations, merges or auto-merge requests performed.

## Real command results

| Command (inside container unless stated) | Result | Real exit |
| --- | --- | --- |
| `ORCA_VM_INSTANCE_ID=cp2-jam352 SDLC_REPO=JamesMillerBlog/agent-tools SDLC_IMAGE=<digest above> node bin/sdlc recipe create mac-docker --json` (host provisioning entry point) | Hardened authenticated recipe container created | 0 |
| `npm ci --ignore-scripts` | Dependencies installed | 0 |
| `npm test -- test/grant-valid.test.js` | 28 tests passed | 0 |
| `npm test` | 12 files passed, 1 file skipped; 430 tests passed, 18 skipped | 0 |
| `GH_TOKEN=<loaded only inside container from tmpfs> node bin/cp2-apply-rulesets.mjs` | Dry-run only: both live rulesets read, snapshots match, exact additions printed to /tmp/cp2-ruleset-dry-run.json | 0 |
| `git apply --check patches/cp2/agent-tools.workflow.patch` | Patch syntax/context valid; nothing applied | 0 |
| `git -C /tmp/cp2-blog-patch-check apply --check /work/agent-tools/patches/cp2/blog.install.patch` (empty temporary git repository) | Blog installation patch syntax/context valid; nothing applied | 0 |
| `node bin/cp2-live-refusal.mjs JamesMillerBlog/agent-tools 27 <container base SHA> --check-only` | Failed safely: `Actions-pinned grant check absent; NO MERGE CALL` | 1 (expected) |
| `git diff --check` | Clean | 0 |
| `git diff --cached --check` before commit | Clean | 0 |
| `git -c user.name=agent-sdlc-tools[bot] -c user.email=agent-sdlc-tools[bot]@users.noreply.github.com commit ...` | Created source commit above, no protected paths | 0 |

Primary LSP diagnostics: four changed JS/MJS files clean (tool result, not a shell exit).
Session lens diagnostics: no blocking errors (tool result, not a shell exit).

Full suite output: container /tmp/cp2-full-tests.log. It completed in 16.34s.
Focused tests verify a valid human review publishes success, absence publishes failure, and a fixture merge policy refuses absence. These are acceptance fixtures, NOT live GitHub HTTP proof.

## Captured server evidence

App-authenticated read-only GETs returned both active main rulesets:
- JamesMillerBlog/agent-tools: 30002657.
- JamesMillerBlog/blog: 29987160.
- Both responses report current_user_can_bypass=never.
- Neither currently requires sdlc / grant-valid.
- Live main check runs identify GitHub Actions as app id 15368, slug github-actions.

Exact RFC6902 addition in BOTH repositories (index 2 in captured rules array):

```json
[{"op":"add","path":"/rules/2/parameters/required_status_checks/-","value":{"context":"sdlc / grant-valid","integration_id":15368}}]
```

No existing check, rule, parameter or bypass is removed. Admin-only apply script carries admin-visible bypass actors unchanged and refuses any Integration bypass. Captured app GETs may omit bypass_actors; PUT preview files must not be blindly applied instead of the read/verify/apply script.

## Explicitly pending: live server refusal and human grant

NOT RUN: real merge PUT, HTTP refusal proof, successful human grant on a live PR, admin workflow installation and ruleset application. No invented HTTP code or exit code supplied for unrun work.

Coordinator approved these as Patricia's follow-up after installation; calling merge API before installing enforcement could actually merge and was forbidden. Delivery includes `bin/cp2-live-refusal.mjs`, which requires the installed Actions-pinned rule and app non-bypass, exact head, app-authored throwaway PR, no human grant, no successful grant check and all other required checks green BEFORE making a request. Patricia runs `--check-only` then explicit `--attempt-refused-merge`, captures HTTP code/body and real shell exit, and verifies merged=false.

Install paths and commands: docs/merge-grant.md. Workflow patches: patches/cp2/agent-tools.workflow.patch and patches/cp2/blog.install.patch. Ruleset application: bin/cp2-apply-rulesets.mjs (dry run by default; --apply restricted to Patricia).

Source PR is not claimed enforcement-installed or live-proof-complete. No merge should occur as part of CP2 proof.
