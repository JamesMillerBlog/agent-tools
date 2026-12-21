# Proof activation bundle — JAM-359 (Keith item 81)

> **SUPERSEDED:** This v1 activation bundle targets the pre-bump digest (`a3b02e6` / `483ffb2`) and was never applied. It is superseded by `patches/proofs-activation-v3` (PR 98). The directory is retained only because `patches/image-bump-7e17860/fill-digest.mjs` imports `validateDigest` from `patches/proofs-activation/fill-digest.mjs`.

Inert admin bundle. No live protected file changes in this PR. Never merge as a worker.
Patricia must review and land **all activated files in one push, after a full green run**.
James's host-worker hold remains in force; no Keith/container-worker cutover is authorized.

## Immutable source and image

Base reviewed implementation: `eca277cda433653868f028218bb609a4ea385df5` (PR 83).
Enrollment sources are that commit's `docs/proofs-design.md` (REQ-PROOF-1..7,
complete verbatim paragraphs including wrapped lines) and `docs/keith-computer-design.md`
(REQ-KEITH-01..05, complete numbered sections including tables/subsections). Both tickets
in this handoff are enrolled: JAM-359 and JAM-358. A new ticket requires reviewed enrollment,
not a PR-body declaration. Each `snapshotDigest` is exactly `snapshotDigest(requirements)`
from `src/lib/proof-transport.js` (canonical recursively sorted requirement map). Do not
replace snapshot digests with image digests.

Offline source fixtures in `sources/*.md.txt` preserve full immutable file bytes. Unit tests
compute Git blob IDs from `blob <byte-length>\0` plus those bytes, against IDs captured at
that reviewed main (no network or historical commit object needed in shallow CI):

- `docs/proofs-design.md`: `538f72ab2ac63138d67e97aa49538be0c0574d7d`.
- `docs/keith-computer-design.md`: `70f709135be7d10190a4975d58082f44970ac641`.

The tests then extract every full requirement from verified fixtures and run the real
production enrollment loader and snapshot-tamper negative control. These are source-data
fixtures, never executable test substitutes or a way to weaken requirement authority.

Image rebuilt from main `4df55cba7e8066ec8b18173aea14e599805de5d0` (after PR 93; verify-published and smoke reported passing by the image builder, not re-verified here):

```text
ghcr.io/jamesmillerblog/agent-tools/sdlc@sha256:f6f881ddb6b7ba828f3dd3d7eed82d171838d2eaca60d495c3911fe076fb3af6
```

Publication, multi-arch and smoke evidence belong to the image builder; syntax validation
here is not registry verification. This image cannot embed its own digest. Trusted workflow
runtime digest and trusted-base image.lock are compared by the runtime loader.

## Files and exact parameter

- `gate.patch`: complete atomic admin patch, including CI wiring, host provisioning,
  reusable workflow, caller `actions: read`, image.lock, enrollment and landed tests.
- `gate.yml.txt`, `image.lock`, `.sdlc/proof-enrollment.json`: readable bundle copies;
  the patch already installs them. Do **not** copy them separately after applying.
- `fill-digest.mjs`: dependency-free Node script, only modifies these bundle files.
  Exact template token: **`sha256:PROOFS_ACTIVATION_DIGEST`**. This bundle is already
  filled with Patricia's published digest above; re-running the command is idempotent.
  Both tokenized and filled patches passed `git apply --check` before publication.
  Replaces only exact
  workflow `SDLC_PROOF_IMAGE`/`PROOF_IMAGE` pins and image.lock digest additions,
  plus existing grant producer/recheck image pins and their desired-state fixtures;
  never deleted/context patch lines or enrollment snapshots. Shared image.lock consumers
  remain aligned rather than weakening grant workflow assertions. Prints per-file pin changes,
  supports idempotent fill/re-pin, rejects malformed and repeated-character placeholder
  digests before writing. It does not prove a digest exists or contains approved code.
- No `workflow-env.patch`: the `SDLC_PROOFS_COMMIT` export in `.github/workflows/pr-artifacts.yml` already landed on main as `0b1b616`.
  It is not part of this bundle; `test/proof-layout-landed.test.js` asserts it is present.
