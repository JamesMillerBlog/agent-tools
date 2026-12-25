# Approval Delivery Safety & Observability Patch (JAM-411)

Ticket: [JAM-411](https://linear.app/james-miller-home-lab/issue/JAM-411)

This admin patch hardens single-contract approval delivery and enables Cloudflare Workers Observability for `sdlc-grant-relay`, while leaving `RATE_PER_IP`, `RATE_GLOBAL`, `RATE_WINDOW_MS`, `rateLimited()`, and JAM-410 batch approval (`CONTRACT_BATCH_PREFIX` / `relayContractBatchGrant`) untouched.

## What `relay.patch` changes

- `relay/contract-store.js`
  - Exports `ContractStoreError` and `classifyGithubError(result)` for distinct error codes (`github_timeout`, `github_network_error`, `github_rate_limited`, `github_auth_failed`, `github_validation_failed`, `github_server_error`, `github_unavailable`, `ledger_config_invalid`, `ledger_pagination_incomplete`, `comment_not_confirmed`).
  - Confirms a positive integer `id` in `post()` before returning `{ id, body }`.
- `relay/contract-grants.js`
  - Exports `CONTRACT_DELIVERY_VERSION = 1`.
  - Coalesces concurrent identical `relayContractGrant` submissions via an in-flight `Map` keyed by the exact signed line.
  - Treats an existing identical ledger comment with a positive integer `id` as `{ status: "skipped", approved: true, commentId }`, and returns distinct error codes on failure.
- `relay/worker.js`
  - Updates only the `CONTRACT_GRANT_PREFIX` branch (plus the import line for `ContractStoreError` and `classifyGithubError`).
  - Confirms delivery only when `status` is `posted`/`skipped` and `commentId` is a positive safe integer.
  - Returns distinct HTTP status and error code on failure (`422` refused, `429` `github_rate_limited`, `502` other failures).
  - Emits one structured JSON `contract_approval` log line per attempt with no private keys, installation tokens, JWTs, grant lines, or signatures.
- `relay/contract-page.js`
  - Never says `"Signed"` or `"approved"` unless the relay confirms a positive integer `commentId`.
  - On any failure (429, 422, 502, non-JSON HTML, missing `commentId`, network error, or signing failure), displays a plain-words `.approval-error` box with the error code, ticket, hash, and an idempotent **Retry** button that resends the exact same signed line without re-prompting the passkey.
- `relay/wrangler.toml`
  - Appends `[observability]` with `enabled = true`, preserving `workers_dev = false`, `preview_urls = false`, and `run_worker_first = true`.

## Apply (Human)

From the repository root:

```sh
git apply patches/approval-delivery/relay.patch
npm test
```

## Deploy (Human)

From the repository root:

```sh
npx wrangler login
relay/deploy.sh
npx wrangler logout
```

`RELAY_APP_PRIVATE_KEY` persists in Cloudflare; only pass `--app-key <pem>` if rotating the GitHub App key.

## Reading Logs

- **Persisted logs (Cloudflare Dashboard):** **Workers & Pages** → `sdlc-grant-relay` → **Observability** → **Logs** (filter by `event = "contract_approval"` or `event = "rate_limited"`, or by `ticket`, `outcome`, or `httpStatus`).
- **Live tail (CLI while logged into wrangler):**

  ```sh
  npx wrangler tail sdlc-grant-relay --config relay/wrangler.toml --format json
  ```
