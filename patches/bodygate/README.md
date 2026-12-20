# bodygate: activate the PR body check in `sdlc / gate` (JAM-355)

The code (`src/lib/pr-body.js`, `src/commands/ci.js`) ships in the PR. The gate does not run
it from the checkout: `.github/workflows/gate.yml` runs `sdlc ci gate` from the image pinned
by digest (also recorded in `image.lock`). Until the image is rebuilt from main and the pin
moves, `sdlc / gate` keeps the old behaviour and empty bodies still pass.

`gate.yml` is under `.github/workflows/**` (protected), so an admin applies the pin bump.

1. Merge the bodygate PR. `image.yml` builds and pushes the image on push to main.
2. Take the new image digest (`sha256:` plus 64 hex) from that run or from
   `bin/s3-verify-run.mjs`/`image/verify-published.sh` as in the earlier image bumps.
3. From a clean main checkout, as an admin:

   ```sh
   DIGEST=sha256:<new digest>
   sed "s/sha256:0\{64\}/$DIGEST/" patches/bodygate/gate-image-pin.patch | git apply --check
   sed "s/sha256:0\{64\}/$DIGEST/" patches/bodygate/gate-image-pin.patch | git apply
   ```

   The patch changes exactly `image.lock` and the `image:` line of `.github/workflows/gate.yml`.
   It contains an all-zero placeholder digest on purpose: never apply it unreplaced.
4. Open the bump PR as an admin. Its own gate runs on the new image, so its body needs real
   Summary, Verification and Risks too.

After the bump, every open PR is re-checked on its next gate run (a push, or a body edit, which
the `edited` trigger picks up) and fails until its sections hold real text. Fix a PR by
rerunning `sdlc pr open` with `--summary/--verification/--risks`, or by editing the body.

## Other pending pin bumps

`patches/cp5/` is the other pending admin work near this pin (it adds `image.lock` to the
protected paths and recheck workflows; it does not bump the digest). Whoever applies this
patch should apply it after those. If any other pending patch moves the same `image:` line or
`image.lock`, apply one bump to the post-merge main digest only: two bumps conflict. A single
bump activates every gate change merged since the current pin, including this one.

The blog repo calls `gate.yml` at a pinned commit, so its PRs only see this check once blog
moves that `uses:` pin to an agent-tools commit whose `gate.yml` carries the new image digest.