- `layout.patch`: REQ-PROOF-8 wiring, applied AFTER `gate.patch` (same push). Equivalent to PR 93's
  `patches/proofs-scope/layout-on-proofs.patch` (import and `proofLayoutCheck` push in `ci.js`, the
  `test/ci.test.js` extra `skip` and the `test/proof-gate.test.js` layout mock) PLUS
  `test/proof-layout-landed.test.js`, which also asserts the already-landed (`0b1b616`) `SDLC_PROOFS_COMMIT` export is present.
  It contains no digest. `patches/proof-layout/gate.patch` does not apply after `gate.patch` (both edit `run(...)`),
  so use this file instead; do NOT also apply `layout-on-proofs.patch`.
  `SDLC_REPLAY_URL` is deliberately NOT set: the trusted replay job lives in the reusable gate workflow, so the
  artifact keeps saying replay PENDING until admin supplies a real job-step URL. Nothing is invented.
- `landed.test.js.txt`: source of new `test/proofs-activation-landed.test.js` installed
  by the patch. It asserts installed policy, not the ability to apply an already landed patch.
- `verify-bundle.mjs`: explicit admin verifier, clones local `main` into a fresh temporary
  checkout, copies this inert bundle plus unit tests, checks the unfilled patch, fills only
  the scratch bundle, checks/applies it and runs `npx vitest run` offline. Every subprocess
  exit code is printed. Needs this checkout's installed `node_modules` (`npm ci --offline`
  where cache is populated). No host write credential used. `--keep` retains scratch for review.

## Status, stated plainly (nothing here is proven or active)

- The digest is the single parameter: `fill-digest.mjs sha256:<64 hex>` rewrites workflow pins, `gate.yml.txt` and `image.lock`.
  Current value is the image built from main `4df55cb` (includes PR 91 and PR 93 code). If main moves in `src/`, `bin/`, `image/`,
  `templates/` or `rules/` before landing, rebuild and refill. Registry publication is the image builder's evidence, not verified by this bundle.
- `SDLC_REPLAY_URL` stays unset until a trusted replay job-step URL exists; artifacts say replay PENDING.
- Enrollment: REQ-PROOF-1..7 text (from `eca277c`) and REQ-KEITH-01..05 are enrolled. REQ-PROOF-7 is enrolled, and its enforcement
  (`patches/proofs-scope/gate.patch`, PR 93) is in the stack below but not active until an admin lands it. REQ-PROOF-8 is NOT enrolled
  (its text postdates the reviewed enrollment source); enrolling it needs a new reviewed source commit. Neither is claimed proven.
- `0b1b616` (SDLC_PROOFS_COMMIT export in `pr-artifacts.yml`) already landed; it is not in this bundle.

## Exact admin commands / apply order

First merge this inert PR through normal human review; then Patricia alone, in a clean
reviewed **admin** checkout of current main (not a worker checkout):

```sh
npm ci --offline --ignore-scripts
node patches/proofs-activation/verify-bundle.mjs --base main --digest sha256:f6f881ddb6b7ba828f3dd3d7eed82d171838d2eaca60d495c3911fe076fb3af6
node patches/proofs-activation/fill-digest.mjs sha256:f6f881ddb6b7ba828f3dd3d7eed82d171838d2eaca60d495c3911fe076fb3af6
git apply --check patches/proofs-activation/gate.patch
git apply patches/proofs-activation/gate.patch
git apply --check patches/proofs-activation/layout.patch
git apply patches/proofs-activation/layout.patch
# PR 93 landed on main: REQ-PROOF-7 scope wiring stacks last (admin decision to include in the same push)
git apply --check patches/proofs-scope/gate.patch
git apply patches/proofs-scope/gate.patch
npx vitest run
git diff --check
git diff --stat
```

