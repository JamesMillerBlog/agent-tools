# Restricted-files grant (`sdlc-restricted-grant-v1`)

[JAM-428](https://linear.app/james-miller-home-lab/issue/JAM-428) replaces
admin-patch landings with a content-hash-bound restricted-files grant, so
contained workspace builders can edit locked files directly in their PRs while
requiring BOTH the normal merge grant AND a passkey-signed grant bound to the
exact changed locked files.

## Format

A `sdlc-restricted-grant-v1` line is `sdlc-restricted-grant-v1 <base64url JSON>`
with a canonical signed payload:

```json
{
  "exp": "2026-12-29T10:00:00.000Z",
  "files": [
    {
      "path": "bin/grant-valid.mjs",
      "sha": "<40-hex git blob sha or 'deleted'>",
      "status": "modified"
    }
  ],
  "head": "<40-hex head_sha>",
  "kind": "restricted-files",
  "pr": 188,
  "repo": "JamesMillerBlog/agent-tools"
}
```

Invariants (all enforced in `src/lib/restricted-grant.js`):

- `files` is non-empty (`1..64`), strictly sorted by `path` in UTF-16 order, no
  duplicates, valid `status` in `added|modified|removed|renamed|copied`, and
  `sha` is the exact 40-hex Git blob SHA at `head_sha` — or exactly `"deleted"`
  when the status is `removed`.
- Producers use one canonical representation: a rename or copy contributes an
  `added` entry for the new path and, for a rename, a `removed` entry for the old
  path (the same D/A pair `git diff --no-renames` yields), and any unexpected
  GitHub status (e.g. `changed`) counts as `modified` — a locked path is never
  dropped from the restricted list, whatever GitHub calls the change.
- Lifetime capped at 24 hours: `exp > now` and `exp - now <= 24h`.
- ES256 WebAuthn signature verified against `rules/grant-credential.json` read
  from the trusted base commit / default branch, enforcing `webauthn.get`,
  `crossOrigin !== true`, `origin`, `rpId`, and UP+UV flags.
- The challenge is
  `base64url(SHA-256("sdlc-restricted-grant-v1\n" + canonical JSON))`, so the
  signature covers the exact `{ repo, pr, head, files, exp }` tuple.

The grant is stored as a PR issue comment (`<!-- sdlc-restricted-grant-v1 … -->`)
posted by the relay, exactly like `sdlc-grant-v2`. Comment author is never
authority: the signature is. On the private grant page the new read-only proxy
routes in `relay/private-page.mjs` serve a PR's changed files (paginated, diff
bodies stripped) and `.sdlc/protected-paths` from the default branch.

## Single source of truth for locked files

The locked-file list is never duplicated. Runtime matching reuses
`matchProtected` from `src/lib/protected.js` (`.sdlc/protected-paths` semantics),
and `.sdlc/protected-paths` itself is always read from the trusted base commit
(`readAtCommit`) or the default branch through the API — never from the PR
checkout. Offline contract validation uses `LOCKED` in
`src/lib/contract-format.js`, kept aligned with `.sdlc/protected-paths`.

## Enforcement

Whenever `findChangedRestrictedFiles(files, protectedGlobs)` is non-empty:

- `sdlc ci gate` (`protected-changes`): fails closed unless a verified
  `sdlc-restricted-grant-v1` matches the exact changed locked files and their
  head blob SHAs (blob SHAs read from trusted git history).
- `sdlc / grant-valid` (`verifyRestrictedGrantForPr` and the exported
  `enforceRestrictedGrant` in `bin/grant-valid.mjs`, wired before both success
  exits of the native job in `.github/workflows/self-gate.yml`) and the host
  merge path (`verifiedRestrictedGrantExists` in `bin/merge-pr.mjs`): require
  BOTH the normal merge grant (`sdlc-grant-v2` or an opted-in contract grant)
  AND a valid `sdlc-restricted-grant-v1`. Fork PRs and deleted forks
  (a null head repository) fail closed, as does an unreadable or empty
  `.sdlc/protected-paths`.
