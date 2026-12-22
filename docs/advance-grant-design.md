# Advance (Scoped) Grant Design (JAM-368)

Status: **DESIGN ONLY** (docs-only PR; no code, no locked paths, no workflow changes).
Applies to: `JamesMillerBlog/agent-tools` and `JamesMillerBlog/blog`.
Supersedes: `/tmp/advance-grant-proposal.md` (updated for James's item 115 decision, Patricia's constraints, and PR 125 security review).

## Context and Build Order

- **James decision (item 115, 2026-12-22)**: No batch cap. One passkey approval covers **any number of PRs**, whether or not they are open yet, and is flexible per requesting agent (mostly Orca bots; intended for a lead bot running many workers).
- **Patricia constraint**: Build order is **after the demo**, placed in the 9-step plan immediately after the exception-path step (step 2). It is **grant code** (inside `GATE_GRANT_EXCEPTION_PATHS`) and **must never cover exception-set files** — changes to `GATE_GRANT_EXCEPTION_PATHS` still require a head-bound `sdlc-grant-exception-v1` grant (or Patricia's admin patch).
- **Head-bound safety preserved**: Head-bound `sdlc-grant-v2` grants remain available and unchanged. An advance grant replaces only the per-head merge tap for eligible, non-exception PRs inside its signed scope; every PR **must still pass every required check and its approved JAM-374 ticket contract (`allowed-files`)**.

---

## 1. Goals and Non-Goals

### Goals
- Let James approve once with his registered WebAuthn passkey so a named lead agent (e.g., an Orca lead bot) can merge **any number of future or existing PRs** matching the signed scope until expiry or revocation.
- Remove the `MAX_ENTRIES = 10` friction without widening `sdlc-grant-v2` semantics: `sdlc-grant-v2` stays strictly head-bound (`repo#pr@sha`).
- Keep hard cryptographic enforcement: verifier reads only base-ref credentials/config and ledger comments, never trusts comment authors for grants or revocations, and fails closed on missing, ambiguous, incomplete, expired, or revoked state.
- Guarantee instant revocation on `bin/merge-pr.mjs` (and rapid asynchronous check invalidation on GitHub), a verified append-only audit trail, and strict exclusion of `GATE_GRANT_EXCEPTION_PATHS`.

### Non-Goals
- Replacing `sdlc-grant-exception-v1` or allowing advance grants to cover workflows, grant/gate code, relay, trust pins, or supply-chain manifests.
- Weakening `sdlc / gate`, `contract-gate-enrolled`, attestation, CodeRabbit thread resolution, or `allowed-files` enforcement.
- Allowing any PR without an approved `sdlc-contract-grant-v1` ticket contract to merge under an advance grant (opt-out removed — Decision 7).
- Changing the `sdlc-grant-v2` format or raising `MAX_ENTRIES` in `src/lib/grant.js`.
- Multi-key/RBAC delegation or sub-signing by bots (only James's registered passkey in `rules/grant-credential.json` can sign or revoke).
- Changing GitHub App permissions for `agent-sdlc-tools` (must stay without `workflows` and `checks:write`, per `REQ-GV-10`).

---

## 2. Threat Model

| Threat | Attack Vector | Impact | Mitigation |
| --- | --- | --- | --- |
| **Stolen or replayed grant** | Valid `sdlc-grant-advance-v1` line copied to another repo, PR, or time window | Unauthorized merge outside approved scope | Domain-separated prefix `sdlc-grant-advance-v1`; signed payload binds `repos`, `agent`, `scope`, `issuedAt`, `exp`, and random `nonce`; verifier rejects replay across repos, after `exp`, or after revocation covering that `nonce` (or `issuedAt <= cutoff` for wildcard `"*"`). |
| **Agent impersonation** | Unrelated bot or human opens a PR claiming the granted `agent.id` | Wrong agent merges under lead's grant | `agent-sdlc-tools[bot]` is shared by all workers (Section 4), so GitHub App login alone cannot distinguish bots. Hard boundary is scope (explicit `tickets`/`ticketPrefix`, `branchPrefix`, optional `allowedFiles`) + **mandatory** approved `sdlc-contract-grant-v1` + `GATE_GRANT_EXCEPTION_PATHS` exclusion. `Grant-Agent` is advisory metadata, never sole gate. |
| **Scope creep** | Lead or worker widens scope via PR text, Linear edits, prefix collisions, or `.sdlc/protected-paths` | Code merged outside James's intent | `allowed-files` is pinned by the passkey-approved `sdlc-contract-grant-v1` hash and **enforced inside required `sdlc / grant-valid` and `bin/merge-pr.mjs`** (not only non-required `contract-gate-enrolled`). `ticketPrefix` must end with `-`; `branchPrefix` must start with `sdlc/` and end with `/`. `GATE_GRANT_EXCEPTION_PATHS` is pinned in base-ref code (`src/lib/exception-paths.js`) and unconditionally excluded. |
| **Worker-forged PRs** | Compromised worker pushes malicious code on an enrolled branch matching the grant's ticket/scope | Bad code lands without James reading the head SHA | Explicit accepted trade-off of advance grants, bounded by: (a) required CI (`test`, `sdlc / gate`, GitGuardian), (b) mandatory approved contract `allowed-files` + proofs enforced by required checks, (c) attestation, (d) CodeRabbit threads resolved, (e) zero `GATE_GRANT_EXCEPTION_PATHS` edits, (f) 8 h default expiry and instant revocation. |
| **Grant outliving intent** | Lead finishes the batch; grant stays live and later PRs merge unexpectedly | Unintended merges after task completion | Default expiry 8 h, hard cap 24 h (`MAX_ADVANCE_LIFETIME_MS`); optional `maxPrs` cap; explicit passkey revocation (`sdlc-grant-advance-revoke-v1`) read at every `grant-valid` and `bin/merge-pr.mjs` check. |
| **Revocation bypass / flood** | Attacker floods ledger with junk `sdlc-grant-advance-v1` or junk `sdlc-grant-advance-revoke-v1` comments, or author posts >10 revokes | Valid revocation silently skipped (fail-open) | **Revocation scan is strictly separated from grant scan.** Never apply `MAX_PER_AUTHOR_ATTEMPTS` to skip `sdlc-grant-advance-revoke-v1` lines while returning valid for a grant. If any revocation verification limit or `MAX_COMMENT_PAGES` is reached before exhausting all revoke candidates, **fail closed** (`advance_grant_ledger_unavailable`). |
| **Ledger exhaustion / audit spoofing** | High merge volume or attacker comments push >2,000 comments onto the grant ledger, or fake unsigned `sdlc-advance-use-v1` comments exhaust `maxPrs` | DoS of grants/revocations or spoofed `maxPrs` exhaustion | **Separate audit issue** (`auditIssue` in `rules/advance-grants.json`) keeps high-volume merge records out of the grant/revocation scan. Only **trusted-writer** audit entries (verified GitHub App / workflow writer, or cross-checked against actual merged PR state) count toward `maxPrs` (Section 8). |
| **Exception-set bypass** | PR mixes a normal change with an exception-set file via add, modify, rename, copy, deletion, mode-only change, symlink (`120000`), submodule (`160000`), or >3,000-file API truncation | Gate/grant/workflow code merges on advance grant | Reuses PR 123's exact changed-file computation (`pages(..., 30)` + `live.changed_files` cross-check, named-ref `git diff --raw` rejecting `120000`/`160000`, `previous_filename` required for `renamed` and `copied`, mode-only tracking, NFC/bidi/ASCII case-folded check). Any overlap fails closed with `exception_grant_missing` unless a head-bound `sdlc-grant-exception-v1` is also present. |
| **Cross-kind grant confusion** | `sdlc-grant-advance-v1` passed to v2/contract/exception verifier (or vice versa) | Wrong grant satisfies wrong gate | Strict prefix + `kind` + challenge domain separation and exact key-set validation (unknown/duplicate keys rejected). Cross-kind lines always fail. |

---

## 3. Grant Format (`sdlc-grant-advance-v1`)

Domain-separated prefix: **`sdlc-grant-advance-v1`** (matches repository convention: `sdlc-grant-v2`, `sdlc-contract-grant-v1`, `sdlc-grant-exception-v1`). Never accepted by `verifyGrant()` (`sdlc-grant-v2`), `verifyContractGrant()` (`sdlc-contract-grant-v1`), or `verifyExceptionGrant()` (`sdlc-grant-exception-v1`).

### Wire Format
Single base64url-encoded UTF-8 JSON line (max 8 KiB serialized, duplicate JSON keys rejected via `contractJSON`, **exact key set enforced** — any unknown or extra key fails closed):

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
    "allowedFiles": null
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

### Field Rules (Exact Validation & Canonicalization)
- **Exact key sets**: Top-level object must contain **only** the 13 keys shown above; `agent` only `{id, kind, appLogin}`; `scope` only `{tickets, ticketPrefix, branchPrefix, allowedFiles}`. Duplicate or unknown keys are rejected (matching `src/lib/contract-format.js` / `src/lib/contract-grant.js`).
- **NFC / bidi rejection**: Every string field (`agent.id`, `agent.appLogin`, `scope.tickets[*]`, `scope.ticketPrefix`, `scope.branchPrefix`, `scope.allowedFiles[*]`) rejects control chars (`\x00-\x1f`, `\x7f-\x9f`), bidi/zero-width Unicode (`\u200b-\u200f`, `\u202a-\u202e`, `\u2060-\u206f`, `\ufeff`), and non-NFC Unicode (raw must equal `.normalize('NFC')`).
- **`v`**: literal `1`. **`kind`**: literal `"advance"`.
- **`repos`**: non-empty, deduplicated, **UTF-16 code-unit sorted** (`a < b ? -1 : a > b ? 1 : 0`, never `localeCompare`) subset of `ALLOWED_REPOS` (`JamesMillerBlog/agent-tools`, `JamesMillerBlog/blog`).
- **`agent`**:
  - `id`: `^[a-z0-9][a-z0-9._-]{0,63}$` (human-readable label for the requesting lead/bot).
  - `kind`: `"orca-lead" | "orca-worker" | "named-bot"`.
  - `appLogin`: expected GitHub PR author login, default `"agent-sdlc-tools[bot]"` (verifier also requires `pr.user.type === 'Bot'`).
- **`scope`** (**ticket selector is mandatory** — `branchPrefix: "sdlc/"` alone is **rejected** at both UI creation and verification):
  - At least one of `tickets` (non-empty array) **or** `ticketPrefix` (non-null string) MUST be set. If both are null/empty, fail closed (`advance_grant_malformed`).
  - `tickets`: `null` or non-empty, deduplicated, UTF-16 code-unit sorted array of exact Linear ticket IDs (`^[A-Z][A-Z0-9]*-\d+$`).
  - `ticketPrefix`: `null` or prefix matching `^[A-Z][A-Z0-9]*-$` (MUST end with `-`, so `"JAM-"` matches `"JAM-123"` but `"JAM-1"` is rejected and cannot accidentally match `"JAM-10"` or `"JAM-100"`).
  - `branchPrefix`: non-empty string that MUST start with `"sdlc/"` **and** end with `"/"` (e.g., `"sdlc/"` or `"sdlc/lead/"`), preventing `"sdlc/lead"` from matching `"sdlc/lead-evil/"`. Allowed chars `[A-Za-z0-9_.-/]`, no `..`, no empty segments, passes `clean()`.
  - `allowedFiles`: `null` or array validated by `validateContractGlob` (JAM-374: no root wildcards, no mid-path `**`, NFC/bidi rejected, and **ASCII case-folded overlap check** rejecting entries like `Relay/**` or `SRC/lib/grant.js` that collide with `GATE_GRANT_EXCEPTION_PATHS`). When non-null, a PR's changed files must satisfy **both** its approved ticket contract's `allowed-files` **and** this cap.
  - **Approved contract is always required (Decision 7)**: There is **no** `requireApprovedContract` field or opt-out in v1. Every PR merged under an advance grant MUST pass its approved `sdlc-contract-grant-v1` ticket contract.
- **`maxPrs`**: `null` (unlimited — **default**, per James's item 115 decision) or positive safe integer `>= 1`.
- **`issuedAt` / `exp`**: strict canonical ISO-8601 UTC millisecond strings (`STRICT_ISO`).
  - Requires `issuedAt <= now < exp` and `exp > issuedAt`.
  - **Default expiry**: **8 hours** from `issuedAt`.
  - **Hard cap**: **24 hours** (`MAX_ADVANCE_LIFETIME_MS = 24 * 60 * 60 * 1000`).
- **`nonce`**: 32 cryptographically random bytes, base64url-encoded (43 chars).
- **WebAuthn fields**: `credId`, `authenticatorData`, `clientDataJSON`, `signature` — verified identically to `src/lib/grant.js` and `src/lib/contract-grant.js` (ES256 P-256 against base-ref `rules/grant-credential.json`, `type === "webauthn.get"`, `crossOrigin !== true`, exact `origin`, `rpIdHash`, `UP=1`, `UV=1`).

### Canonical Challenge
```text
base64url(SHA-256(UTF-8 "sdlc-grant-advance-v1\n" + canonicalJSON({
  v, kind, repos, agent, scope, maxPrs, issuedAt, exp, nonce
})))
```

### Storage and Reading: Dedicated Grant Ledger + Separate Audit Issue
**Recommendation: GitHub ledger issues configured in base-ref `rules/advance-grants.json` (same transport as `relay/contract-store.js`), with grants/revocations and high-volume audit records separated into two issues.**

```json
{
  "v": 1,
  "enabled": true,
  "ledgerIssue": 130,
  "auditIssue": 131
}
```

- `rules/advance-grants.json` is inside `GATE_GRANT_EXCEPTION_PATHS` and read strictly from the default branch commit SHA (never from PR head or URL parameters).
- **`ledgerIssue`**: stores **only** low-volume signed `sdlc-grant-advance-v1` and `sdlc-grant-advance-revoke-v1` lines. Normal merge activity never consumes its `MAX_COMMENT_PAGES = 20` budget or evicts a revocation.
- **`auditIssue`**: stores high-volume `sdlc-advance-use-v1` and reservation records (Section 8). Rollover procedure: when either issue approaches 1,500 comments (75% of `MAX_COMMENT_PAGES`), Patricia opens a fresh issue and updates `ledgerIssue` / `auditIssue` in `rules/advance-grants.json` (carrying over any still-unexpired grants and active wildcard revocations before retiring the old issue).
- Cloudflare Worker KV / D1 is **rejected** as authoritative storage because it would make the relay a trusted availability dependency and split state from `bin/merge-pr.mjs` and Actions. PR comments are **rejected** for grants because they cannot cover PRs not yet opened.

---

## 4. Agent Identity Binding and Verification

**Honest constraint**: Today, all worker PRs are authored by the **shared** GitHub App `agent-sdlc-tools[bot]`. GitHub's PR API (`pr.user.login`) cannot cryptographically distinguish "Keith's lead session" from "worker #7" or from another Orca bot using the same installation token.

Identity verification uses **two layers**:
1. **Hard (unforgeable by PR author without breaking scope/gate)**:
   - `pr.user.login === agent.appLogin` (`agent-sdlc-tools[bot]`) **AND** `pr.user.type === 'Bot'` (matching `isAppAuthor`).
   - `pr.head.ref` starts with `scope.branchPrefix` (starts with `sdlc/`, ends with `/`), keeping the PR enrolled (`classifyEnrollment`).
   - Same-repo check (`!isFork` from `classifyEnrollment`).
   - `resolveTrustedTicket()` (`Ticket: JAM-n` commit trailer + branch + PR body all agreeing) matches `scope.tickets` or `scope.ticketPrefix`.
   - Valid, unexpired `sdlc-contract-grant-v1` contract approval matching the ticket and hash (Section 5).
2. **Advisory / Audit (non-cryptographic until per-bot keys or apps exist)**:
   - Optional PR commit trailer / body field `Grant-Agent: <agent.id>` (and optional `Grant-Worker: <worker-id>`). If present and different from `agent.id`, skip with `advance_grant_agent_mismatch`.
   - Because `Grant-Agent` is optional and spoofable by any worker sharing `agent-sdlc-tools[bot]`, the audit entry (Section 8) explicitly records `grantAgentTrailer: "present-match" | "absent"` and `grantWorker` (if set), so auditors never mistake `agentId` (the grant's label) for a cryptographically verified bot identity.
   - **Follow-up path (not in v1)**: Dedicated GitHub App per lead bot (distinct `app.id` / `pr.user.login`) or ephemeral per-session signing keys.

---

## 5. Interaction with Existing Components and Precedence

### Mandatory Contract Enforcement (Because `contract-gate-enrolled` Is Non-Required)
Per PR 123's verified baseline, `contract-gate-enrolled` is **not** a ruleset-required check in `agent-tools` (`30002657`) or `blog` (`29987160`). Therefore, to satisfy Patricia's constraint (*every PR still passes its ticket contract*), **`bin/grant-valid.mjs` (`sdlc / grant-valid`) and `bin/merge-pr.mjs` (`doMerge()`) MUST directly enforce contract validity for advance-granted PRs**:
- Either **(a) directly re-verify** `resolveTrustedTicket()` + `sdlc-contract-grant-v1` + `allowed-files` (reusing PR 123's shared scope/hash/raw-mode modules), **or (b) fail closed** unless a `contract-gate-enrolled` check run from trusted Actions app `15368` concluded `success` on the exact `headRefOid` (with no competing same-name check run).
- If the contract is missing, stale, tampered in Linear, or failing on `headRefOid`, both return `advance_grant_contract_missing` (`completed/failure`), never `success`.

### Deterministic Grant Selection & Precedence
1. **Valid head-bound `sdlc-grant-v2` wins first**: if a valid unexpired current-head `sdlc-grant-v2` exists for `(repo, pr, head)`, return `valid` immediately (no advance-grant audit entry).
2. **Invalid `sdlc-grant-v2` must NOT DoS an advance grant**: if a `sdlc-grant-v2` comment is malformed, expired, or has a bad signature, **continue** evaluating advance grants (otherwise any commenter could block an advance-granted PR with one junk `sdlc-grant-v2` line).
3. **Select newest valid matching advance grant**: scan `ledgerIssue` revocations first (Section 7). Among all cryptographically valid, unexpired, **unrevoked** advance grants matching `(repo, pr, ticket, branch, allowedFiles, agent)` and under `maxPrs`, choose the newest by `issuedAt` (tie-break by highest ledger comment `id`).
4. **Revoked/expired reporting**: return `advance_grant_revoked` or `advance_grant_expired` **only** when **no** valid unrevoked grant matches **and** at least one otherwise-matching grant is revoked or expired. (If a revoked `G1` and a newer valid `G2` both match, **`G2` wins**.)
5. **No matching grant at all**: return `state: 'pending'` (`in_progress`, `Waiting for grant`), matching JAM-373.

### Component Matrix

| Component | Interaction |
| --- | --- |
| **`sdlc-grant-exception-v1` (JAM-374)** | **Strictly independent.** Uses PR 123's single changed-file computation (`pages(..., 30)` + `live.changed_files` cross-check, named-ref `git diff --raw` rejecting `120000` symlink / `160000` submodule, `previous_filename` required for both `renamed` and `copied`, mode-only `100644` ↔ `100755`, NFC/bidi/ASCII case-folded check). Any overlap with `GATE_GRANT_EXCEPTION_PATHS` fails closed with `exception_grant_missing` unless a head-bound `sdlc-grant-exception-v1` is also present. |
| **`sdlc / grant-valid` waiting state & concurrency (JAM-373)** | Keeps check name `sdlc / grant-valid` (`integration_id: 15368`) and Option A state machine. **Explicitly adopts all JAM-373 concurrency & TOCTOU safeguards**: pre-write `newestRun()` re-read, monotonic `eval_id=<run_id>:<eval_started_iso>`, refuse to post `success` after a newer `failure`/`revoked`/`expired` run, read-after-write verification, unconditional post-fetch `GET /pulls/{n}` TOCTOU re-read (`head.sha`, `state === 'open'`, `base.ref === defaultBranch`), and `open.filter(p => p.head?.sha === head).length === 1` (ambiguous shared-head check). |
| **`grant-valid.yml` trigger & sweep update** | Listens on `issue_comment` (`created`/`edited`/`deleted`) filtered on `github.event.issue.number == <ledgerIssue>` matching **both** `comment.body` and `changes.body.from` for both `sdlc-grant-advance-v1 ` and `sdlc-grant-advance-revoke-v1 ` (plus 5-min `schedule` fallback). **Important**: unlike the old job-rerun filter that skipped `completed/success` runs, `grant-valid.yml` MUST **re-evaluate and overwrite** an existing `completed/success` advance-grant check run (posting a new `completed/failure`) whenever a grant is revoked or expires. |
| **`bin/merge-pr.mjs`** | Updates **both** `doMerge()` **and** Step 3 (`verifiedGrantExists()`, which currently checks `sdlc-grant-v2` only before dispatching `grant-valid.yml` on a `BLOCKED` PR). Preserves `REQ-GV-8`'s competing `app.id === 15368` check-run refusal. Re-verifies `rules/advance-grants.json` `enabled`, ledger revocation, expiry, contract validity, `maxPrs`, and `sdlc-grant-exception-v1` (if applicable) immediately before `gh pr merge`. |

---

## 6. What Every Merged PR Must Still Pass

An advance grant **never** bypasses any of the following on the exact merge head SHA:
1. All ruleset required checks green (`sdlc / gate`, `test` / `Dependency Audit` / `Secret Scan`, `GitGuardian Security Checks`, `sdlc / grant-valid`).
2. Approved `sdlc-contract-grant-v1` ticket contract (`allowed-files` + `resolveTrustedTicket()` + optional `scope.allowedFiles` cap), enforced inside `sdlc / grant-valid` and `bin/merge-pr.mjs` (not only non-required `contract-gate-enrolled`).
3. PR 123 changed-file rules: 30-page / 3,000-file cap + `live.changed_files` cross-check; `previous_filename` required for `renamed` and `copied`; mode-only `100644` ↔ `100755` tracked; `120000` symlinks and `160000` submodules rejected via named-ref `git diff --raw`.
4. Zero changes to `GATE_GRANT_EXCEPTION_PATHS` unless covered by a valid head-bound `sdlc-grant-exception-v1` (or Patricia's admin patch).
5. Container attestation verified (`src/lib/attest.js`) where required by `sdlc / gate`.
6. All CodeRabbit / review threads replied to and resolved, no merge conflicts, PR open and non-draft targeting the default branch.
7. Non-empty `Summary`, `Verification`, and `Risks` in PR body (`sdlc / gate`).
8. Exact `headRefOid` match at merge time (`--match-head-commit`).

---

## 7. Revocation and Expiry Behaviour

### Instant Revocation (`sdlc-grant-advance-revoke-v1`)
- **Format**: separate domain-separated signed line posted to `ledgerIssue` (max 8 KiB, exact key set, duplicate keys rejected):
  ```text
  sdlc-grant-advance-revoke-v1 <base64url-json>
  ```
  Payload: `{ "v": 1, "kind": "advance-revoke", "repo": "<repo>", "nonce": "<grant-nonce-or-*>", "revokedAt": "<STRICT_ISO>", "reason": "<short-text>", "credId", "authenticatorData", "clientDataJSON", "signature" }`.
- **Wildcard (`nonce: "*"`) semantics — does NOT permanently brick future grants**:
  - A valid wildcard revocation revokes every grant whose `issuedAt <= max(revokedAt, comment.created_at)` (using the GitHub comment's `created_at` as a floor so slight client clock skew cannot let a just-issued compromised grant slip past).
  - Grants issued **strictly after** `max(revokedAt, comment.created_at)` remain valid, so James can immediately restore service by signing a new advance grant after hitting **Revoke All**.
  - Minor forward clock skew on `revokedAt` (up to e.g. `+60 s`) is **tolerated** — a valid passkey-signed revocation is never ignored due to slight forward clock skew (fail toward *revoked*, not *valid*).
- **Separate fail-closed revocation scan**:
  - Verifier scans **all** `sdlc-grant-advance-revoke-v1` lines on `ledgerIssue` **before** accepting any advance grant.
  - **Never** apply `MAX_PER_AUTHOR_ATTEMPTS` to skip revocations while returning `valid` for a grant. If any revocation verification limit or `MAX_COMMENT_PAGES = 20` is reached before exhausting all revoke candidates, **fail closed** (`advance_grant_ledger_unavailable`).
- **Scope of the immediate-revocation guarantee (honest boundary)**:
  - **Enforced immediately on `bin/merge-pr.mjs`**: reads the live `ledgerIssue` right before `gh pr merge` and refuses immediately on revoke or expiry.
  - **Raw `gh pr merge` / GitHub UI caveat**: GitHub itself does not execute our ledger verifier at merge button click. On those out-of-band paths, revocation relies on the asynchronous `grant-valid.yml` `issue_comment` sweep re-evaluating and overwriting previously `completed/success` advance-grant checks with `completed/failure (advance_grant_revoked)`. There is a short residual window (seconds) until that workflow run finishes; for zero-window guarantees, merge via `bin/merge-pr.mjs` (or disable raw UI merges for advance-granted PRs).
- **Offline / relay-outage fallback**: if Cloudflare Workers (`relay/`) is down, James can sign a `sdlc-grant-advance-revoke-v1` line locally and post it directly to `ledgerIssue`, or Patricia can flip `enabled: false` in `rules/advance-grants.json` on `main` via admin push.

### Expiry Behaviour
- `exp` is checked at `grant-valid` time **and** re-checked inside `bin/merge-pr.mjs` `doMerge()`.
- If `now >= exp`, the grant is rejected with `advance_grant_expired`.
- `grant-valid.yml` re-evaluates previously `completed/success` advance-grant checks on its 5-minute `schedule` sweep and **POSTs** a new `completed/failure (advance_grant_expired)` check run (matching JAM-373 Decision 2).

---

## 8. Audit Trail and `maxPrs` Accounting

Audit and reservation entries live on the **separate `auditIssue`** (configured in `rules/advance-grants.json`), keeping high-volume merge history out of the `ledgerIssue` revocation scan.

```text
<!-- sdlc-advance-use-v1 {"nonce":"...","repo":"JamesMillerBlog/agent-tools","pr":142,"head":"<sha40>","ticket":"JAM-380","agentId":"keith-lead","grantAgentTrailer":"present-match","grantWorker":"w-07","contractHash":"<sha256>","changedFilesCount":3,"exceptionGrantUsed":false,"mergedBy":"JamesMillerBlog","mergedAt":"2026-12-22T15:12:04.123Z","mergeCommit":"<sha40>"} -->
Used advance grant `<nonce8>` (agent `keith-lead`, trailer `present-match`): merged `JamesMillerBlog/agent-tools#142` (`JAM-380`) at `<head7>` -> `<merge7>`.
```

- **Trusted-writer rule (prevents `maxPrs` spoofing)**: Only `sdlc-advance-use-v1` entries posted by a **trusted writer** (the repo's GitHub Actions app `15368` or verified `merge-pr` actor **and** matching an actual merged PR via the GitHub API when disputed) count toward `maxPrs`. Unsigned comments from arbitrary accounts are ignored for `maxPrs` counting. `auditIssue` should additionally be locked or limited to collaborators/bots if needed.
- **Count distinct `(repo, pr)` pairs (never `pr` alone)**: A grant covering both `agent-tools` and `blog` counts `agent-tools#42` and `blog#42` as **two** PRs across all configured ledgers.
- **Crash-after-merge & missing audit entry**: Before `gh pr merge`, `bin/merge-pr.mjs` posts an `sdlc-advance-reserve-v1` comment naming `{nonce, repo, pr, head}`. A reservation whose PR is now `state === 'MERGED'` counts toward `maxPrs` even if `bin/merge-pr.mjs` crashed before writing `sdlc-advance-use-v1`. The `pull_request: closed` workflow (`merged == true`) reconciles any merged PR (in-band or out-of-band) that lacks a `sdlc-advance-use-v1` entry, deduplicated on `repo#pr@head`.
- **Determining which authorization merged an out-of-band PR**: the `pull_request: closed` workflow checks (1) was a valid `sdlc-grant-v2` present at `headRefOid`? (2) else was an active unrevoked `sdlc-grant-advance-v1` present (matching the check run's `nonce`)? (3) else record `admin-bypass` / `unknown` without consuming any advance grant's `maxPrs`.
- **Concurrency caveat on `maxPrs`**: GitHub issue comments have no atomic compare-and-swap. Two simultaneous `bin/merge-pr.mjs` invocations when `used === maxPrs - 1` can both observe `used < maxPrs` and both merge. `maxPrs` is therefore **best-effort** unless merges are serialized through a single lock or single-concurrency workflow.

---

## 9. Grant Page UX

Separate tab/view on the private grant page (`relay/private-page.mjs` + `grant-page-src/`). All dynamic text rendered strictly via `textContent` (never `innerHTML`).

What James sees **before** tapping his passkey:
1. **Plain-language summary banner** (amber/red warning):
   - *"Advance grant: approving **UNLIMITED** future and open PRs (no batch cap) matching the scope below, without reviewing individual commits. Expires **2026-12-22 22:00 UTC (8 h)**."*
   - High-contrast badge when `maxPrs` is blank (**UNLIMITED PRs** vs **Up to N PRs**).
2. **Scope card**:
   - **Repositories**: defaults to **single repository**; selecting a second repo requires an explicit second checkbox + cross-repo warning.
   - **Agent**: `<agent.id>` (`<agent.kind>`, `agent-sdlc-tools[bot]`). Notes: *"Shared GitHub App identity — scope and contract checks are the hard boundary."*
   - **Tickets (REQUIRED)**: at least one exact ticket (`JAM-380`) or prefix ending in `-` (`JAM-`). UI disables signing if both are empty.
   - **Branch prefix**: starts with `sdlc/`, ends with `/`.
   - **Allowed-files cap**: optional glob intersection cap; otherwise *"Each PR's approved ticket contract `allowed-files`."*
   - **Approved contract**: fixed badge **"ALWAYS REQUIRED (no opt-out)"**.
3. **Breadth warning & live open-PR preview**:
   - When `tickets` is null (using `ticketPrefix`) or `allowedFiles` is null, shows a prominent warning: *"Broad scope: matches ALL enrolled `<branchPrefix>` PRs with any approved `<ticketPrefix>` ticket."*
   - Fetches and lists **currently open PRs that would immediately match** this grant before signing (fails closed if the preview fetch fails).
4. **Sensitive vs Exception Path Clarity**:
   - **Red notice**: *"NEVER covers gate, grant, relay, workflow, rule, or supply-chain files (`GATE_GRANT_EXCEPTION_PATHS`). Those still require `sdlc-grant-exception-v1`."*
   - **Amber caveat**: *"DOES cover sensitive `.sdlc/protected-paths` files IF they are listed in an approved ticket contract (not in `GATE_GRANT_EXCEPTION_PATHS`)."*
5. **Active Grants & Revoke panel**:
   - Lists unexpired, unrevoked grants (`nonce8`, `agent.id`, scope summary, time remaining, `(repo, pr)` count used with links) and a one-tap **Revoke** button (`sdlc-grant-advance-revoke-v1`).
   - **Revoke All** emergency button (`nonce: "*"`), explicitly labeled: *"Revokes all grants issued at or before now; new grants issued afterward still work."*

---

## 10. Failure Codes

Returned deterministically by `src/lib/advance-grant.js` and surfaced in `sdlc / grant-valid` and `bin/merge-pr.mjs`:

| Code | Meaning | Fail-Closed Action |
| --- | --- | --- |
| `advance_grant_disabled` | `enabled: false` or missing `rules/advance-grants.json` on default branch (shared kill switch) | Reject advance grant; fall back to `sdlc-grant-v2` |
| `advance_grant_malformed` | Bad base64url/JSON, duplicate or unknown keys, invalid prefix/boundary, missing ticket selector, non-NFC/bidi, unsorted arrays, cross-kind prefix | Reject line |
| `advance_grant_ledger_unavailable` | Cannot read `rules/advance-grants.json`, `ledgerIssue`, or `auditIssue`, or `MAX_COMMENT_PAGES` / revocation verification limit reached without exhausting revoke candidates | Fail closed (`failure`) |
| `advance_grant_revoked` | Valid `sdlc-grant-advance-revoke-v1` matches `nonce` (or `"*"` with `issuedAt <= max(revokedAt, comment.created_at)`) and no other valid unrevoked grant matches | Fail closed (`failure`) |
| `advance_grant_expired` | `now >= exp` or `issuedAt > now` and no other valid unrevoked grant matches | Fail closed (`failure`) |
| `advance_grant_exp_too_far` | `exp - issuedAt > 24 h` | Reject grant |
| `advance_grant_bad_signature` | ES256 signature, `credId`, `origin`, `rpIdHash`, `challenge`, `UP`, or `UV` invalid | Reject grant |
| `advance_grant_repo_mismatch` | PR repo not in `grant.repos` | Skip grant |
| `advance_grant_agent_mismatch` | PR author != `agent.appLogin`, `pr.user.type !== 'Bot'`, or `Grant-Agent` trailer present and != `agent.id` | Skip grant |
| `advance_grant_scope_mismatch` | Branch prefix, ticket, or `allowedFiles` cap does not match PR | Skip grant |
| `advance_grant_contract_missing` | PR lacks valid `sdlc-contract-grant-v1` approval or failing/missing/stale `contract-gate-enrolled` on `headRefOid` | Fail closed (`failure`) |
| `advance_grant_max_prs_reached` | Trusted distinct `(repo, pr)` count (merged uses + merged reservations) >= `grant.maxPrs` | Reject grant |
| `exception_grant_missing` | PR touches `GATE_GRANT_EXCEPTION_PATHS` without a valid `sdlc-grant-exception-v1` (reused from JAM-373/374) | Fail closed (`failure`) |

---

## 11. Migration, Rollout, and Kill Switch

### Build Order (per Patricia)
1. **Demo first** (no advance-grant code ships before the demo).
2. **Step 2 in 9-step plan** — JAM-374 exception-path enforcement (`GATE_GRANT_EXCEPTION_PATHS` + `sdlc-grant-exception-v1`) lands and is deployed.
3. **Immediately after Step 2** — Advance grant step (admin patch or `sdlc-grant-exception-v1`, since all files are grant code inside `GATE_GRANT_EXCEPTION_PATHS`):
   - Create `ledgerIssue` and `auditIssue` and commit `rules/advance-grants.json` (`{ "v": 1, "enabled": true, "ledgerIssue": ..., "auditIssue": ... }`).
   - Add `src/lib/advance-grant.js` and include both it and `rules/advance-grants.json` in `GATE_GRANT_EXCEPTION_PATHS` + `test/exception-import-closure.test.js`.
   - Wire into `bin/grant-valid.mjs`, `bin/merge-pr.mjs` (both `doMerge()` and Step 3), `.github/workflows/grant-valid.yml`, `relay/worker.js`, `relay/private-page.mjs`, and `grant-page-src/`.
   - Rebuild pinned `sdlc` container image and bump digest in both repos.
4. **`blog` parity check before enabling on `blog`**: verify `blog`'s workflow/config/rule paths are all covered by the pinned `GATE_GRANT_EXCEPTION_PATHS` inside the image digest before adding `rules/advance-grants.json` on `blog`.
5. **Canary**: test on one throwaway ticket (`tickets: ["JAM-xxx"]`, `exp: 2h`). Confirm: normal PR merges with audit entry; exception-set PR fails with `exception_grant_missing`; revoke blocks next merge immediately; new grant issued after wildcard revoke works.

### Shared Kill Switch (Applies to Both `grant-valid` and `bin/merge-pr.mjs`)
1. **Instant passkey kill switch**: **Revoke All** (`nonce: "*"`) on `ledgerIssue` stops all grants issued at or before revocation immediately, with no deploy or PR.
2. **Shared config kill switch**: set `"enabled": false` in base-ref `rules/advance-grants.json`. **Do not** rely on a workflow environment variable — a workflow env var does not reach locally invoked `bin/merge-pr.mjs`. Both `grant-valid` and `bin/merge-pr.mjs` read base-ref `rules/advance-grants.json` and return `advance_grant_disabled` immediately.

### Rollback
Revert the advance-grant commit/patch and roll back the Cloudflare Worker deployment via Wrangler. Existing `sdlc-grant-v2`, `sdlc-contract-grant-v1`, and `sdlc-grant-exception-v1` flows are untouched.

---

## 12. Test Plan (Failing-First per Requirement)

Each test is written before implementation and must fail on pre-change `main`.

| ID | Requirement | Failing-First Test | Proof Format |
| --- | --- | --- | --- |
| **REQ-ADV-1** | Domain separation & exact schema | Cross-kind rejection across v2, contract, exception, and advance verifiers; rejects unknown keys, duplicate JSON keys, and missing ticket selector (`tickets` and `ticketPrefix` both null/empty even with `branchPrefix: "sdlc/"`). | `vitest run test/advance-grant.test.js` |
| **REQ-ADV-2** | Unlimited default, `(repo, pr)` counting, race & crash accounting | `maxPrs: null` allows 15+ distinct PRs; `maxPrs: 2` counts `agent-tools#42` and `blog#42` as 2 distinct PRs (3rd fails); reservation whose PR is `MERGED` counts even without `sdlc-advance-use-v1`; documents concurrent `maxPrs` race test behavior. | `vitest run test/advance-grant.test.js` |
| **REQ-ADV-3** | Signature, timestamps, and hard 24h cap | Tampered sig, wrong `origin`/`rpId`/key, missing `UP`/`UV`, non-strict ISO, `issuedAt > now`, `now >= exp`, and `exp - issuedAt > 24h` each fail with exact failure code. | `vitest run test/advance-grant.test.js` |
| **REQ-ADV-4** | `GATE_GRANT_EXCEPTION_PATHS` hard exclusion (PR 123 parity) | Valid advance grant + PR touching exception path via add, modify, `renamed`, `copied`, missing `previous_filename`, delete, mode-only (`100644`↔`100755`), symlink (`120000`), submodule (`160000`), or >3,000-file truncation fails with `exception_grant_missing`; case-folded `scope.allowedFiles` (`Relay/**`) rejected. Passes only with valid head-bound `sdlc-grant-exception-v1`. | `vitest run test/advance-grant.test.js` |
| **REQ-ADV-5** | Agent, boundary, Unicode & shared-head matching | Rejects wrong repo, `pr.user.type !== 'Bot'`, fork PR, `ticketPrefix: "JAM-1"` vs `"JAM-10"`, `branchPrefix: "sdlc/lead"` vs `"sdlc/lead2"`, non-NFC/bidi `agent.id` or `branchPrefix`, unsorted `repos`/`tickets`, mismatched `Grant-Agent` trailer, and ambiguous shared `headSha` (`open.filter(...).length > 1`); records `Grant-Agent` as `present-match` vs `absent`. | `vitest run test/advance-grant.test.js` |
| **REQ-ADV-6** | Revocation, wildcard cutoff, clock skew & fail-closed flood | Exact `nonce` revokes grant; wildcard `"*"` revokes grants with `issuedAt <= max(revokedAt, comment.created_at)` while a newer grant issued strictly after passes; valid revoke with `+30 s` forward `revokedAt` skew still revokes; >10 valid revokes by same author are NOT silently skipped; junk `sdlc-grant-advance-revoke-v1` flood or incomplete pagination fails closed (`advance_grant_ledger_unavailable`); forged revoke sig is ignored. | `vitest run test/advance-grant.test.js` |
| **REQ-ADV-7** | Separate ledger/audit, spoofed audit & TOCTOU re-read | Missing/malformed `rules/advance-grants.json` or `> MAX_COMMENT_PAGES` fails closed; spoofed unsigned `sdlc-advance-use-v1` comments do NOT exhaust `maxPrs`; unconditional post-fetch `GET /pulls/{n}` detects force-push TOCTOU and fails closed. | `vitest run test/advance-grant.test.js` |
| **REQ-ADV-8** | Shared kill switch | `enabled: false` in base-ref `rules/advance-grants.json` returns `advance_grant_disabled` in **both** `bin/grant-valid.mjs` and `bin/merge-pr.mjs`. | `vitest run test/advance-grant.test.js` |
| **REQ-ADV-9** | Audit trail, forensic fields & out-of-band reconciliation | `sdlc-advance-use-v1` includes `contractHash`, `changedFilesCount`, `mergedBy`, `grantAgentTrailer`, `grantWorker`, `exceptionGrantUsed`; `pull_request: closed` workflow reconciles merged PRs lacking audit entries and deduplicates on `repo#pr@head` without counting admin bypasses. | `vitest run test/merge-pr.test.js` |
| **REQ-ADV-10** | Grant page UX, caveats & XSS safety | Renders "UNLIMITED" vs "up to N", mandatory ticket selector (blocks sign if empty), single-repo default, `.sdlc/protected-paths` amber caveat, broad-scope warning when `tickets`/`allowedFiles` is null, live preview of matching open PRs, and active-grants revoke list strictly via `textContent`. | `relay/private-page.acceptance.mjs` |
| **REQ-ADV-11** | `exception-import-closure` inclusion | `src/lib/advance-grant.js` and `rules/advance-grants.json` are inside `GATE_GRANT_EXCEPTION_PATHS`; `test/exception-import-closure.test.js` passes. | `vitest run test/exception-import-closure.test.js` |
| **REQ-ADV-12** | `grant-valid` integration, precedence & concurrency | (a) PR with no matching grant stays `in_progress`; (b) revoked `G1` + newer valid `G2` selects `G2`; (c) junk `sdlc-grant-v2` does not DoS valid advance grant; (d) reverse race (`pr-<n>` vs `sweep` on revoke/expiry) refuses stale `completed/success`; (e) `grant-valid.yml` overwrites existing `completed/success` advance-grant run on revoke/expiry and filters `comment.body` + `changes.body.from` on `ledgerIssue`; (f) `bin/merge-pr.mjs` Step 3 dispatches `grant-valid.yml` for advance-granted `BLOCKED` PRs. | `vitest run test/grant-waiting.test.js` |
| **REQ-ADV-13** | Mandatory contract enforcement (non-required `contract-gate-enrolled`) | `bin/grant-valid.mjs` and `bin/merge-pr.mjs` reject an advance-granted PR with `advance_grant_contract_missing` when `sdlc-contract-grant-v1` is missing/tampered or `contract-gate-enrolled` is failing, missing, or stale on `headRefOid`. | `vitest run test/advance-grant.test.js` |
| **REQ-ADV-14** | `blog` exception-path parity | Pre-rollout test asserts `blog`-specific workflow, config, and rule paths are covered by the pinned `GATE_GRANT_EXCEPTION_PATHS` before `rules/advance-grants.json` is enabled on `blog`. | `vitest run test/advance-grant-parity.test.js` |

---

## 13. Decisions (Resolved per Security Review)

| # | Decision | Resolution | Rationale / Condition |
| --- | --- | --- | --- |
| **1** | Dedicated ledger issue vs reusing issue 115 | **Resolved: (a) Separate `ledgerIssue` + separate `auditIssue`** in `rules/advance-grants.json` | Keeps both contract approvals (issue 115) and revocations out of high-volume audit pagination. |
| **2** | Default expiry window | **Resolved: (a) 8 h default, 24 h hard cap** | Matches a working session and limits blast radius if forgotten. |
| **3** | State on `sdlc / grant-valid` for revoked/expired matching grant | **Resolved: (a) `completed/failure`** (`advance_grant_revoked` / `advance_grant_expired`) | Consistent with JAM-373 Decision 2; returned **only** when no other valid unrevoked grant matches. |
| **4** | How `grant-valid.yml` notices ledger changes | **Resolved: (a) `issue_comment` on `ledgerIssue` + 5-min `schedule` fallback** | Filters `github.event.issue.number == <ledgerIssue>` and both `comment.body` and `changes.body.from` for `sdlc-grant-advance-v1 ` and `sdlc-grant-advance-revoke-v1 `; overwrites previously green advance-grant checks on revoke/expiry. |
| **5** | Audit writer for out-of-band merges | **Resolved: (b) Both `bin/merge-pr.mjs` and `pull_request: closed` workflow** | Deduplicates on `repo#pr@head`, reconciles crash-after-merge reservations, and does not count admin bypasses toward `maxPrs`. |
| **6** | Per-bot cryptographic identity | **Resolved: (a) Shared `agent-sdlc-tools[bot]` + advisory `Grant-Agent` trailer in v1** | Scope, mandatory contract, and `GATE_GRANT_EXCEPTION_PATHS` exclusion are the hard boundary; audit explicitly records `present-match` vs `absent`. Revisit per-lead GitHub Apps later. |
| **7** | `requireApprovedContract` opt-out | **Resolved: (b) ALWAYS required (opt-out removed)** | Review disagreed with prior opt-out recommendation. Enforced per Patricia's constraint (*every PR still passes all checks and its ticket contract*) and matches `contract-gate-enrolled` behavior. |
