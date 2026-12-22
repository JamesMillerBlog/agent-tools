# Ticket binding via v3 merge grant (admin patch bundle)

This bundle delivers the **locked-path admin changes** implementing **combined-review MUST-3**:
binding the Linear ticket ID to a PR through James's **passkey-signed merge grant** (`sdlc-grant-v3`),
never through author-controlled PR body or branch names alone.

It is **inert** until a separately authorized admin applies it to `main`.

## Relation to other bundles & exact apply order

1. `patches/image-bump-7e17860/` (PR 102) — already landed on `agent-tools` `c519558` and `blog` `baa9383` (`sha256:c803f1446fc1528ef53e6339f0fcb34f88af848bd2bf70fe4620167fcf99fe20`).
2. `patches/proofs-activation-v3/` — ledger issue + `rules/contract-grants.json` + base-branch `contract-gate.yml` (checks out `github.sha`, uses live PR body from GitHub API, wires `productionContractProofAdapters`).
3. **`patches/ticket-binding/`** (this bundle):
   - Apply `grant-v3.patch` instructions to locked grant verifier files (`src/lib/grant.js`, `bin/grant-verify.mjs`, `bin/grant-valid.mjs`) so `sdlc-grant-v3` verifies alongside `sdlc-grant-v2` (while keeping `sdlc-grant-v2` strictly disallowed from satisfying `resolveTrustedTicket()`).
   - Deploy grant-page preview changes per `grant-page-v3.md` (and `relay/worker.js` to accept `sdlc-grant-v3`).
   - Install `recheck-ticket-binding.yml.txt` (extending the recheck workflow so a new `sdlc-grant-v3` comment re-runs `contract-gate` and `proof-replay` for the granted head SHA with per-PR concurrency).
4. `patches/proof-replay/` (PR 108) — rebased onto `src/lib/contract-binding.js` with full read-only permissions (see table below).

## Full workflow permission table (MUST-2)

| Workflow | `actions` | `contents` | `issues` | `pull-requests` | `checks` |
| --- | --- | --- | --- | --- | --- |
| `.github/workflows/contract-gate.yml` (PR 98) | `read` | `read` | `read` | `read` | — |
| `.github/workflows/proof-replay.yml` (PR 108) | `read` | `read` | `read` | `read` | `read` |
| `.github/workflows/recheck-ticket-binding.yml` (this bundle) | `write` (rerun only) | `read` | `read` | `read` | — |

## Check-run summary vs artifact evaluation (grant-page preview)

The grant page needs to display the ticket, contract claims (requirements, argv checks, scope globs) and hash **before** James signs — without holding a Linear API key.

- **Recommended: check-run `output.summary`** (with a bounded `<!-- sdlc:contract-preview v1 -->` JSON block published by the pre-grant `contract-gate` run).
  - Readable directly via `GET /repos/{repo}/commits/{head}/check-runs`, which the grant page **already calls**.
  - No extra artifact zip download, no cross-origin redirect, no extra auth scope.
- **Alternative (Actions artifact)**: requires fetching an artifact zip redirect with auth and unzipping client-side; unnecessary complexity for a small (<16 KiB) JSON preview.
- **Security invariant**: the preview is untrusted display input until the grant page **recomputes `sha256(canonicalContract(contract))`** client-side from the displayed text, refuses to sign on mismatch, and signs `(repo, pr, head, ticket, contractHash, approvedAt, exp)` into `sdlc-grant-v3`.

## Files in this bundle

- `README.md` — this guide
- `grant-v3.patch` — specification/diff for extending locked `src/lib/grant.js` / `bin/grant-verify.mjs` / `bin/grant-valid.mjs`
- `grant-page-v3.md` — grant-page client-side display and hash recomputation contract
- `recheck-ticket-binding.yml.txt` — workflow template to re-run `contract-gate` and `proof-replay` when a `sdlc-grant-v3` comment arrives