- `.github/workflows/gate.yml` hands the read-only workflow token to the gate
  through a short-lived file written by a step that exits before the gate runs;
  the gate reads it for the comment scan, deletes it before the PR's test command
  starts, and neither the gate nor the test process ever holds it in its own
  environment. `.github/workflows/grant-valid.yml` triggers on
  restricted-grant comments and requeues the failed `sdlc / gate` or
  `sdlc / grant-valid` job of the same head (one rerun per run per pass, never a
  success). Both workflows import the enforcement helper through a guarded
  dynamic import, so until the pinned image is rebuilt and repinned they run the
  exact pre-switch-on behavior instead of failing, while the old image's ci gate
  and the contract gate keep every locked-file PR red.
- Any post-signing edit, added/removed locked file, expiry, wrong
  repo/PR/head, fork PR, 3000-file truncation, or unreadable
  `.sdlc/protected-paths` voids the grant and blocks the merge.

## Contract schema

Future proof contracts list the exact literal locked paths in BOTH
`allowed-files` and `restricted-files`. `validateContract` accepts an explicit
literal locked path only when it is listed in `restricted-files`; globs over
locked trees (`bin/**`, `.github/**`, …) are still unconditionally refused, and
`plannerTests` overlap is still refused regardless. Rule 1 (contained-only
push/attestation) and Rule 4 (planner-test immutability, `main`-version
gate/grant checks) remain strictly enforced even when a restricted-files grant
is present.

## Batch-approval page

`grant-page-src/grant.js` renders every changed locked file (path, status,
additions/deletions, short blob SHA) with ONE unchecked-by-default checkbox:
`Approve restricted-file changes for this PR (exact files and hashes above)`.
The changed-file list is paginated up to the same 3000-file cap as the
gate; only a list that cannot be completed within the cap refuses the PR.
Signing stays disabled until every PR with restricted files has its checkbox
ticked; the passkey tap then emits `sdlc-grant-v2` AND one
`sdlc-restricted-grant-v1` per such PR, both posted through the relay
(`relay/worker.js` verifies and routes both; retries of an already-posted
restricted line are skipped).

## One-time switch-on

Because JAM-428 itself edits gate and merge rules, the first landing cannot use
the grant yet. The bootstrap PR ships the enforcement as
`patches/restricted-files-grant/switch-on.patch` plus a prepared host-only
script. After it merges, James runs on his Mac (never inside a container):

```sh
# Step 1: read-only preview — lists the exact locked files, verifies the patch
# SHA-256, requires a clean tree and a clean git apply --check.
node scripts/switch-on-restricted-grant.mjs --patch patches/restricted-files-grant/switch-on.patch --expected-sha256 <SHA256>

# Step 2: apply to the working tree (James inspects the diff and commits himself).
node scripts/switch-on-restricted-grant.mjs --patch patches/restricted-files-grant/switch-on.patch --expected-sha256 <SHA256> --apply
```

The script refuses inside any container, on patch SHA-256 drift
(`HASH_MISMATCH`), on a dirty tree (`DIRTY_TREE`) or when the patch no longer
applies (`PATCH_DRIFT`), scrubs inherited git repository-location variables
from its git subprocesses, feeds git exactly the hashed patch bytes through
stdin, and never publishes, merges or touches credentials.

The prepared patch carries the five enforcement files, the three locked
workflows, the private-page proxy routes, and the lock entries that protect
the verifier itself: `.sdlc/protected-paths` and `LOCKED` both gain
`src/lib/restricted-grant.js`, so later PRs can weaken the verifier only
through their own restricted-files grant. Complete the switch-on in this
order: apply the patch, commit and push, then rebuild the container image and
repin `image.lock` (the workflow image references follow the lock), then
deploy the relay worker and page assets. The workflows' guarded dynamic import
keeps the window between the commit and the repin safe: normal PRs keep
merging on the pre-switch-on behavior, and every locked-file PR stays red
through the old image's ci gate and the contract gate until the rebuilt image
turns the full restricted enforcement on.

After the switch-on lands and the image is repinned, later tickets edit
locked files directly in their PRs with no admin patches. An immediate
post-switch-on follow-up change then aligns the repository tests that pin the
pre-switch-on behavior (grant-page and merge-pr fixtures; the same alignment
pattern main used after the JAM-355/JAM-358 switch-ons), carries the
restricted-files metadata through the contract-gate annotations
(`src/lib/contract-as-grant.js`), and removes the
`!restrictedVerified` carve-out from `checkPullRequest` together with a
planner-test amendment.
