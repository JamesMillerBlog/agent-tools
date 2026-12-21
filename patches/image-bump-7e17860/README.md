# Image bump admin patch — main `7e17860` (JAM-349)

Inert admin patch bundle. No live protected files are modified by this PR.

## Published image

Built from `main` commit `7e17860` (`verify-published` passed):

```text
ghcr.io/jamesmillerblog/agent-tools/sdlc@sha256:c803f1446fc1528ef53e6339f0fcb34f88af848bd2bf70fe4620167fcf99fe20
```

Previous pin:

```text
sha256:a3b02e689dc80495fd54b374eb7c20cafafa1fc18c33b068258ed3f60b4f31fe
```

## Files updated by `image-bump.patch` (exactly 1 pin per file)

- `image.lock` (line 1)
- `.github/workflows/gate.yml` (line 29)
- `.github/workflows/grant-valid.yml` (line 39)
- `.github/workflows/self-gate.yml` (line 33)

## Smoke SSH `Bad port ''` diagnosis (fixed in unlocked code)

In `image/test-image.sh` (lines 72–79), `port=$(docker port "$container" 22/tcp)` ran immediately after `docker run -d`, **before** waiting for `/etc/ssh/ssh_host_ed25519_key.pub` to be created. When Docker had not yet finished publishing the ephemeral port mapping, `port` evaluated to empty string and `ssh ... -p "$port"` failed with `Bad port ''`.

`recipes/mac-docker/containment-test.sh` avoids this by waiting for `ssh_host_ed25519_key.pub` first and then querying `docker port ... | head -1`. This PR applies the same ordering in `image/test-image.sh` and asserts `test -n "$port"` before invoking `ssh`.

## Admin apply commands

From a clean admin checkout of `main`:

```sh
git apply --check patches/image-bump-7e17860/image-bump.patch
git apply patches/image-bump-7e17860/image-bump.patch
git diff --stat
```

To re-pin this bundle to a different published digest later (reusing `validateDigest` from `patches/proofs-activation/fill-digest.mjs`):

```sh
node patches/image-bump-7e17860/fill-digest.mjs sha256:<64-lowercase-hex>
```

## Blog repo patch bundle

`JamesMillerBlog/blog` also pins the old image in two workflows and one test file. A separate inert admin patch for that repo is in [`blog/image-bump.patch`](blog/image-bump.patch) (see [`blog/README.md`](blog/README.md)). Do not apply it to `agent-tools`.