Stack order, superseding the individual patch READMEs: `gate.patch` of this bundle REPLACES `patches/proofs/gate.patch`
(it contains that wiring plus pins, enrollment and landed tests); `layout.patch` REPLACES `patches/proof-layout/gate.patch`
and `patches/proofs-scope/layout-on-proofs.patch`; `patches/proofs-scope/gate.patch` (REQ-PROOF-7, PR 93) applies after
`layout.patch` (`verify-bundle.mjs` applies it automatically and runs the suite).
Landing the scope patch is a separate admin decision after the REQ-PROOF-7 enrollment text is reviewed.

**Image:** `layout.patch` and the scope patch import `src/lib/proof-layout-gate.js` and `proof-scope.js`, which exist only in an image
built from a main containing PR 91 and PR 93 (the digest above). Never land them against an older image.

Only after **every** command exits zero: review the complete diff, commit and push all
activated files atomically using Patricia's separately authorized admin procedure. Do not
apply the legacy `patches/proofs/gate.patch` as well. No partial workflow-only landing.
If current main drift prevents application or any test fails, stop; regenerate/review the
bundle against that main. Do not weaken assertions or force an apply.

Dry-run alternative, **not production/image proof**:

```sh
node patches/proofs-activation/verify-bundle.mjs --base main --dry-run
```

This uses fixed valid-shaped dummy `sha256:123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef0`
only in disposable scratch. It never fills the committed bundle or activates production.
`--apply-only` is limited to focused patch-application checks and explicitly skips the full suite.

## Same-push tests / deployment boundary

Patch promotes gate REQ-PROOF-4..6 expected-red cases and missing-proof control to ordinary
landed assertions; isolates unrelated legacy CI/requires fixtures; updates workflow-layout
and live-event tests; adds real-loader/installed-pin assertions. No active test git-applies
this bundle. Explicit scratch verifier is an admin command, not an always-running test.

REQ-PROOF-7 remains an enrolled requirement, **not implemented enforcement**: existing scope
spec cases remain expected failures. Command-prefix allowlisting is not predeclared file-scope
validation. Activation does not prove all seven requirements; missing successful scope proof
must remain failing, never silently removed from enrollment. Dedicated scope implementation
is still required. Existing agent-readable signer is not isolated machine-only authority;
trusted matching replay is required. No archival receipt or private artifact transport claimed.

After activation, trusted host recipe needs `SDLC_PROOF_TICKET=JAM-359` (or JAM-358) to
provision enrollment from default-branch base before worker import. Existing recordings must
be regenerated against new head, base and approved image. Every consumer workflow needs
reviewed `actions: read`; this bundle updates this repo's self caller only. Admin must select
activation ref and coordinate reruns. Do not treat old prose or DEMO-ONLY records as production
proofs: gate explicitly rejects demo origin. Image signing key remains private to recorder;
no operator should inspect or print keys/tokens.

## PR Artifacts demonstration

DEMO-ONLY requirement snapshot for this activation PR (not production enrollment):

- REQ-ACTIVATION-01: fill-digest validates/rewrites idempotently and refuses bad digests.
- REQ-ACTIVATION-02: enrollment file passes the real loader with the real snapshotDigest check.
- REQ-ACTIVATION-03: bundle applies cleanly on a temp copy of main.

Focused deterministic commands are `node patches/proofs-activation/check.mjs fill`,
`node patches/proofs-activation/check.mjs enrollment`, and
`node patches/proofs-activation/check.mjs bundle`. The last uses a dummy valid-shaped
scratch digest and does not run the full suite; full landed verification is separate.

This PR records focused checks for its own activation requirements using the merged recorder
inside a recipe container with coordinator-approved **DEMO-ONLY** context. That context is
not trusted-base production enrollment and must have `demoOnly: true`; labels must say so.
`sdlc pr open` receives machine JSON records plus one human proof Markdown and generates
`summary-<pr>.md`. The publish job uses main's merged tools, so that summary appears unfenced
at the top of the real **PR Artifacts** report. Recording PASS with replay PENDING is not
production gate PASS. See PR body/proof for actual PR number, checks and publication result.

Docs-only policy: root Markdown or `docs/**/*.md` only, nonempty regular-file diff, no
code/workflow/test/config, trusted rename/mode inspection. This PR changes scripts/tests
and is **not exempt**.
