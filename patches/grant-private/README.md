# JAM-360 admin handoff — Patricia only

Worker must not edit `rules/**`, verifier files, `.sdlc/**` or workflows. Nothing in this
folder is auto-applied. No private App key, CA key, Cloudflare token or other secret belongs
here. Files in this folder contain public configuration and explicit placeholders only.

## Two distinct artifacts

1. `credential-origin.patch.json` is an RFC 6902 JSON Patch for
   **`rules/grant-credential.json` in agent-tools AND blog**. Its only operations replace
   `/origin` and `/rpId`; no key or credential ID operation is present. Applying it removes
   the old origin/rpId values while preserving every other field byte-for-value as JSON.
2. `credential-registration.template.json` marks the credential ID and public key coordinates
   `REPLACE_AFTER_REGISTRATION`. It is a handoff template, **not a ready credential**, not an
   additional JSON Patch, and must never be installed unchanged. No old key is copied into it.

Changing origin/rpId does not migrate a passkey. After Access is configured and the bootstrap
page is deployed, James registers a NEW passkey at
`https://grant.jamesmiller.blog/register.html` and hands Patricia the resulting public JSON.
Patricia replaces template placeholders from that actual registration (including registeredAt)
and lands the replacement credential in both protected repos through her admin process.
Do the two-field patch and registration replacement as one coordinated admin batch; never
claim the intermediate old-key/new-origin document is a usable registration.

## Apply the two-field patch (admin only, never run by worker)

From each repository root, Patricia can apply the narrow patch below. Copy the reviewed
`credential-origin.patch.json` to that repository's `patches/grant-private/` first if needed.
This command does not log the credential, and it refuses any extra/key-changing operation:

```sh
node --input-type=module -e '
import { readFile, writeFile } from "node:fs/promises";
const path = "rules/grant-credential.json";
const patch = JSON.parse(await readFile("patches/grant-private/credential-origin.patch.json", "utf8"));
const expected = [
  {op:"replace",path:"/origin",value:"https://grant.jamesmiller.blog"},
  {op:"replace",path:"/rpId",value:"grant.jamesmiller.blog"}
];
if (JSON.stringify(patch) !== JSON.stringify(expected)) throw new Error("Unexpected admin patch scope");
const credential = JSON.parse(await readFile(path, "utf8"));
for (const operation of patch) credential[operation.path.slice(1)] = operation.value;
await writeFile(path, JSON.stringify(credential, null, 2) + "\n");
'
```

Then, before landing the batch, replace that intermediate document with James's actual NEW
registration public JSON. Confirm origin exactly `https://grant.jamesmiller.blog`, rpId exactly
`grant.jamesmiller.blog`, the new credential ID and ES256 public key, actual registration time,
and no `REPLACE_AFTER_REGISTRATION` strings. Review the protected diff as admin.
No old `james-miller-blog.github.io` origin/rpId may remain in either installed credential.
Do not print public credential material into the agent transcript; compare through the admin
review surface. No private key is needed for this process.

**Same landing batch:** `test/relay.test.js` requires `relay/wrangler.toml` `CREDENTIAL_JSON` to equal
`rules/grant-credential.json`. In the commit that lands the registered credential, copy the same
compact JSON into `CREDENTIAL_JSON` in `relay/wrangler.toml` (unprotected path) or CI drift fails.
Until then wrangler.toml keeps the old credential, which cannot verify new-origin grants (fail closed).

## Complete deployment

After those admin commits land, update the deployment checkout and run the SAME human command:

```sh
node relay/deploy-private.mjs
```

This second invocation deploys the registered public credential to the existing Worker;
repeating it without changed public credential, assets or Worker inputs is a local no-op.
Existing `RELAY_APP_PRIVATE_KEY` remains in Cloudflare's secret store. Neither this folder nor
the new deployment helper reads/uploads it. See `docs/grant-private.md` for Access setup,
bootstrap ordering, both deploy invocations and James's browser checks.

## Offline scope proof

`node --test relay/private-page.acceptance.mjs` applies the JSON Patch to a fake old-origin
credential, proves exactly origin/rpId change, proves the key/credential ID are preserved, and
proves the separate template has marked placeholders. It never reads the real protected
credential or makes account changes. Real passkey registration and protected admin landing
remain human work; tests do not pretend otherwise.
