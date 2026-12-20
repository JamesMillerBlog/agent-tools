# grant-credential schema

`rules/grant-credential.json` names the one passkey whose assertions count as a merge grant (S3, D2).
Public data only. It is added per repo by an admin PR. No real file exists until a passkey is registered.

```json
{
  "credentialId": "<base64url credential id from registration>",
  "publicKeyJwk": { "kty": "EC", "crv": "P-256", "x": "<b64url>", "y": "<b64url>", "alg": "ES256" },
  "rpId": "jm-grants.github.io",
  "origin": "https://jm-grants.github.io",
  "registeredAt": "2026-12-20T00:00:00Z"
}
```

| Field | Rule |
|---|---|
| `credentialId` | Must equal the grant's `credId`. |
| `publicKeyJwk` | Public EC P-256 key. `kty` EC, `crv` P-256, `alg` absent or `ES256`, no `d`. Anything else is `unsupported_key`; missing is `unknown_key`. |
| `rpId` | `SHA-256(rpId)` must equal authenticatorData `rpIdHash`. |
| `origin` | Must equal clientDataJSON `origin` exactly. |
| `registeredAt` | ISO timestamp, informational. |

## Grant line

`sdlc-grant-v1 <base64url JSON {repo,pr,sha,exp,credId,authenticatorData,clientDataJSON,signature}>`

Challenge signed by the passkey: `base64url(SHA-256(UTF-8 "sdlc-grant-v1\n<repo>\n<pr>\n<head sha>\n<expires ISO>"))`.
`exp` is at most 24h ahead of the verifier's clock. Input over 8 KB is rejected before parsing.

## Verify

`bin/grant-verify.mjs <credential.json> <grant-line-or-file> --repo R --pr N --head SHA [--now ISO]`
Exit 0 valid, 1 invalid (reason on stderr), 2 usage error.

Invalid reasons: `input_too_large`, `malformed`, `repo_mismatch`, `pr_mismatch`, `sha_mismatch`, `expired`,
`exp_too_far`, `unknown_key`, `unsupported_key`, `credential_id_mismatch`, `bad_signature`, `bad_type`,
`cross_origin`, `origin_mismatch`, `challenge_mismatch`, `rpid_hash_mismatch`, `user_not_present`, `user_not_verified`.
The signature is checked before any authenticatorData or clientData content is trusted. The signature counter is ignored.
