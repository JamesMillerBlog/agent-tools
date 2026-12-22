# Grant page v3 contract preview & signing contract (admin/style lane)

Before James signs a `sdlc-grant-v3` merge grant for an enrolled PR:

1. **Fetch preview**: Read the `contract-gate` check-run summary for `head.sha` via
   `GET /repos/{repo}/commits/{head}/check-runs` (already called by `grant-page-src/grant.js`).
   Extract the single bounded `<!-- sdlc:contract-preview v1 -->...<!-- /sdlc:contract-preview -->` JSON block.
   The grant page **never** holds a Linear API key.
2. **Validate & recompute hash client-side**:
   - Parse with strict duplicate-key-rejecting JSON parser (`contractJSON`).
   - Validate schema with `validateContract(ticket, schema)` from `contract-format.js`.
   - Recompute `hash = sha256(canonicalContract(contract))` using WebCrypto.
   - **Refuse to sign** if the recomputed hash differs from `preview.hash`.
3. **Display before signing** (all via `.textContent`, never HTML):
   - Repository, PR number, full head SHA
   - Ticket ID (`JAM-xxx`)
   - `Contract SHA-256: <hash>`
   - Every requirement (`id`, `claim`, `JSON.stringify(check)` argv array)
   - Every `allowed-files` scope glob
4. **Sign `sdlc-grant-v3`**:
   Build payload `{ kind: 'grant-v3', repo, pr, sha, ticket, contractHash: hash, approvedAt, exp }`,
   compute challenge `sha256(ticketGrantPayload(payload))` (base64url), request WebAuthn assertion
   from the registered passkey, and POST the encoded `sdlc-grant-v3 ...` line to `POST /grant`.
