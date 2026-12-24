# Flexible Scoped Passkey Grant (Batch Contract Approval)

Ticket: [JAM-410](https://linear.app/james-miller-home-lab/issue/JAM-410)

## Overview

A single WebAuthn passkey signature (`sdlc-contract-batch-v1`) can approve a **resolved scope** of up to 30 proof contracts across one or more allowed repositories, with an explicit expiry (`exp`) and three independent signed permission flags:

| Flag | Default | Meaning when enabled | Fallback when disabled |
| --- | --- | --- | --- |
| `approvePlans` | ON (`true`) | Approves every listed contract and its planner tests without per-ticket clicks. | Falls back to per-ticket approval. |
| `plannerAmendments` | OFF (`false`) | Not yet operational: `verifyScopedAmendment` verifies a planner-signed `sdlc-plan-record-v1` bound to `(repo, ticket, prevHash, hash, plannerTests)`, but the gate does not call it yet. Contract or test changes still require fresh human passkey approval. | Any contract/test change requires fresh human passkey approval. |
| `mergeWhenReady` | OFF (`false`) | Not yet operational: sets `mergeWhenReady: true` in the signed batch and `mergeGrant: true` on materialized per-contract ledger grants, but merge scripts do not consume `mergeGrant` yet. A per-PR passkey grant is still required to merge. | Falls back to per-PR passkey grant. |

Single-ticket grants (`sdlc prework <ticket>`, `?kind=contract#<single>`, `relayContractGrant`, and single-ticket `verifyContractGrant`) remain unchanged.

## Wire Formats

- **Scoped batch submission (`sdlc-contract-batch-v1 <base64url>`):**
  Signs `{ kind: "contract-batch", scope: { kind, label }, permissions, entries, approvedAt, exp }`.
  - `scope.kind` is one of `tickets`, `feature`, `project`, or `label` (provenance metadata only).
  - `entries` is strictly sorted ascending by `(repo, ticket)` with no duplicates and carries resolved SHA-256 contract hashes (never a live label query).
- **Per-contract ledger comment (`sdlc-contract-grant-v1 <base64url>`):**
  Materialized by `materializeBatchEntryGrant(batch, entry)`. Includes the signed batch quartet (`batchHash`, `batchScope`, `permissions`, `batchEntries`), optional `mergeGrant: true` (when `mergeWhenReady` or entry `mergeGrant` is true), and optional `plannerTests`. Verified by `verifyContractGrant` and `approvedContract`.
- **Planner amendment record (`sdlc-plan-record-v1 <base64url>`):**
  Signed with the planner's P-256 ES256 key (`keyId` + `signature`) over `{ kind: "plan-record", repo, ticket, prevHash, hash, plannerTests, issuedAt, exp }`. `verifyScopedAmendment` requires both a valid passkey-signed scope grant with `plannerAmendments: true` and a valid planner-signed record matching the exact `(repo, ticket, prevHash, hash)`.

## Fragment Splitting & CLI Usage

```sh
# Explicit ticket export files
sdlc prework --batch --repo JamesMillerBlog/agent-tools --file t1.json --file t2.json --no-open

# Manifest JSON array (explicit or exported)
sdlc prework --batch --repo JamesMillerBlog/agent-tools --manifest tickets.json --no-open

# Scope flags (--project, --label, --feature) fail closed in the standalone CLI until a resolver is wired;
# only explicit --file and --manifest inputs are supported without network/credentials.
sdlc prework --batch --repo JamesMillerBlog/agent-tools --project "Q4 Automation" --no-open
```

- Maximum fragment length: `160000` characters (`MAX_BATCH_FRAGMENT_LENGTH`).
- Maximum entries per batch URL: `30` (`MAX_BATCH_CONTRACTS`).
- Maximum grant line size: `16384` bytes (`MAX_CONTRACT_GRANT_LINE_BYTES`). Both the signed `sdlc-contract-batch-v1` submission and every materialized per-entry `sdlc-contract-grant-v1` ledger comment (which duplicates `plannerTests` at top level alongside `batchEntries`) are budgeted when splitting CLI batches and verified before any relay writes.
- Sorted entries above any cap are automatically split into sequential batch URLs. A single contract exceeding any cap fails closed.
- Duplicate `(repo, ticket)` entries and partial ticket exports (`meta.partial === true`) are rejected.

## Relay Behavior & Admin Patch

Locked relay changes are packaged in [agent-tools.patch](../patches/batch-approval/agent-tools.patch) (touching only `relay/contract-page.js`, `relay/contract-grants.js`, and `relay/worker.js`):

- **Single request / single rate-limit hit:** Submitting a batch of up to 30 contracts is one `POST /grant` request consuming 1 hit of `RATE_PER_IP = 5`.
- **Verification before writes:** `relayContractBatchGrant` verifies the WebAuthn signature and resolves every unique repo ledger before posting any comments. Tampered batches return HTTP `422` with zero writes.
- **Idempotent posting and retry:** On partial failure, the relay returns HTTP `502` `{ ok: false, batchHash, posted, failed, results }`. Retrying the exact same signed batch skips existing identical comments (counting them as landed in `posted`) and posts only missing ones.
- **Confirmation gating on the page:** The batch page verifies every contract hash, rejects unhashed summaries, renders via `textContent` only, shows all 3 permission checkboxes (default: plans-only) signed into the challenge, never claims approved before relay confirmation, and offers a **Retry** button that re-POSTs the already-signed line without re-signing.

## Human Verification After Landing the Admin Patch

1. Apply `patches/batch-approval/agent-tools.patch` on `main`.
2. Rebuild relay assets and deploy:
   ```sh
   node relay/build-assets.mjs
   ./relay/deploy.sh
   ```
3. Generate a 2-ticket batch URL with `sdlc prework --batch --repo JamesMillerBlog/agent-tools --file t1.json --file t2.json --no-open` and open it in a browser through Cloudflare Access.
4. Verify the scope banner, resolved SHA-256 hashes, derived summaries, and 3 permission checkboxes (plans-only default), and confirm toggling any box updates `Exact signed text`.
5. Approve once with a passkey and confirm the page waits for relay confirmation before showing approved and that one `sdlc-contract-grant-v1` comment per ticket lands on the designated ledger issue.
6. Confirm single-ticket `sdlc prework <ticket>` continues to work unchanged.
