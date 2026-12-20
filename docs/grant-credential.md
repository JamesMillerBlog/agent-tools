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

## Grant line (format v2, batch)

`sdlc-grant-v2 <base64url JSON {exp, entries, credId, authenticatorData, clientDataJSON, signature}>`

- `entries`: 1 to 10 objects `{repo, pr, sha}`. `repo` is `JamesMillerBlog/agent-tools` or `JamesMillerBlog/blog`,
  `pr` a positive integer, `sha` 40 lowercase hex. No duplicate `repo#pr`. Canonical order: repo, then pr (numeric).
  Unsorted or duplicate lists are rejected, never normalised.
- Challenge signed by the passkey: `base64url(SHA-256(UTF-8 "sdlc-grant-v2\n<exp ISO>\n" + entries as "<repo>#<pr>@<sha>" joined by "\n"))`.
  One `exp` per batch, at most 24h ahead of the verifier's clock.
- The same full line is posted on every PR in the batch. A PR is granted only if its (repo, pr, head) is one entry
  AND the signature covers the whole list. A PR whose head moved is not granted; other entries stay valid for their own heads.
- Input over 8 KB is rejected before parsing. v1 lines are rejected as `malformed`.

Library: `buildChallenge(entries, exp)`, `encodeGrant(grant)`, `parseGrantLine(line)`,
`verify(line, credential, {repo, pr, head, now})` (`now` required, the only time source), `verifyGrant({input, credential, expected, now})`.

## Verify

`bin/grant-verify.mjs <credential.json> <grant-line-or-file> --repo R --pr N --head SHA [--now ISO]`
Exit 0 valid, 1 invalid (reason on stderr), 2 usage error.

Invalid reasons: `input_too_large`, `malformed`, `too_many_entries`, `duplicate_entries`, `unsorted_entries`, `repo_mismatch`, `pr_mismatch`, `sha_mismatch`, `expired`,
`exp_too_far`, `unknown_key`, `unsupported_key`, `credential_id_mismatch`, `bad_signature`, `bad_type`,
`cross_origin`, `origin_mismatch`, `challenge_mismatch`, `rpid_hash_mismatch`, `user_not_present`, `user_not_verified`.
A modified entry list keeps the old signed clientData, so it fails as `challenge_mismatch`; flipped bits in the signature, authenticatorData or clientDataJSON fail as `bad_signature`.
The signature is checked before any authenticatorData or clientData content is trusted. The signature counter is ignored.
