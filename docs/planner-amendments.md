# Planner Amendments Runbook

This runbook describes the macOS host-only planner signing workflow introduced in JAM-449.
It allows planner-amended proof contracts under a `plannerAmendments: true` batch grant to pass
the contract gate without requesting a second passkey tap from the human approver.

## Custody Model

- **Host-only execution:** Both `src/lib/planner-signer.js` and `bin/planner-sign.mjs` fail closed
  on non-`darwin` platforms and whenever container markers (`/.dockerenv`, `/run/.containerenv`) or
  container environment flags (`SDLC_CONTAINER`, `ORCA_CONTAINER`, `CONTAINER`,
  `KUBERNETES_SERVICE_HOST`, `REMOTE_CONTAINERS`) are present. No `/usr/bin/security` calls are made
  in containers.
- **Keychain storage:** The ES256 (EC P-256) private key is generated in memory and piped directly
  into macOS Keychain via `/usr/bin/security -i` stdin (`add-generic-password -s sdlc-planner-key
  -a JamesMillerBlog -X <hex>`). The private key is never written to disk, argv, environment
  variables, stdout, or stderr.
- **Public anchor:** Only the public JWK `{ v: 1, keyId, publicKeyJwk }` (without `d`) is exported
  and committed to the locked anchor file `rules/planner-credential.json` in a separate Part B
  `restricted-files` PR.
- **Containers never receive the key:** `bin/provision-proof-context.mjs` and container images do
  not mount or copy `sdlc-planner-key`.

## Provisioning (Mac Host Only)

Run these commands only on the macOS host after Part A merges:

```bash
# 1. Generate the ES256 key straight into macOS Keychain; stdout emits only the public JWK JSON
node bin/planner-sign.mjs init --key-id planner-host-1 > /tmp/planner-credential.json

# 2. Verify the Keychain entry metadata exists (never pass -w in a shell command)
/usr/bin/security find-generic-password -s sdlc-planner-key -a JamesMillerBlog >/dev/null
```

To re-read the public JWK later without overwriting the Keychain entry:

```bash
node bin/planner-sign.mjs pub --key-id planner-host-1
```

Commit the exact JSON output to `rules/planner-credential.json` in the Part B `restricted-files`
PR, backed by one per-PR `sdlc-restricted-grant-v1` passkey tap, then delete the temporary file.

## Signing and Posting Amendments

Signed records use the `sdlc-plan-record-v1` format and are posted as comments to GitHub ledger
issue `115` (configured in `rules/contract-grants.json`).

### Dry-Run (No Network Call)

```bash
node bin/planner-sign.mjs sign \
  --repo JamesMillerBlog/agent-tools \
  --ticket JAM-XXX \
  --prev-hash <64-hex-original-approved-contract-hash> \
  --contract-file /path/to/amended/contract.md
```

### Post to Ledger Issue 115

```bash
SDLC_GH_TOKEN="$(...)" node bin/planner-sign.mjs sign \
  --repo JamesMillerBlog/agent-tools \
  --ticket JAM-XXX \
  --prev-hash <64-hex-original-approved-contract-hash> \
  --contract-file /path/to/amended/contract.md \
  --post
```

- `--post` authenticates with `Authorization: Bearer <token>` using `SDLC_GH_TOKEN`.
- `--ledger-issue <n>` is required with `--post` for any repository other than
  `JamesMillerBlog/agent-tools` because `rules/contract-grants.json` (read from the
  `agent-tools` checkout containing `bin/planner-sign.mjs`, not the current working directory)
  applies only to `JamesMillerBlog/agent-tools` (for example, `--ledger-issue 150` for
  `JamesMillerBlog/blog`).
- Missing `SDLC_GH_TOKEN` exits non-zero before making any request.
- Errors and HTTP failures (such as 401 or 5xx) never echo `SDLC_GH_TOKEN` or private key material.

## Fail-Closed Verification

When evaluating a PR, `evaluateContractGate` and `approvedContract` verify:

1. An active scoped batch grant carrying `permissions.plannerAmendments === true` covers the
   `(repo, ticket)` pair and original `prevHash`.
2. A `sdlc-plan-record-v1` comment on ledger issue `115` passes `verifyPlanRecord` against the
   locked public anchor in `rules/planner-credential.json`.
3. `prevHash` differs from the amended `hash`, `plannerTests` SHA-256 digests match the amended
   contract exactly, and TTL does not exceed 24 hours.
4. Any mismatch—wrong signer key, stale contract hash, modified planner-test SHA-256, expired
   record, or missing anchor—fails closed.
