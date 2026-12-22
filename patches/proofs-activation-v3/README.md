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

> **Prerequisite:** `patches/image-bump-7e17860` (PR 102) has landed: `agent-tools` `main` (`c519558`) and `blog` `main` (`baa9383`) now pin `ghcr.io/jamesmillerblog/agent-tools/sdlc@sha256:c803f1446fc1528ef53e6339f0fcb34f88af848bd2bf70fe4620167fcf99fe20`. When bumping digests in the future, refresh pins with `patches/image-bump-7e17860/fill-digest.mjs` before enabling workflow changes. This bundle carries no `.patch` files and no hardcoded image digest — its workflow runs trusted `main` code via `setup-node` and applies by copying the template files below.

1. **Confirm `patches/image-bump-7e17860` (PR 102) is landed** (`image.lock` pinned to `sha256:c803f1446fc1528ef53e6339f0fcb34f88af848bd2bf70fe4620167fcf99fe20`).
2. **Provision the contract grants ledger issue** (once per repo: `agent-tools` and `blog`):
   ```sh
   gh issue create --repo JamesMillerBlog/agent-tools \
     --title "SDLC contract grants ledger" \
     --body "Append-only ledger of passkey-signed SDLC contract approvals. Comments without a valid passkey signature against rules/grant-credential.json are ignored."
   ```
   Repeat for `JamesMillerBlog/blog`. Record each issue number.
3. **Add `rules/contract-grants.json`** on `main` using `contract-grants.json.template`:
   ```sh
   cp patches/proofs-activation-v3/contract-grants.json.template rules/contract-grants.json
   # Edit ledgerIssue to the integer issue number from step 2:
   # { "v": 1, "ledgerIssue": <ISSUE_NUMBER> }
   git add rules/contract-grants.json
   git commit -m "chore(rules): configure contract grants ledger issue"
   ```
   (Locked path under `rules/**`; commit as admin on `main`.)
4. **Confirm GitHub Environment `proofs`** exists with a `main`-only deployment branch policy and contains the secret `LINEAR_READ_KEY` (read-only Linear API key; stored by James; never printed or read by agents).
5. **Deploy the updated relay and grant page** so `kind=contract` passkey approvals post signed comments to the ledger issue:
   ```sh
   node relay/build-assets.mjs
   node --test relay/private-page.acceptance.mjs
   cd relay && npx wrangler deploy
   ```
   (Builds `relay/assets/` from `grant-page-src/` including `contract.js` and `contract-format.js`, verifies all 7 relay acceptance tests pass, and deploys `relay/worker.js` with `relay/contract-grants.js` and `relay/contract-store.js`.)
6. **Install the base-branch workflow** on `main`:
   ```sh
   cp patches/proofs-activation-v3/contract-gate.yml.txt .github/workflows/contract-gate.yml
   git add .github/workflows/contract-gate.yml
   git commit -m "ci(proofs): enable base-branch Linear contract gate"
   ```
   The workflow uses `pull_request_target`, verifies `base.ref == default_branch` and a 40-hex `github.sha` **before** any step holding `LINEAR_READ_KEY`, checks out immutable `github.sha` only (PR head is never checked out or executed), runs inside `environment: proofs`, and wires real `loadProofs` and `verifyRecord` adapters via `productionContractProofAdapters`.
   Enrolment (`classifyEnrollment`): the contract gate and grant page are **opt-in**. A PR is enrolled if its author is `agent-sdlc-tools[bot]` (with `Bot` type when present; agents cannot opt out) **or** its head branch starts with `sdlc/`. A fork PR (`head.repo === null` or `head.repo.full_name !== base.repo.full_name`) using an `sdlc/` branch is treated as enrolled-and-failing (never a free pass). Non-enrolled PRs (e.g. human PRs, Dependabot, admin-patch PRs on non-`sdlc/` branches) receive a passing `contract-gate` check run with summary `not enrolled`; the grant page recomputes enrolment from live PR API data, still requires the trusted `contract-gate` check run to pass (and refuses if `check_run.output.summary` is present and disagrees), skips the ticket/contract check, and displays `not enrolled`. Note: GitHub Actions does not populate `check_run.output.summary` from `GITHUB_STEP_SUMMARY`, so when the workflow runs with read-only permissions (`checks` not written), the grant page treats an empty Actions job summary on a verified passing `contract-gate` run as consistent with the recomputed enrolment while refusing any explicit disagreement.
   Ticket resolution (`resolveTrustedTicket`): for enrolled PRs, requires **exactly one** `Ticket: JAM-n` trailer in the HEAD commit message, **exactly one** `Ticket: [JAM-n]` line in the PR body, and branch name `sdlc/<TICKET>/...` — all three must agree or fail closed. Gate and replay run fully before any grant.
   Grant confirmation: apply `patches/proofs-activation-v3/grant-page-contract-check.patch` (`git apply --check` clean on `main`) so the grant page fetches and verifies the trusted `contract-gate` check run for the exact head SHA (app `github-actions`, exact workflow path `.github/workflows/contract-gate.yml`, event `pull_request_target` on default branch, `head_sha` match, `conclusion === 'success'`, default-branch workflow ref), shows ticket/title/claims (or `not enrolled` for non-enrolled PRs), and refuses to offer signing otherwise.
   **Documented limit:** James's existing head-bound `sdlc-grant-v2` grant confirms the ticket and claims he saw for that exact head; it does **not** sign the contract hash directly. No new grant kind (`sdlc-grant-v3`), no contract preview block, and no recheck workflow are used. `grant-valid` stays the final required check.
7. **Approve contracts for in-flight tickets** (`JAM-359`, `JAM-362`, `JAM-363`, `JAM-349`):
   Run `sdlc prework <TICKET> --repo <owner/repo> --file <ticket-export>` and approve with James's passkey.
8. **Post-landing live verification (not run in this PR)**: run one PR event against the active workflow with the real `LINEAR_READ_KEY` after step 6. Workers never read or handle `LINEAR_READ_KEY`.

## Workflow env and secret wiring

- `environment: proofs` (main-only deployment branch policy)
- `secrets.LINEAR_READ_KEY` — read-only Linear GraphQL token (only used by `contract-gate.yml` on `main`)
- `GH_TOKEN: ${{ github.token }}` — read-only permissions: `actions: read`, `contents: read`, `issues: read`, `pull-requests: read`
- No PR head checkout, no write permissions, no secrets passed to any PR code or replay container.

## Honest gap: raw `orca orchestration worker-start`

`bin/start-agent` and `sdlc worker start` check the live ticket contract against the ledger before launching a worker and refuse with `ticket JAM-xxx has no approved contract: run sdlc prework JAM-xxx`.
That local check is a convenience only: the raw `orca orchestration worker-start` command does not run through `sdlc`.
The **base-branch CI gate job** (`contract-gate.yml`) is the authoritative enforcement for every PR.

## Known limit: grant revocation (NICE-4)

Contract grants have no revocation list prior to expiry (`exp` is capped at **24 hours** from `approvedAt`). Editing a ticket's `## Proof contract` block immediately invalidates the old hash, but reverting the block back to a previously approved hash within 24 hours re-activates that earlier approval until `exp` passes.

## Rollback

To disable enforcement temporarily without losing contracts or grants, remove the required check or disable `.github/workflows/contract-gate.yml` on `main`. Do not add skip fallbacks or relax contract validation.
