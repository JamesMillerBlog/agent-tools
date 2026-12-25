# Plan-Record Gate Admin Patches (`JAM-425`)

- `protected-paths.patch`: Adds `rules/planner-credential.json` to `.sdlc/protected-paths` so PRs cannot modify or replace the planner public key trust anchor.
- `provision-context.patch`: Updates the locked host provisioner (`bin/provision-proof-context.mjs`) to pass `plannerTests` and `{ plannerCredential }` to `approvedContract`, matching `loadApprovedContract` and `requireApprovedContract` so amended contracts can provision proof context.

## Provisioning

1. Generate an EC P-256 (`ES256`) planner key pair on the host and store the private key **only** in macOS Keychain (never in git or any builder container).
2. Export the public JWK (without `d`) to `rules/planner-credential.json`:
   ```json
   {
     "v": 1,
     "keyId": "planner-host-1",
     "publicKeyJwk": {
       "kty": "EC",
       "crv": "P-256",
       "x": "<base64url>",
       "y": "<base64url>",
       "alg": "ES256"
     }
   }
   ```
3. Commit `rules/planner-credential.json` on the default branch.

## Apply

```sh
git apply --check patches/plan-record-gate/protected-paths.patch
git apply patches/plan-record-gate/protected-paths.patch

git apply --check patches/plan-record-gate/provision-context.patch
git apply patches/plan-record-gate/provision-context.patch
```

## Rollback

```sh
git apply --reverse --check patches/plan-record-gate/provision-context.patch
git apply --reverse patches/plan-record-gate/provision-context.patch

git apply --reverse --check patches/plan-record-gate/protected-paths.patch
git apply --reverse patches/plan-record-gate/protected-paths.patch
```
