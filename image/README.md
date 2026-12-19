# Shared CI and agent image

Build from the repository root (the plan's `image/` context cannot access the CLI sources):

```sh
docker buildx build --platform linux/arm64 -t sdlc-local -f image/Dockerfile --load .
docker run --rm sdlc-local sh -c 'command -v sdlc && command -v pi && command -v sshd'
docker run --rm --user agent sdlc-local sdlc --help
```

The base pin is the multi-arch parent index `sha256:4a4884e8a44826194dff92ba316264f392056cbe243dcc9fd3551e71cea02b90`, same `node:22.19.0-slim` version as blog `Dockerfile.pi`. Blog's literal `cff78eb5...` digest is the amd64 child manifest, so using it directly silently builds amd64 layers even with an arm64 target. The parent also contains the arm64 sibling. Coordinator approved this correction.

No host directories or credentials are copied into the image. Only explicit runtime paths enter the build. Debian packages other than the pinned GitHub CLI receive current Debian security updates; the Node base digest, pnpm and Pi versions are pinned. APT may require a reviewed pin update when Debian removes the specified GitHub CLI version.

Default startup requires `ORCA_SSH_PUBLIC_KEY` containing one public key. SSH password, root login and forwarding are disabled. Host keys are generated at container start, never built in. SSH sessions run as `agent`; PID 1 is root `sshd`. Explicit commands bypass SSH startup via direct `exec`, allowing GitHub Actions to run its container job command as root and smoke tests to run with `--user agent`.

`gh pr create` and `gh pr merge` fail with `use sdlc pr`. Other allowed read commands pass to `/usr/local/lib/gh/gh`. The shim is a client-side guard, not an authorization boundary: the real binary and HTTP remain available. GitHub rules and the PR gate marker provide server-side backstops. No token can prohibit just `gh pr create`.

## Publication and locking

`.github/workflows/image.yml` tests both architectures before publishing one multi-arch index to `ghcr.io/jamesmillerblog/agent-tools/sdlc:sha-<sha>`. Pushes to `main`, `s0/image`, and `s0/image-final` publish; pull requests only test. `workflow_dispatch` also exists (GitHub may require the workflow on the default branch before displaying manual dispatch).

The publish summary and `image-lock-<sha>` artifact contain the index digest. After a successful publish, copy the artifact's `digest: sha256:...` into repository `image.lock` in a follow-up commit. Never substitute the local arm64 image ID. The initial empty lock deliberately means unpublished; consumers must refuse provisioning until a valid digest exists. Update both the recipe and CI to resolve the same index. Final stack rebuild belongs to S0-T12.

If workflow push is refused, J0 is required. The PR body carries the pending workflow text; do not bypass the missing OAuth workflow scope. Private GHCR pulls also need J0's `read:packages`, and public blog CI needs D1/J3 resolved. No image is pushed from the Mac.
