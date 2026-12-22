# relay-wrangler-cwd: fix `[build] cwd` in `relay/wrangler.toml` (JAM-360)

`relay/wrangler.toml` is treated as a locked path for this task, so the one-line fix is
delivered as an admin patch bundle. Nothing in this directory is auto-applied.

## Root cause

`relay/deploy-private.mjs` runs:

```js
npx --yes wrangler@4.176.0 deploy --config relay/wrangler.toml
```

with `cwd` set to the repository root (matching `relay/deploy.sh`, `docs/relay-setup.md`, and
`docs/grant-private.md`). Wrangler resolves `[build] cwd` relative to the process working
directory (project root), not relative to the config file directory. With `cwd = ".."`,
wrangler looks for `../relay/build-assets.mjs` one level above the repository root and fails.

`relay/wrangler.toml` is the only Wrangler config in this repository and contains the only
`[build]` section. `relay/build-assets.mjs` resolves all of its inputs and outputs relative
to `import.meta.url`, so changing `[build] cwd` to `"."` resolves `node relay/build-assets.mjs`
from the repository root without changing asset paths.

Patricia already deployed the private grant page from a clean `main` clone with this single
line changed (`cwd = "."`, Worker version `3d0c4038`) behind Cloudflare Access.

## Scope

Exactly one line in one file:

- `relay/wrangler.toml`: `[build] cwd = ".."` -> `cwd = "."`

No secrets, credentials, `CREDENTIAL_JSON`, or other settings are changed.

## Apply order

1. Merge the PR containing this patch bundle and `test/relay-wrangler-cwd.test.js`.
2. From a clean `main` checkout as an admin, check and apply the patch:

   ```sh
   git apply --check patches/relay-wrangler-cwd/relay-wrangler-cwd.patch
   git apply patches/relay-wrangler-cwd/relay-wrangler-cwd.patch
   ```

3. Run the verification test suite:

   ```sh
   npx vitest run test/relay-wrangler-cwd.test.js test/relay-golive.test.js
   ```

   After landing, `test/relay-wrangler-cwd.test.js` automatically runs the live
   `relay/wrangler.toml` resolution check and the reverse-apply check.

4. Commit and open the admin PR with `Ticket: JAM-360`, then deploy only via the normal
   human flow (`node relay/deploy-private.mjs` or `relay/deploy.sh`).

## Rollback

To revert the config change from the repository root:

```sh
git apply --reverse --check patches/relay-wrangler-cwd/relay-wrangler-cwd.patch
git apply --reverse patches/relay-wrangler-cwd/relay-wrangler-cwd.patch
```

Or revert the admin commit that applied the patch. Note that reverting restores `cwd = ".."`,
which causes `npx wrangler deploy --config relay/wrangler.toml` from the repository root to
fail again when locating `relay/build-assets.mjs`.
