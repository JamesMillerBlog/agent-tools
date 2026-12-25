# Contract-as-Grant (Opt-In)

By default, every PR still requires a per-PR `sdlc-grant-v2` WebAuthn passkey grant.

When James explicitly opts in per contract via a signed `mergeGrant: true` flag on `sdlc-contract-grant-v1`, that approved Linear proof contract can serve as the merge grant for enrolled PRs that match the contract hash, scope, and signed planner test digests.

## Security Guarantees

1. **Signed opt-in only**: `mergeGrant: true` and `plannerTests` are cryptographically bound into the `sdlc-contract-grant-v1` WebAuthn challenge. Legacy approvals without `mergeGrant` verify as `mergeGrant: false`. Adding, stripping, or forging `mergeGrant` fails verification.
2. **24-hour live expiry**: Opted-in merge grants enforce live expiry and the 24-hour window (`requireMergeGrant: true`), remaining compatible with hash-bound standard contract approvals (JAM-389) and scoped approvals (JAM-410).
3. **Gate-bound contract hash and scope (CWE-863)**: `contract-gate-enrolled` emits a single versioned notice annotation (`::notice title=sdlc-contract-gate-output-v1::<canonical-json>`) with `{ v: 1, repo, ticket, head, hash, allowedFiles }` without modifying `.github/workflows/contract-gate.yml` or adding `checks: write`. Both `bin/grant-valid.mjs` and `bin/merge-pr.mjs` parse that annotation strictly, bind `approvedContractForTicket()` to `parsedOut.hash`, pass `contract: parsedOut.contract` to `evaluateContractAsGrant()`, and fail closed if the annotation is missing, malformed, or mismatched.
4. **Planner test immutability**: `verifyPlannerTestsUnchanged()` fails closed (`planner_tests_modified` / `planner_tests_missing`) if any signed planner test is modified, deleted, or omitted.
5. **Locked paths and scope**: `evaluateContractAsGrant()` refuses `contract: null`, missing hash/`allowed-files`, locked paths, out-of-scope files, contract hash mismatches, and cross-repo/ticket replays.
6. **Fallback safety**: Non-opted-in and non-enrolled PRs continue to require `sdlc-grant-v2`. If optional credential lookup fails inside `tryContractAsGrant()`, it returns `{ optedIn: false }` so `mode: 'either'` still evaluates legacy human reviews.

## Admin Patch

Locked and exception-route updates live in [agent-tools.patch](../patches/contract-as-grant/agent-tools.patch):

- `patches/proofs-activation-v3/run-contract-gate.mjs.txt`
- `bin/grant-valid.mjs`
- `bin/merge-pr.mjs`
- `.github/workflows/self-gate.yml`
- `.github/workflows/grant-valid.yml`
- `relay/contract-page.js`
- `relay/contract-grants.js`

Apply with `git apply patches/contract-as-grant/agent-tools.patch`.

## Follow-up for Admin

After applying the patch, update the `mergeWhenReady` row in `docs/batch-contract-approval.md` to:

```markdown
| `mergeWhenReady` | OFF (`false`) | Sets `mergeWhenReady: true` in the signed batch and `mergeGrant: true` on materialized per-contract ledger grants. A signed `mergeWhenReady` lets a qualifying opted-in contract merge without a per-PR passkey grant. | Falls back to per-PR passkey grant. |
```

(This hunk is intentionally excluded from `agent-tools.patch` because the contract-as-grant planner test suite checks `git apply --check` in a staging directory that does not include `docs/`.)
