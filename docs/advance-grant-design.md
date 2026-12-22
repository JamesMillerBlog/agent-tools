# Advance (Scoped) Grant Design (JAM-368)

Status: **DESIGN ONLY** (docs-only PR; no code, no locked paths, no workflow changes).
Applies to: `JamesMillerBlog/agent-tools` and `JamesMillerBlog/blog`.
Supersedes: `/tmp/advance-grant-proposal.md` (updated for James's decision on item 115, 2026-12-22).

## Context and Build Order

- **James decision (item 115, 2026-12-22)**: No batch cap. One passkey approval covers **any number of PRs**, whether or not they are open yet, and is flexible per requesting agent (mostly Orca bots; intended for a lead bot running many workers).
- **Patricia constraint**: Build order is **after the demo**, placed in the 9-step plan immediately after the exception-path step (step 2). It is **grant code** (inside `GATE_GRANT_EXCEPTION_PATHS`) and **must never cover exception-set files** — changes to `GATE_GRANT_EXCEPTION_PATHS` still require a head-bound `sdlc-grant-exception-v1` grant (or Patricia's admin patch).
- **Head-bound safety preserved**: Head-bound `sdlc-grant-v2` grants remain available and unchanged. An advance grant replaces only the per-head merge tap for eligible, non-exception PRs inside its signed scope; every PR must still pass every required check and its JAM-374 ticket contract (`allowed-files`).

---

## 1. Goals and Non-Goals

### Goals
- Let James approve once with his registered WebAuthn passkey so a named lead agent (e.g., an Orca lead bot) can merge **any number of future or existing PRs** that match the signed scope until expiry or revocation.
- Remove the `MAX_ENTRIES = 10` friction without widening `sdlc-grant-v2` semantics: `sdlc-grant-v2` stays strictly head-bound (`repo#pr@sha`).
- Keep hard cryptographic enforcement: verifier reads only base-ref credentials/config and ledger comments, never trusts comment authors, and fails closed on missing/ambiguous/expired/revoked state.
- Guarantee instant revocation, full per-merge audit trail, and strict exclusion of `GATE_GRANT_EXCEPTION_PATHS`.

### Non-Goals
- Replacing `sdlc-grant-exception-v1` or allowing advance grants to touch workflows, grant/gate code, relay, trust pins, or supply-chain manifests.
- Weakening `sdlc / gate`, `contract-gate-enrolled`, attestation, CodeRabbit thread resolution, or `allowed-files` enforcement.
- Changing the `sdlc-grant-v2` format or raising `MAX_ENTRIES` in `src/lib/grant.js` (out of scope here; advance grants avoid the batch-size cap altogether).
- Building multi-key/RBAC delegation or sub-signing by bots (only James's registered passkey in `rules/grant-credential.json` can sign or revoke).
- Changing GitHub App permissions for `agent-sdlc-tools` (must stay without `workflows` and `checks:write`, per `REQ-GV-10`).

---

## 2. Threat Model

| Threat | Attack Vector | Impact | Mitigation |
| --- | --- | --- | --- |
| **Stolen or replayed grant** | Valid `sdlc-grant-advance-v1` line copied to another repo, PR, or time window | Unauthorized merge outside approved scope | Domain-separated prefix `sdlc-grant-advance-v1`; signed payload binds `repos`, `agentId`, `scope`, `issuedAt`, `exp`, and random `nonce`; verifier rejects replay across repos, after `exp`, or after revocation of that `nonce`. |
| **Agent impersonation** | Unrelated bot or human opens a PR claiming the granted `agentId` | Wrong agent merges under lead's grant | Because `agent-sdlc-tools[bot]` is shared by all workers (Section 4), cryptographic identity of the GitHub App alone cannot distinguish bots. Bind scope to verifiable PR attributes (ticket allowlist/prefix, branch prefix, and approved contract hash where required) and require explicit `Agent:` metadata agreement (advisory, never sole gate). |
| **Scope creep** | Lead or worker widens what an advance grant covers by editing PR text, Linear tickets, or `.sdlc/protected-paths` | Code merged outside James's intent | `allowed-files` is pinned by the passkey-approved `sdlc-contract-grant-v1` hash (any Linear edit invalidates the contract hash); `GATE_GRANT_EXCEPTION_PATHS` is pinned in base-ref code (`src/lib/exception-paths.js`) and **unconditionally excluded** from advance grants. |
| **Worker-forged PRs** | Compromised worker pushes malicious code on an enrolled branch matching the grant's ticket/scope | Bad code lands without James reading the head SHA | Explicit accepted trade-off of advance grants, bounded by: (a) required CI (`test`, `sdlc / gate`, GitGuardian), (b) approved contract `allowed-files` + proofs, (c) attestation, (d) CodeRabbit threads resolved, (e) zero `GATE_GRANT_EXCEPTION_PATHS` edits, (f) short default expiry (8 h) and instant revocation. |
| **Grant outliving intent** | Lead finishes the batch; grant stays live and later PRs merge unexpectedly | Unintended merges after task completion | Default expiry 8 h, hard cap 24 h (`MAX_ADVANCE_LIFETIME_MS`); optional `maxPrs` cap; explicit revocation (`sdlc-grant-advance-revoke-v1`) read at every `grant-valid` and `bin/merge-pr.mjs` check. |
| **Ledger/comment flooding** | Attacker posts junk `sdlc-grant-advance-v1` or fake revoke lines | DoS or hiding a valid grant/revoke | Verifier checks revocation lines **first** (with WebAuthn signature); applies relay-priority ordering + per-author attempt cap (`MAX_PER_AUTHOR_ATTEMPTS = 10` from JAM-373); fails closed if pagination bound (`MAX_COMMENT_PAGES`) is hit without complete revocation scan. |
| **Exception-set bypass** | PR mixes a normal change with a single file in `GATE_GRANT_EXCEPTION_PATHS` (rename, copy, delete, mode-only, symlink) | Gate/grant/workflow code merges on advance grant | `grant-valid` and `bin/merge-pr.mjs` check `GATE_GRANT_EXCEPTION_PATHS` independently of the advance grant. Any overlap fails closed with `exception_grant_missing` unless a head-bound `sdlc-grant-exception-v1` is also present. |
| **Cross-kind grant confusion** | `sdlc-grant-advance-v1` passed to `sdlc-grant-v2` or `sdlc-grant-exception-v1` verifier (or vice versa) | Wrong grant satisfies wrong gate | Strict prefix + `kind` + challenge domain separation in every parser/verifier. Cross-kind lines always return `malformed` / refused. |

---

## 3. Grant Format (`sdlc-grant-advance-v1`)

Domain-separated prefix: **`sdlc-grant-advance-v1`** (matches repository convention: `sdlc-grant-v2`, `sdlc-contract-grant-v1`, `sdlc-grant-exception-v1`). Never accepted by `verifyGrant()` (`sdlc-grant-v2`), `verifyContractGrant()` (`sdlc-contract-grant-v1`), or `verifyExceptionGrant()` (`sdlc-grant-exception-v1`).

### Wire Format
Single base64url-encoded UTF-8 JSON line (max 8 KiB serialized, duplicate JSON keys rejected via `contractJSON`):

```text
sdlc-grant-advance-v1 <base64url-json>
```

### Signed Payload Schema
```json
{
  "v": 1,
  "kind": "advance",
  "repos": ["JamesMillerBlog/agent-tools"],
  "agent": {
    "id": "keith-lead",
    "kind": "orca-lead",
    "appLogin": "agent-sdlc-tools[bot]"
  },
  "scope": {
    "tickets": ["JAM-380", "JAM-381"],
    "ticketPrefix": null,
    "branchPrefix": "sdlc/",
    "allowedFiles": null,
    "requireApprovedContract": true
  },
  "maxPrs": null,
  "issuedAt": "2026-12-22T14:00:00.000Z",
  "exp": "2026-12-22T22:00:00.000Z",
  "nonce": "<32-byte-base64url-random>",
  "credId": "<base64url>",
  "authenticatorData": "<base64url>",
  "clientDataJSON": "<base64url>",
  "signature": "<base64url>"
}
```

### Field Rules
- **`v`**: literal `1`.
- **`kind`**: literal `"advance"`.
- **`repos`**: non-empty, deduplicated, UTF-16 code-unit sorted subset of `ALLOWED_REPOS` (`JamesMillerBlog/agent-tools`, `JamesMillerBlog/blog`).
- **`agent`**:
  - `id`: non-empty slug (`^[a-z0-9][a-z0-9._-]{0,63}$`), human-readable name of the requesting lead/bot (e.g. `keith-lead`).
  - `kind`: `"orca-lead" | "orca-worker" | "named-bot"`.
  - `appLogin`: expected GitHub PR author login, default `"agent-sdlc-tools[bot]"`.
- **`scope`** (at least one selector required; never unrestricted `*`):
  - `tickets`: optional UTF-16 sorted list of exact Linear ticket IDs (`^JAM-\d+$`).
  - `ticketPrefix`: optional prefix selector (e.g. `"JAM-"` — rejected unless `requireApprovedContract: true`).
  - `branchPrefix`: optional prefix, default `"sdlc/"` (must start with `sdlc/` so PRs stay enrolled in `classifyEnrollment`).
  - `allowedFiles`: optional intersection cap (validated with `validateContractGlob` from JAM-374; cannot contain root wildcards or overlap `GATE_GRANT_EXCEPTION_PATHS`). When non-null, a PR's changed files must satisfy **both** the ticket contract's `allowed-files` **and** this cap.
  - `requireApprovedContract`: boolean, default `true`. When `true`, every PR must pass `contract-gate-enrolled` against a valid `sdlc-contract-grant-v1` approval.
- **`maxPrs`**: `null` (unlimited — **default**, per James's item 115 decision) or positive integer `>= 1`. Optional ceiling James can type on the grant page when he wants one.
- **`issuedAt` / `exp`**: strict canonical ISO-8601 UTC millisecond strings (`STRICT_ISO`).
  - Requires `issuedAt <= now < exp` and `exp > issuedAt`.
  - **Default expiry**: **8 hours** from `issuedAt`.
  - **Hard cap**: **24 hours** (`MAX_ADVANCE_LIFETIME_MS = 24 * 60 * 60 * 1000`), matching `MAX_GRANT_LIFETIME_MS` in `src/lib/grant.js`.
- **`nonce`**: 32 cryptographically random bytes, base64url-encoded (43 chars). Unique identifier of the grant; used for revocation and audit correlation.
- **WebAuthn fields**: `credId`, `authenticatorData`, `clientDataJSON`, `signature` — verified identically to `src/lib/grant.js` and `src/lib/contract-grant.js` (ES256 P-256 against base-ref `rules/grant-credential.json`, `type === "webauthn.get"`, `crossOrigin !== true`, exact `origin`, `rpIdHash`, `UP=1`, `UV=1`).

### Canonical Challenge
```text
base64url(SHA-256(UTF-8 "sdlc-grant-advance-v1\n" + canonicalJSON({
  v, kind, repos, agent, scope, maxPrs, issuedAt, exp, nonce
})))
```

### Storage and Reading: Ledger Comment vs Relay
**Recommendation: Store in the trusted GitHub ledger issue (same transport as `sdlc-contract-grant-v1`), published through `sdlc-grant-relay`.**

| Option | Pros | Cons | Verdict |
| --- | --- | --- | --- |
| **GitHub ledger issue comments** (`rules/advance-grants.json` on default branch, reusing `relay/contract-store.js` pattern) | Durable, append-only history, readable by both GitHub Actions (`grant-valid`) and local `bin/merge-pr.mjs` with existing GitHub tokens, zero new stateful infra, no trust in relay uptime for verification. | Bounded pagination (`MAX_COMMENT_PAGES = 20`, 2,000 comments) — mitigated by rollover/archive of expired ledger issues. | **Recommended** |
| **Cloudflare Worker KV / D1 inside `relay/`** | Fast reads, low pagination cost. | Makes the relay a **trusted availability dependency** and introduces a second source of truth that `bin/merge-pr.mjs` and Actions cannot verify independently of the relay. | Rejected |
| **PR comments** | Simple for single PRs. | Does not cover PRs that have not been opened yet. | Rejected |

Reuse the `rules/contract-grants.json` pattern: add **`rules/advance-grants.json`** (`{ "v": 1, "ledgerIssue": <n> }`, inside `GATE_GRANT_EXCEPTION_PATHS`) read strictly from the default branch commit SHA. The relay (`relay/worker.js`) verifies the signature and posts the grant line to the ledger issue (comment body holds metadata + the raw `sdlc-grant-advance-v1 ...` line); `grant-valid` and `bin/merge-pr.mjs` re-verify every signature and never trust the relay or comment author.

---

## 4. Agent Identity Binding and Verification

**Honest constraint**: Today, all worker PRs are authored by the **shared** GitHub App `agent-sdlc-tools[bot]`. GitHub's PR API (`pr.user.login`) cannot cryptographically distinguish "Keith's lead session" from "worker #7" or from another Orca bot using the same installation token.

Therefore, identity verification uses **two layers**:

1. **Hard (unforgeable by PR author without breaking scope/gate)**:
   - `pr.user.login === agent.appLogin` (`agent-sdlc-tools[bot]` with `type === 'Bot'`).
   - `pr.head.ref` starts with `scope.branchPrefix` (default `sdlc/`), keeping the PR enrolled (`classifyEnrollment`).
   - Same-repo check (`!isFork` from `classifyEnrollment`).
   - `resolveTrustedTicket()` (`Ticket: JAM-n` commit trailer + branch + PR body all agreeing) matches `scope.tickets` (or `scope.ticketPrefix` + approved contract).
   - If `scope.requireApprovedContract === true`, the PR carries a valid `sdlc-contract-grant-v1` contract approval.
2. **Advisory / Audit (non-cryptographic until per-bot keys or dispatch tokens exist)**:
   - Optional PR commit trailer / body field `Grant-Agent: <agent.id>` (and optional `Grant-Worker: <worker-id>`) matching `agent.id`. This prevents accidental cross-bot consumption of another lead's grant and populates the audit trail, **but a compromised worker sharing `agent-sdlc-tools[bot]` can spoof it**.
   - **Follow-up path (not in v1)**: If cryptographic per-bot identity is needed later, give each lead bot a dedicated GitHub App (distinct `pr.user.login` / `app.id`) or an ephemeral Ed25519 attestation key signed into the commit. That is outside v1; v1 relies on **tight scope + contract + `exceptionPaths` exclusion + short expiry + revocation** as the real security boundary.

---

## 5. Interaction with Existing Components

| Component | Interaction |
| --- | --- |
| **`sdlc-grant-v2` (head-bound grant)** | **Coexists, precedence order**: `grant-valid` evaluates `sdlc-grant-v2` first. If a valid current-head `sdlc-grant-v2` exists, it passes immediately (no advance-grant audit entry). Otherwise, if an active, unrevoked `sdlc-grant-advance-v1` covers the PR, it passes with summary naming the advance grant `nonce` and `agent.id`. |
| **`sdlc-grant-exception-v1` (JAM-374)** | **Strictly independent**. If the PR touches **any** path in `GATE_GRANT_EXCEPTION_PATHS` (including renames, copies, deletions, mode-only changes), an advance grant **never** satisfies the exception check. Both `sdlc / grant-valid` (`REQ-GV-11`) and `bin/merge-pr.mjs` fail closed with `exception_grant_missing` unless a valid head-bound `sdlc-grant-exception-v1` is also present. |
| **`sdlc / grant-valid` waiting state (JAM-373)** | Keeps the same check name (`sdlc / grant-valid`, `integration_id: 15368`) and Option A state machine (`in_progress` while waiting, `completed/success` when valid, `completed/failure` on real error). A PR with no `sdlc-grant-v2` and no matching advance grant stays `in_progress` (`Waiting for grant`). A PR matching a **revoked** or **expired** advance grant reports `completed/failure` with the specific code (`advance_grant_revoked` / `advance_grant_expired`) if that grant would otherwise have covered it — or `pending` if no grant ever targeted it (see Open Decision 3). `grant-valid.yml` listens on `issue_comment` on the ledger issue as well as PR comments (or via `schedule` / `workflow_dispatch` — see Open Decision 4). |
| **`bin/merge-pr.mjs`** | Inside `doMerge()`, right before `gh pr merge`, re-verifies **live**: (1) either a valid `sdlc-grant-v2` for `headRefOid` **or** a valid, unexpired, **unrevoked** `sdlc-grant-advance-v1` matching repo/ticket/branch/contract/`maxPrs` read directly from the ledger issue; (2) if any file matches `GATE_GRANT_EXCEPTION_PATHS`, a valid head-bound `sdlc-grant-exception-v1`. If `maxPrs` is set, re-checks the audit count right before merge. Writes the audit record immediately after merge (or reserves slot before merge — Section 8). |

---

## 6. What Every Merged PR Must Still Pass

An advance grant **never** bypasses any of the following on the exact merge head SHA:
1. All ruleset required checks green (`sdlc / gate`, `test` / `Dependency Audit` / `Secret Scan`, `GitGuardian Security Checks`, `sdlc / grant-valid`).
2. `contract-gate-enrolled` green: ticket binding (`resolveTrustedTicket`), valid non-expired `sdlc-contract-grant-v1` approval (when `requireApprovedContract: true`), every changed file inside `allowed-files` (and `scope.allowedFiles` if set), raw git mode check (no `120000` symlink or `160000` submodule).
3. Zero changes to `GATE_GRANT_EXCEPTION_PATHS` unless covered by a valid head-bound `sdlc-grant-exception-v1` (or Patricia's admin patch).
4. Container attestation verified (`src/lib/attest.js`) where required by `sdlc / gate`.
5. All CodeRabbit / review threads replied to and resolved, no merge conflicts, PR open and non-draft targeting the default branch.
6. Non-empty `Summary`, `Verification`, and `Risks` in PR body (`sdlc / gate`).
7. Exact `headRefOid` match at merge time (`--match-head-commit`).

---

## 7. Revocation and Expiry Behaviour

### Instant Revocation (`sdlc-grant-advance-revoke-v1`)
- **Format**: separate domain-separated signed line posted to the **same ledger issue**:
  ```text
  sdlc-grant-advance-revoke-v1 <base64url-json>
  ```
  Payload: `{ "v": 1, "kind": "advance-revoke", "repo": "<repo>", "nonce": "<grant-nonce-or-*>", "revokedAt": "<STRICT_ISO>", "reason": "<short-text>", "credId", "authenticatorData", "clientDataJSON", "signature" }`.
  - Setting `"nonce": "*"` acts as a signed **revoke-all** for that repo (kill switch).
- **Authority**: signed with James's registered passkey (`rules/grant-credential.json`). Verifier ignores comment author; only the WebAuthn signature counts.
- **Effect**: **Immediate before the next merge.** Both `grant-valid` and `bin/merge-pr.mjs` read the full ledger issue comments (bounded to `MAX_COMMENT_PAGES = 20`, failing closed on incomplete pagination) and check all valid revocation signatures **before** accepting any advance grant.
- **Already-merged PRs**: unaffected (revocation is forward-only; revert manually if needed).
- **Emergency non-passkey kill switch**: repo-level boolean/env flag (Section 11) for Patricia if James's passkey device is unavailable.

### Expiry Behaviour
- `exp` is checked at `grant-valid` time **and** re-checked inside `bin/merge-pr.mjs` `doMerge()` right before `gh pr merge`.
- If `now >= exp`, the grant is rejected with `advance_grant_expired`.
- A PR already showing `completed/success` under an advance grant flips to `completed/failure` (`code: 'advance_grant_expired'`) on the next `grant-valid.yml` sweep (same pattern as JAM-373 Decision 2), and `bin/merge-pr.mjs` refuses to merge even if the check run hasn't refreshed yet.
- If a PR is open when an advance grant expires, it simply falls back to needing a new advance grant or a head-bound `sdlc-grant-v2` grant.

---

## 8. Audit Trail

Every merge authorized by an advance grant MUST record an append-only audit entry **on the ledger issue** (same issue as the grant, so James can inspect one thread for everything):

```text
<!-- sdlc-advance-use-v1 {"nonce":"...","repo":"...","pr":142,"head":"<sha40>","ticket":"JAM-380","agentId":"keith-lead","mergedAt":"2026-12-22T15:12:04.123Z","mergeCommit":"<sha40>"} -->
Used advance grant `<nonce8>` (agent `keith-lead`): merged `JamesMillerBlog/agent-tools#142` (`JAM-380`) at `<head7>` -> `<merge7>`.
```

- **Written by**: `bin/merge-pr.mjs` (or a trusted Actions workflow triggered on `pull_request: closed` when `merged == true`, for the case where a PR is merged outside `bin/merge-pr.mjs` — see Open Decision 5).
- **When `maxPrs` is set**: count distinct `pr` numbers in audit entries for that `nonce` (re-read live before `gh pr merge`). Because GitHub issue comments have no atomic compare-and-swap, `bin/merge-pr.mjs` acquires a best-effort reservation comment before merging and refuses if `used >= maxPrs`; true race-freedom for capped grants requires serializing merges through one runner (e.g., `merge-pr.mjs` lock or single-concurrency workflow).
- **Digest / visibility**: Grant page lists every active advance grant, its scope summary, and the count + links of PRs merged under it.

---

## 9. Grant Page UX

Added as a separate tab/view on the private grant page (`relay/private-page.mjs` + `grant-page-src/`). All dynamic text rendered strictly via `textContent` (never `innerHTML`).

What James sees **before** tapping his passkey:
1. **Plain-language summary banner** (amber/red warning):
   - *"Advance grant: you are approving **unlimited** future and open PRs (no batch cap) matching the scope below, without reviewing individual commits. Expires **2026-12-22 22:00 UTC (8 h)**."*
   - (If `maxPrs` is set: *"up to **N** PRs"* instead of *"unlimited"*.)
2. **Scope card**:
   - **Repositories**: exact list.
   - **Agent**: `<agent.id>` (`<agent.kind>`, GitHub app `agent-sdlc-tools[bot]`). Explicitly notes: *"Shared GitHub App identity — scope and contract checks are the hard boundary."*
   - **Tickets / Branch**: exact ticket IDs (or prefix) and branch prefix (`sdlc/`).
   - **Allowed-files cap**: if set; otherwise *"Each PR's approved ticket contract `allowed-files`."*
   - **Contract required**: Yes/No badge (default Yes).
3. **Permanent exclusion notice**:
   - *"NEVER covers gate, grant, relay, workflow, rule, or supply-chain files (`GATE_GRANT_EXCEPTION_PATHS`). Those PRs will still stop and require a separate `sdlc-grant-exception-v1` signature."*
4. **Controls**:
   - Optional `Max PRs` input (blank = unlimited).
   - Expiry selector (default **8 h**, max **24 h**).
   - Explicit **Approve Advance Grant** button (visually distinct from head-bound `sdlc-grant-v2` and `sdlc-grant-exception-v1` buttons).
5. **Active Grants & Revoke panel**:
   - Lists every unexpired, unrevoked advance grant from the ledger: `nonce8`, `agent.id`, scope summary, time remaining, PR count used (with links), and a one-tap **Revoke** button (passkey-signed `sdlc-grant-advance-revoke-v1`).
   - Includes a **Revoke All Advance Grants** emergency button (`nonce: "*"`).

---

## 10. Failure Codes

All codes are returned deterministically by the shared verifier (`src/lib/advance-grant.js`), surfaced in `sdlc / grant-valid` check output and `bin/merge-pr.mjs` stderr:

| Code | Meaning | Fail-Closed Action |
| --- | --- | --- |
| `advance_grant_disabled` | Kill switch is active (`ADVANCE_GRANTS_ENABLED=false` or `rules/advance-grants.json` missing/disabled) | Reject advance grant; fall back to `sdlc-grant-v2` |
| `advance_grant_malformed` | Invalid base64url, JSON, duplicate key, schema, or cross-kind prefix | Reject line |
| `advance_grant_ledger_unavailable` | Cannot read `rules/advance-grants.json` or ledger issue comments, or pagination incomplete (`>20` pages) | Fail closed (`failure`) |
| `advance_grant_revoked` | Matching `sdlc-grant-advance-revoke-v1` (exact `nonce` or `"*"`) exists in ledger | Reject grant |
| `advance_grant_expired` | `now >= exp` or `issuedAt > now` | Reject grant (`failure` if it matched this PR) |
| `advance_grant_exp_too_far` | `exp - issuedAt > 24 h` | Reject grant |
| `advance_grant_bad_signature` | ES256 signature, `credId`, `origin`, `rpIdHash`, `challenge`, `UP`, or `UV` invalid | Reject grant |
| `advance_grant_repo_mismatch` | PR repo not in `grant.repos` | Skip grant |
| `advance_grant_agent_mismatch` | PR author != `agent.appLogin`, or `Grant-Agent` trailer present and != `agent.id` | Skip grant |
| `advance_grant_scope_mismatch` | Branch prefix, ticket, or `allowedFiles` cap does not match PR | Skip grant |
| `advance_grant_contract_missing` | `requireApprovedContract: true` and PR lacks valid `sdlc-contract-grant-v1` approval | Fail closed |
| `advance_grant_max_prs_reached` | Distinct merged PRs for `nonce` >= `grant.maxPrs` | Reject grant |
| `exception_grant_missing` | PR touches `GATE_GRANT_EXCEPTION_PATHS` without a valid `sdlc-grant-exception-v1` (reused from JAM-373/374) | Fail closed |

---

## 11. Migration, Rollout, and Kill Switch

### Build Order (per Patricia)
1. **Demo first** (no advance-grant code ships before the demo).
2. **Step 2 in 9-step plan** — JAM-374 exception-path enforcement (`GATE_GRANT_EXCEPTION_PATHS` + `sdlc-grant-exception-v1`) lands and is deployed.
3. **Immediately after Step 2** — Advance grant step (lands via admin patch or `sdlc-grant-exception-v1`, since all files below are grant code inside `GATE_GRANT_EXCEPTION_PATHS`):
   - Create `rules/advance-grants.json` pointing to a dedicated ledger issue (separate from `rules/contract-grants.json` issue 115, or shared — see Open Decision 1).
   - Add `src/lib/advance-grant.js` (parser, canonical challenge, verifier, revocation check, scope matcher) and add it to `GATE_GRANT_EXCEPTION_PATHS` + `test/exception-import-closure.test.js`.
   - Wire into `bin/grant-valid.mjs`, `bin/merge-pr.mjs`, `relay/worker.js`, `relay/private-page.mjs`, and `grant-page-src/`.
   - Rebuild pinned `sdlc` container image and bump digest in both repos.
4. **Shadow/canary**: Run on one throwaway ticket with `agent.id = "canary-lead"`, `tickets = ["JAM-xxx"]`, `exp = 2h`. Verify: normal PR passes and logs audit entry; exception-set PR fails with `exception_grant_missing`; revoke blocks next PR immediately.

### Kill Switch (Two Independent Paths)
1. **Instant passkey kill switch**: James taps **Revoke All** on the grant page, posting `sdlc-grant-advance-revoke-v1` with `"nonce": "*"` to the ledger. Stops all advance-grant merges immediately without a deploy or PR.
2. **Operator/repo kill switch**: Set `enabled: false` in base-ref `rules/advance-grants.json` (or `ADVANCE_GRANTS_ENABLED=false` workflow env var). Both `grant-valid` and `bin/merge-pr.mjs` immediately return `advance_grant_disabled` and require head-bound `sdlc-grant-v2` grants.

### Rollback
Revert the single advance-grant commit/patch and roll back the Cloudflare Worker deployment via Wrangler. Existing `sdlc-grant-v2`, `sdlc-contract-grant-v1`, and `sdlc-grant-exception-v1` flows are untouched.

---

## 12. Test Plan (Failing-First per Requirement)

Each test is written before implementation and must fail on pre-change `main`.

| ID | Requirement | Failing-First Test | Proof Format |
| --- | --- | --- | --- |
| **REQ-ADV-1** | Domain separation | `sdlc-grant-advance-v1` rejected by `verifyGrant` (v2), `verifyContractGrant`, and `verifyExceptionGrant`; those three rejected by `verifyAdvanceGrant`. | `vitest run test/advance-grant.test.js` |
| **REQ-ADV-2** | Unlimited default (`maxPrs: null`) and optional cap | With `maxPrs: null`, 15+ sequential distinct PRs pass. With `maxPrs: 2`, PRs 1 and 2 pass, PR 3 fails with `advance_grant_max_prs_reached`. | `vitest run test/advance-grant.test.js` |
| **REQ-ADV-3** | Signature, timestamps, and hard 24h cap | Tampered sig, wrong `origin`/`rpId`/key, missing `UP`/`UV`, non-strict ISO, `issuedAt > now`, `now >= exp`, and `exp - issuedAt > 24h` each fail with the exact failure code. | `vitest run test/advance-grant.test.js` |
| **REQ-ADV-4** | `GATE_GRANT_EXCEPTION_PATHS` hard exclusion | Valid advance grant covering `JAM-380` + PR editing `relay/worker.js` or `.github/workflows/x.yml` (add, modify, rename, delete, mode-only) fails `grant-valid` and `bin/merge-pr.mjs` with `exception_grant_missing`. Passes only when a valid head-bound `sdlc-grant-exception-v1` is also present. | `vitest run test/advance-grant.test.js` |
| **REQ-ADV-5** | Agent & scope matching | Wrong repo, non-bot author, fork PR, non-`sdlc/` branch, mismatched `Grant-Agent` trailer, wrong ticket, missing approved contract (when `requireApprovedContract: true`), or file outside `scope.allowedFiles` each fail/skip cleanly. | `vitest run test/advance-grant.test.js` |
| **REQ-ADV-6** | Instant revocation (exact nonce & wildcard `"*"`) | Valid advance grant passes; posting valid `sdlc-grant-advance-revoke-v1` (matching `nonce` or `"*"`) flips result to `advance_grant_revoked`. Forged revoke (bad sig) is ignored. | `vitest run test/advance-grant.test.js` |
| **REQ-ADV-7** | Ledger fail-closed & pagination bound | Missing/malformed `rules/advance-grants.json`, unreachable API, or `> MAX_COMMENT_PAGES` without complete scan fails closed with `advance_grant_ledger_unavailable`. | `vitest run test/advance-grant.test.js` |
| **REQ-ADV-8** | Kill switch | `enabled: false` in `rules/advance-grants.json` or `ADVANCE_GRANTS_ENABLED=false` returns `advance_grant_disabled` even with a valid unrevoked grant. | `vitest run test/advance-grant.test.js` |
| **REQ-ADV-9** | Audit trail recorded on use | `bin/merge-pr.mjs` writes an append-only `sdlc-advance-use-v1` entry with `nonce`, `repo`, `pr`, `head`, `ticket`, `agentId`, `mergedAt`, `mergeCommit`; duplicate/missing merge fails safely without double-counting. | `vitest run test/merge-pr.test.js` |
| **REQ-ADV-10** | Grant page UX & XSS safety | Renders plain-language summary ("unlimited" vs "up to N"), scope, expiry, exclusion banner, and active-grants revoke list strictly via `textContent`; hostile `agent.id` / ticket strings cannot inject HTML. | `relay/private-page.acceptance.mjs` |
| **REQ-ADV-11** | `exception-import-closure` inclusion | `src/lib/advance-grant.js` and `rules/advance-grants.json` are inside `GATE_GRANT_EXCEPTION_PATHS`; `test/exception-import-closure.test.js` passes. | `vitest run test/exception-import-closure.test.js` |
| **REQ-ADV-12** | `grant-valid` waiting state integration | PR with no matching v2 or advance grant stays `in_progress` (`Waiting for grant`); PR matching valid advance grant becomes `completed/success`; `bin/merge-pr.mjs` re-verifies revocation & expiry before merge even when `CLEAN`. | `vitest run test/grant-waiting.test.js` |

---

## 13. Open Decisions

| # | Decision | Options | Recommendation |
| --- | --- | --- | --- |
| **1** | Dedicated ledger issue vs reusing contract ledger (issue 115) | (a) Separate `rules/advance-grants.json` + new ledger issue; (b) Share issue 115 | **(a) Separate ledger issue.** Keeps high-volume advance-use audit comments from exhausting the 20-page pagination bound of `rules/contract-grants.json`. |
| **2** | Default expiry window | (a) 8 h (24 h hard cap); (b) 24 h default | **(a) 8 h default, 24 h hard cap.** Matches a working session and limits blast radius if a grant is forgotten. |
| **3** | State shown on `sdlc / grant-valid` when an advance grant matching the PR is revoked/expired | (a) `completed/failure` (`advance_grant_revoked` / `advance_grant_expired`); (b) `in_progress` (`Waiting for grant`) | **(a) `completed/failure`.** Consistent with JAM-373 Decision 2 (expired/revoked is a real condition, not "no grant yet"), and still unblocks immediately when James posts a `sdlc-grant-v2` or new advance grant. |
| **4** | How `grant-valid.yml` notices new/revoked advance grants on the ledger | (a) `issue_comment` filter on the ledger issue number triggering sweep of open PRs; (b) Rely on existing 5-min `schedule` + `workflow_dispatch` | **(a) Trigger sweep on ledger `issue_comment` (`created`/`edited`/`deleted`)** with the existing `concurrency` slot so grants and revocations reflect within seconds; keep the 5-min `schedule` as fallback. |
| **5** | Audit entry writer for merges performed outside `bin/merge-pr.mjs` (raw `gh` / GitHub UI) | (a) `bin/merge-pr.mjs` only; (b) Also a small `pull_request: closed` workflow writing `sdlc-advance-use-v1` when `merged == true` | **(b) Both.** `bin/merge-pr.mjs` writes immediately (and checks `maxPrs`), and the workflow catches any out-of-band merge so the audit trail stays complete. |
| **6** | Per-bot cryptographic identity | (a) Shared `agent-sdlc-tools[bot]` + advisory `Grant-Agent` trailer in v1; (b) Dedicated GitHub App per lead bot | **(a) For v1.** Keeps rollout small; document clearly that scope + contract + `exceptionPaths` exclusion are the real boundary. Revisit (b) if multiple untrusted leads share one repo. |
| **7** | `requireApprovedContract` default | (a) `true` (default on; James may explicitly uncheck on grant page); (b) Always `true` (no opt-out) | **(a) Default `true`, allow explicit opt-out with a red banner.** Matches James's request for flexibility while keeping contract scope enforced by default. |
