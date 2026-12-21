# Proofs activation v3 (Linear contract + passkey hash grant)

This admin patch bundle activates the **v3 Linear contract gate** approved by James.
It is **inert** until a separately authorized admin applies it to `main`.

## What this replaces

This bundle **supersedes and replaces**:
- `patches/proofs-activation/` (v1 enrollment-file activation bundle)
- `patches/proofs-activation-v2/` (draft opt-in-skip bundle; discarded)
- Earlier standalone gate patches: `patches/proofs/`, `patches/proofs-scope/`, and `patches/proof-layout/`

Do **not** apply or stack the old activation bundles alongside this one.

## Files in this bundle

- `contract-gate.yml.txt` — base-branch workflow to install at `.github/workflows/contract-gate.yml`
- `contract-grants.json.template` — non-secret config template to install at `rules/contract-grants.json`
- `run-contract-gate.mjs.txt` — runner script invoked by the base-branch workflow (never executes PR head code)

## Exact apply order (admin only)

1. **Provision the contract grants ledger issue** (once per repo: `agent-tools` and `blog`).
   Create a dedicated GitHub issue titled e.g. `SDLC contract grants ledger` and record its issue number.
2. **Add `rules/contract-grants.json`** on `main` using `contract-grants.json.template`:
   ```json
   { "v": 1, "ledgerIssue": <ISSUE_NUMBER> }
   ```
   Commit and push to `main` (locked path under `rules/**`).
3. **Confirm GitHub Environment `proofs`** exists with a `main`-only deployment branch policy and contains the secret `LINEAR_READ_KEY` (read-only Linear API key; stored by James; never printed or read by agents).
4. **Deploy the updated relay and grant page** (`relay/worker.js`, `relay/contract-grants.js`, `relay/contract-store.js`, `grant-page-src/contract.js`, `grant-page-src/grant.js`) so `kind=contract` passkey approvals post signed comments to the ledger issue.
5. **Install the base-branch workflow** on `main`:
   ```sh
   cp patches/proofs-activation-v3/contract-gate.yml.txt .github/workflows/contract-gate.yml
   ```
   The workflow uses `pull_request_target` with code checked out **only from `main`** (PR head is never checked out or executed), runs inside `environment: proofs`, and passes `LINEAR_READ_KEY` and read-only `GH_TOKEN`.
6. **Approve contracts for in-flight tickets** (`JAM-359`, `JAM-362`, `JAM-363`, `JAM-349`):
   Run `sdlc prework <TICKET> --repo <owner/repo> --file <ticket-export>` and approve with James's passkey.
7. **Live verification (pending)**: run one PR event against the active workflow with the real `LINEAR_READ_KEY` after step 5. This PR does not run that live check because workers never handle `LINEAR_READ_KEY`.

## Workflow env and secret wiring

- `environment: proofs` (main-only deployment branch policy)
- `secrets.LINEAR_READ_KEY` — read-only Linear GraphQL token (only used by `contract-gate.yml` on `main`)
- `GH_TOKEN: ${{ github.token }}` — read-only permissions: `contents: read`, `issues: read`, `pull-requests: read`
- No PR head checkout, no write permissions, no secrets passed to any PR code or replay container.

## Honest gap: raw `orca orchestration worker-start`

`bin/start-agent` and `sdlc worker start` check the live ticket contract against the ledger before launching a worker and refuse with `ticket JAM-xxx has no approved contract: run sdlc prework JAM-xxx`.
That local check is a convenience only: the raw `orca orchestration worker-start` command does not run through `sdlc`.
The **base-branch CI gate job** (`contract-gate.yml`) is the authoritative enforcement for every PR.

## Rollback

To disable enforcement temporarily without losing contracts or grants, remove the required check or disable `.github/workflows/contract-gate.yml` on `main`. Do not add skip fallbacks or relax contract validation.
