# Ticket-Scope Lock Design (JAM-374)

> **REVERTED by JAM-391 (see ticket https://linear.app/james-miller-home-lab/issue/JAM-391).** The second-signal exception route described in this document — `sdlc-grant-exception-v1`, `GATE_GRANT_EXCEPTION_PATHS` (in `bin/grant-valid.mjs`), `verifyExceptionGrant`, and the exception-set checks in `sdlc / grant-valid` and `bin/merge-pr.mjs` — is removed by the admin patch `patches/revert-exception-grant/agent-tools.patch` (builder PR carrying the patch is a review record; Patricia lands it together with the mandatory `patches/revert-exception-grant/d4-protected-paths-and-locked.patch` (and JAM-390 only if it is ready) as one admin commit and one image rebuild, following `patches/revert-exception-grant/README.md`). **The reversion takes effect only after that combined admin landing and image rollout: until then the live gate, grant validator, and merge script still enforce the exception grant exactly as described below.** After the landing there is again a **single** protection mechanism for gate-and-grant files: locked paths (`.sdlc/protected-paths` / `LOCKED`) enforce admin-patch-only changes, while formerly exception-listed unlocked files are governed by contract `allowed-files` scope plus the normal per-PR `sdlc-grant-v2` passkey grant. Every `GATE_GRANT_EXCEPTION_PATHS` / `sdlc-grant-exception-v1` reference below is retained for history only.

Status: **DESIGN ONLY** (docs-only PR; no runtime or workflow behavior changed).
Applies to: `JamesMillerBlog/agent-tools` (`main`) and `JamesMillerBlog/blog` (same model, repo-specific paths/workflows).
Approved direction (James, 2026-12-22):

1. The approved Linear ticket contract `allowed-files` list is the **only** gate on which files a PR may change, whether a file is sensitive or not. A PR may change **only** the files its approved ticket lists.
2. `.sdlc/protected-paths` stops **blocking** enrolled PRs. It only **marks** sensitive files so the contract approval page displays them with a **red flag** when a ticket's `allowed-files` includes them. (For **non-enrolled** PRs, `.sdlc/protected-paths` stays blocking — see Section (e.2) and (i).)
3. No more admin patches or admin pushes for normal work: locked-path edits by agents no longer need Patricia to land patches, **if** the approved contract lists the files and James approved the contract with the red flag visible.
4. **Exception (gate and grant-check surface)**: changes to the gate, grant verifier, grant relay/page, workflows, image/supply-chain inputs, rules, and trust pins still require **either** the admin patch step (Patricia lands an admin patch) **or** a **second signal**: James signing a **domain-separated, head-bound `sdlc-grant-exception-v1` WebAuthn grant** whose signed payload explicitly names the exact `exceptionPaths` touched by the PR (in addition to the contract approval for enrolled PRs, and in addition to the normal `sdlc-grant-v2` merge grant).

> **Key insight from inspecting `main` (`413376f`)**: Today's `LOCKED` constant in `src/lib/contract-format.js` does **not** include `relay/**`, `grant-page-src/**`, `grant-page/**`, `src/lib/contract-*.js`, `src/lib/proof-replay*.js`, `src/lib/proof-contract.js`, `src/lib/proof-gate.js`, `src/lib/pr-threads.js`, or `patches/**`. Meanwhile, `src/lib/contract-authority.js` merges `[...LOCKED, ...protectedPaths]` and `validateContractGlob` **hard-rejects** any contract overlapping either list. Under JAM-374 those two concepts **split cleanly** into:
> - **Sensitive / red-flag paths** (`.sdlc/protected-paths` at base ref): **allowed** in enrolled contracts, surfaced with a red flag on the approval page, never blocking enrolled PRs by themselves.
> - **Exception / gate-and-grant paths** (`GATE_GRANT_EXCEPTION_PATHS`, pinned constant in trusted code): **cannot** be authorized by contract approval or a normal `sdlc-grant-v2` merge grant alone; enforced for **both enrolled and non-enrolled PRs**; require either an admin patch or a `sdlc-grant-exception-v1` grant naming the exact touched exception paths.

---

## (a) Exact New Rule and Enforcement Points

### 1. Core rule

For every **enrolled PR** (classified by `classifyEnrollment` in `src/lib/contract-binding.js`: app-authored PRs, same-repo `sdlc/*` branches, and failing-closed fork `sdlc/*` branches):

- **Ticket binding**: exactly one `Ticket: JAM-n` trailer in the final paragraph of the HEAD commit message, one `Ticket: [JAM-n]` line in the PR body, and branch `sdlc/JAM-n/...`, all matching (unchanged from `resolveTrustedTicket`).
- **Contract approval**: Linear issue `JAM-n` has one valid `## Proof contract` JSON block, canonicalized and hashed (SHA-256), with a valid non-expired `sdlc-contract-grant-v1` assertion in the designated ledger issue (`rules/contract-grants.json` read from base SHA) verifying against `rules/grant-credential.json` (read from base SHA).
- **File scope rule**: **every** changed path `p` in the PR diff (see edge cases below) MUST match at least one entry in the approved contract's `allowed-files` array.
  - **No docs-only bypass for scope (DECIDED)**: once JAM-374 is active, enrolled docs-only PRs may still skip `proofs-required`, but they **never** skip `scope` — every changed file is checked against `allowed-files` so rule (1) has zero exceptions.
  - **Sensitive files** (matching base-ref `.sdlc/protected-paths`): allowed if and only if matched by `allowed-files` in the approved contract. The old `protected-changes` block in `src/commands/ci.js` is demoted to informational for enrolled PRs.
  - **Exception-set files** (matching `GATE_GRANT_EXCEPTION_PATHS`, Section (b)): **even if listed** in `allowed-files`, a contract approval alone — and a normal `sdlc-grant-v2` merge grant — do **not** authorize them. The gate fails unless the PR carries a valid **`sdlc-grant-exception-v1`** grant (Section (b.4)) naming the exact canonical sorted list of exception paths touched by the PR.

- For every **non-enrolled PR** (Dependabot, release-please, human non-`sdlc/` branches — Section (e.2)):

  - No ticket contract is required.
  - **`GATE_GRANT_EXCEPTION_PATHS` IS STILL ENFORCED** inside **`sdlc / grant-valid`** (already a required check in rulesets `30002657` and `29987160`, **no ruleset change needed** — MUST-R2-1 Option (b)) **and** re-verified at merge time inside **`bin/merge-pr.mjs`**. If any changed path matches `GATE_GRANT_EXCEPTION_PATHS`, both fail closed unless a valid current-head **`sdlc-grant-exception-v1`** grant covers the exact touched exception paths (or Patricia lands via admin bypass).
  - `contract-gate-not-enrolled` also evaluates and reports this result for visibility/defense in depth, though it is not a ruleset-required check.
  - **`.sdlc/protected-paths` stays blocking** in `sdlc ci gate` (DECIDED, Section (e.2)).

### 2. Where the changed-file list is computed

Primary enforcement point: **base-branch contract gate** (`.github/workflows/contract-gate.yml`, `pull_request_target` running only `github.sha` code, never PR head code).

How the changed-file list is fetched and normalized:

- **API source**: `GET /repos/{owner}/{repo}/pulls/{number}/files?per_page=100&page={p}` via `githubContractAPI` + `pages()` in `src/lib/contract-authority.js`.
- **Pagination and 3,000-file cap (fail closed)**: GitHub's `/pulls/{n}/files` endpoint returns at most **3,000 files** (30 pages of 100). Update `pages()` for PR files to `maxPages = 30`. If page 30 returns 100 items, **or** if `live.changed_files > files.length`, **or** if `live.changed_files >= 3000`, **fail closed** (`scope: fail — PR changed-file list truncated or exceeds 3000-file API cap`). Today `maxPages = 20` already fails closed at 2,000; bumping to 30 with the explicit `live.changed_files` cross-check ensures silent truncation is impossible.
- **Unconditional force-push TOCTOU re-read (MUST-8)**: After fetching `/pulls/{n}/files` **and** running the raw git mode check below (for **both** enrolled and non-enrolled PRs), `runContractGate` **unconditionally** re-reads `GET /repos/{repo}/pulls/{number}` and fails closed if:
  - `current.head?.sha !== live.head.sha`,
  - `current.state !== 'open'`, or
  - `current.base?.ref !== defaultBranch`.
  This prevents a force-push between the initial `live` fetch and `/pulls/{n}/files` from validating the new head's files against the old head SHA (or vice versa).
- **Empty file list**: fail closed (already enforced in `scopeContract`).
- **Allowed statuses**: `added`, `removed`, `modified`, `renamed`, `copied`, `changed`. Any other status fails closed.
- **Renames and copies**: MUST carry a non-empty string `previous_filename`. **Both** `file.filename` and `file.previous_filename` are checked against `allowed-files` **and** against `GATE_GRANT_EXCEPTION_PATHS`. Moving a file out of or into the exception set counts as touching it.
- **Deletions (`removed`)**: `file.filename` is checked against `allowed-files` and `GATE_GRANT_EXCEPTION_PATHS`. Deleting a gate or grant file is still an exception-set change.
- **Submodules (`160000`), symlinks (`120000`), and mode-only changes (`100644` ↔ `100755`) (MUST-7, MUST-R2-3, MUST-R3-1, NICE-5)**:
  - **Exact committed mechanism (shallow-clone and fork-safe, NO `FETCH_HEAD`)**: inside **both** `contract-gate-enrolled` and `contract-gate-not-enrolled` in `contract-gate.yml` (`pull_request_target`, which only checks out `github.sha`), bind **both** refs explicitly to named local refs (`refs/pr/base` and `refs/pr/head`) — **never** use `FETCH_HEAD`, because a two-refspec `git fetch` writes `$BASE_SHA` on line 1 of `FETCH_HEAD`, causing `git diff "${BASE_SHA}...FETCH_HEAD"` to silently return an empty diff. Ensure a merge base exists with bounded deepening, verify `refs/pr/head` equals `live.head.sha` from the API, run `git diff --raw`, and fail closed if the raw diff is empty while the API `/pulls/{n}/files` list is non-empty:
    ```sh
    git fetch --no-tags --filter=blob:none origin "+${BASE_SHA}:refs/pr/base" "+refs/pull/${PR_NUMBER}/head:refs/pr/head"
    for depth in 1 2 3; do
      git merge-base refs/pr/base refs/pr/head >/dev/null 2>&1 && break
      git fetch --no-tags --filter=blob:none --deepen=100 origin "+${BASE_SHA}:refs/pr/base" "+refs/pull/${PR_NUMBER}/head:refs/pr/head"
    done
    git merge-base refs/pr/base refs/pr/head >/dev/null || { echo "no merge base; failing closed" >&2; exit 1; }
    RESOLVED_BASE="$(git rev-parse refs/pr/base)"
    RESOLVED_HEAD="$(git rev-parse refs/pr/head)"
    [ "$RESOLVED_BASE" = "$BASE_SHA" ] || { echo "base ref mismatch; failing closed" >&2; exit 1; }
    [ "$RESOLVED_HEAD" = "$LIVE_HEAD_SHA" ] || { echo "PR head mismatch ($RESOLVED_HEAD != $LIVE_HEAD_SHA); failing closed" >&2; exit 1; }
    git diff --raw --no-abbrev --no-renames -z "refs/pr/base...refs/pr/head" --
    ```
    (Note: `persist-credentials: false` works on public repos; a private repo would need a read-only token scoped to the fetch step. Fail closed on any non-zero exit, base/head mismatch, insufficient shallow depth, or empty raw diff while the API file list is non-empty.)
  - Parse every raw entry's `oldMode` and `newMode` using `parseDiff()` from `src/lib/proof-gate.js` (single shared parser).
  - *Status `T` (type change, NICE-R2-1)*: `parseDiff` (`src/lib/proof-gate.js:55`) currently matches `[AMDRC]` only, so a regular-file ↔ symlink replacement (status `T`) already throws `"invalid proof diff"` (fail closed). Step 1 should explicitly recognize `T` so the error message names symlink/type change directly.
  - **Fail closed** on any entry with `oldMode` or `newMode` equal to `120000` (symlink) or `160000` (submodule).
  - **Mode-only changes** (`100644` ↔ `100755`) count as touching the file and are checked against both `allowed-files` and `GATE_GRANT_EXCEPTION_PATHS`.
  - **Workflow & test updates required**: adding this step to `contract-gate.yml` requires updating `CONTRACT_GATE_TEMPLATE_SHA256` **and** making a narrowly scoped update to `HEAD_REF_PATTERN` in `test/grant-job-workflow.test.js:74` (allowing `PR_NUMBER` / `LIVE_HEAD_SHA` / `refs/pr/head` passed via `env:` solely for metadata-only `git fetch +refs/pull/$PR_NUMBER/head:refs/pr/head` + `git diff --raw`, never checkout or execution).
  - Failing-first tests must run through `runContractGate` (not only a synthetic `diffEntries` unit argument).
- **Case / Unicode / path tricks**:
  - `clean(path)` already rejects leading `/`, `\`, empty segments, `.`, and `..`.
  - Add rejection of: control characters (`\x00-\x1f`, `\x7f-\x9f`), bidi/zero-width Unicode (`\u200b-\u200f`, `\u202a-\u202e`, `\u2060-\u206f`, `\ufeff`), and non-NFC Unicode paths (compare using exact NFC-normalized code points, rejecting any path whose NFC form differs from raw bytes).
  - Matching is **case-sensitive** (matching Linux CI and GitHub object store). Reject any `allowed-files` entry that differs only in ASCII case from an exception-set entry (prevents macOS/case-insensitive checkout confusion).
- **Generated files**: treated identically to hand-written files. There is no generated-file exemption: if a build emits `grant-page/**` or `dist/**`, those paths must be in `allowed-files` (and if they hit `GATE_GRANT_EXCEPTION_PATHS`, they trigger `sdlc-grant-exception-v1`).

### 3. Glob syntax and attack surface

Reuse and harden the deliberately bounded glob language in `src/lib/contract-format.js` (`validateContractGlob` + `matchesContractGlob`):

- **Allowed characters**: `[A-Za-z0-9_.?*/-]` only (no braces `{a,b}`, no extglobs `@(...)`, no character classes `[a-z]`, no negation `!`, no backslashes, no spaces, no control/bidi characters).
- **Length & cardinality bounds**: max 512 chars per entry; max 256 entries per `allowed-files` array; max 64 KiB contract JSON.
- **Structure rule (no root wildcards, fixed prefix)**:
  - Directory segments before the final segment MUST contain **no** `*` or `?`.
  - Single-segment entries (repo root) MUST contain **no** `*` or `?` — so `*`, `**`, `*.js`, `??` at repo root are all **refused**.
  - `**` may appear **only** as the final path segment (`dir/**`), never mid-path (`src/**/foo.js`) and never combined with other characters in a segment (`dir/**.js`).
- **Match semantics (`matchesContractGlob`)**:
  - `**` → `.+` (matches one or more characters including `/`; `dir/**` matches `dir/a` and `dir/a/b`, never `dir` itself).
  - `*` → `[^/]*` (single segment only).
  - `?` → `[^/]` (single non-`/` char).
  - All other regex metacharacters escaped literally; anchored with `^...$`.
  - No catastrophic backtracking: fixed literal prefix + at most one trailing `.*`/`[^/]*` quantifier per segment.
- **Overlap check helper (`globOverlapsPattern(glob, pattern)`)**: used both to compute **red flags** (vs base `.sdlc/protected-paths`) and to detect **exception-set overlap** (vs `GATE_GRANT_EXCEPTION_PATHS`), with ASCII case-folded comparison for the exception set so `Relay/**` or `SRC/lib/grant.js` cannot bypass case-sensitive matching on macOS checkouts.

### 4. Where enforced: `sdlc / grant-valid`, `bin/merge-pr.mjs`, and contract gate (MUST-R2-1 Option (b))

> **Why contract-gate checks alone cannot block merges today**: Per PR 122's verified baseline, rulesets `30002657` (`agent-tools`) and `29987160` (`blog`) only require:
> - `agent-tools`: `sdlc / gate`, `test`, `GitGuardian Security Checks`, `sdlc / grant-valid`
> - `blog`: `sdlc / gate`, `Dependency Audit`, `Secret Scan`, `GitGuardian Security Checks`, `sdlc / grant-valid`
> Neither `contract-gate-enrolled` nor `contract-gate-not-enrolled` is a required check. Under Patricia's decision (MUST-R2-1 Option (b)), **no ruleset change is needed**:

- **`sdlc / grant-valid` (already required in both rulesets)**: **Primary merge-blocking backstop for `sdlc-grant-exception-v1`** for **both** enrolled and non-enrolled PRs. Calls `verifyExceptionGrant()` when the PR touches any path in `GATE_GRANT_EXCEPTION_PATHS`, failing closed with code **`exception_grant_missing`** if missing/mismatched/expired. **PR 122 (`docs/grant-valid-waiting-design.md`, JAM-373) owns the `sdlc / grant-valid` state machine and `REQ-GV-11`** (alongside `REQ-GV-1..10`); this doc **references `REQ-GV-11`** rather than duplicating that state machine.
- **`bin/merge-pr.mjs` (merge-time re-verify)**: Re-verifies `sdlc-grant-exception-v1` (exact `exceptionPaths`, `headSha`, expiry, open-PR head uniqueness, and TOCTOU re-read) immediately before merging, so even a stale green check cannot merge an exception-set PR without a valid exception grant.
- **Contract gate (`contract-gate-enrolled` and `contract-gate-not-enrolled`)**: Primary enforcement point for **ticket contract `allowed-files` scope** (enrolled PRs), informational `.sdlc/protected-paths` red-flag reporting, raw git mode checks (`120000`/`160000`), and defense-in-depth reporting of `sdlc-grant-exception-v1`.
- **`sdlc / gate` (`src/commands/ci.js`)**: Demotes `protected-changes` blocking to informational for **enrolled** PRs; **keeps** `.sdlc/protected-paths` blocking for **non-enrolled** PRs. Keeps attestation, secrets scan, PR body check, and tests.

---

## (b) How Enforcement Is Trusted

### 1. Base-side execution only

- `contract-gate.yml` triggers strictly on `pull_request_target: types: [opened, synchronize, reopened, edited]` and checks out **only** `${{ github.sha }}` (the immutable default-branch tip commit).
- It **never** checks out, installs, or executes PR head code or PR head config. (The named-ref `git fetch --no-tags --filter=blob:none origin "+${BASE_SHA}:refs/pr/base" "+refs/pull/${PR_NUMBER}/head:refs/pr/head"` step in Section (a.2) reads git tree/mode metadata only; no PR files are checked out to the working tree.)
- `LINEAR_READ_KEY` is scoped to the `proofs` environment and used only after verifying `BASE_REF == DEFAULT_BRANCH` and `BASE_SHA` is 40 lowercase hex.
- `.sdlc/protected-paths`, `rules/contract-grants.json`, `rules/grant-credential.json`, and the ledger issue comments are all read at `BASE_SHA` (trusted base commit), never from the PR.

### 2. The pinned exception list (`GATE_GRANT_EXCEPTION_PATHS`) + automated import-closure test (MUST-2)

The exception list MUST **not** live in `.sdlc/protected-paths` (because `.sdlc/protected-paths` is demoted to red-flag-only for enrolled PRs). It is defined as an immutable, self-protecting constant in trusted code **AND** verified by both a content pin and an automated import-closure test:

- **Single source of truth (locked path, NICE-R2-6)**: `export const GATE_GRANT_EXCEPTION_PATHS = Object.freeze([...])` in **`src/lib/exception-paths.js`** (imported by `src/lib/contract-format.js`, `src/lib/contract-authority.js`, `src/lib/contract-gate.js`, `bin/grant-valid.mjs`, `bin/merge-pr.mjs`, and `relay/contract-page.js`).
- **Self-inclusion invariant**: `src/lib/exception-paths.js` MUST be an entry inside `GATE_GRANT_EXCEPTION_PATHS` itself. Any PR modifying the list is therefore automatically in the exception set.
- **Read from base ref**: `contract-gate-enrolled`, `contract-gate-not-enrolled`, and `sdlc / grant-valid` always read `GATE_GRANT_EXCEPTION_PATHS` from the trusted base commit / immutable container image, **never** from the PR head.
- **Exact-content SHA-256 pin**: pin the SHA-256 of `src/lib/exception-paths.js` (and canonical JSON serialization of the list) in `test/grant-job-workflow.test.js` (which is itself inside `GATE_GRANT_EXCEPTION_PATHS`).
- **Automated import-closure test (`test/exception-import-closure.test.js`, MUST-R2-2)**: parses all static `import`/`export ... from` and dynamic `import(...)` / `require(...)` specifiers recursively starting from every gate/grant/proof/CI entry point:
  - `src/lib/contract-gate.js`
  - `src/lib/contract-binding.js`
  - `src/lib/contract-authority.js`
  - `src/lib/contract-format.js`
  - `src/lib/contract-grant.js`
  - `src/lib/exception-paths.js`
  - `bin/grant-valid.mjs`
  - `bin/grant-verify.mjs`
  - `bin/merge-pr.mjs`
  - `src/commands/ci.js`
  - `src/cli.js`
  - `relay/worker.js`
  - `relay/contract-page.js`
  - `relay/private-page.mjs`
  - `src/lib/proof-replay.js`
  **Rules**:
  1. Fails if any transitively imported local module resolves outside `GATE_GRANT_EXCEPTION_PATHS` (including runtime-read data files like `src/lib/coderabbit-tag.json`).
  2. **Fails closed on any non-literal dynamic `import(...)` or `require(...)`** unless explicitly allowlisted in the test. Specifically, `src/cli.js:119` (`import(\`./commands/${name}.js\`)`) is allowlisted only against the explicit S0 command list (with gate-relevant `src/commands/ci.js` inside `GATE_GRANT_EXCEPTION_PATHS`).
  3. Documents the 9 closure files that use `child_process` (`bin/merge-pr.mjs`, `src/commands/ci.js`, `src/lib/contract-authority.js`, `src/lib/privacy.js`, `src/lib/proof-baseline.js`, `src/lib/proof-gate.js`, `src/lib/proof-replay.js`, `src/lib/proof-runtime.js`, `src/lib/protected.js`) so future reviewers know every shell-capable module in the trust boundary.

### 3. Complete `GATE_GRANT_EXCEPTION_PATHS` (directory globs + explicit entry points)

```text
# ALL GitHub Actions workflows (every existing and NEW workflow file; NOT narrowed to 7 files —
# any same-repo pull_request workflow with checks:write can post a competing success for a required check)
.github/workflows/**
.github/CODEOWNERS

# Rules, repo config, image lock, image build inputs, recipe config, and files copied into image
rules/**
orca.yaml
image.lock
image/**
recipes/mac-docker/**
templates/**
skills/worker/sdlc-build/SKILL.md

# Admin patches (entire directory, covering cp2, cp2b, cp5, grant-job, proof-replay, proofs-activation*, etc.)
patches/**

# Supply-chain manifests and pin test holder
package.json
package-lock.json
test/grant-job-workflow.test.js
test/exception-import-closure.test.js

# Grant relay and approval pages
relay/**
grant-page-src/**
grant-page/**

# CLI, grant/merge drivers, and proof pipeline scripts
bin/sdlc
src/cli.js
bin/grant-valid.mjs
bin/grant-verify.mjs
bin/merge-pr.mjs
bin/merge-pr.sh
bin/grant-post.mjs
bin/grant-request.mjs
bin/grant-request.sh
bin/lib/grant-post-remote.mjs
bin/lib/grant-receiver.mjs
bin/proof-live-event.mjs
bin/provision-proof-context.mjs
bin/render-proof-artifacts.mjs

# CI gate, enrollment (pr-threads.js + its imports!), protected matcher, attestation, and transitive imports
src/commands/ci.js
src/lib/exception-paths.js
src/lib/pr-threads.js
src/lib/coderabbit-tag.js
src/lib/coderabbit-tag.json
src/lib/github.js
src/lib/protected.js
src/lib/attest.js
src/lib/json.js
src/lib/pr-body.js
src/lib/privacy.js
src/lib/lockfile-policy.js

# Contract gate, binding, authority, grant, and exception-list modules
src/lib/contract-format.js
src/lib/contract-binding.js
src/lib/contract-authority.js
src/lib/contract-gate.js
src/lib/contract-grant.js
src/lib/grant.js
src/lib/grant-comment.js
src/lib/grant-challenge.js
src/lib/grant-flow.js

# Proof replay verification & gate core
src/lib/proof-contract.js
src/lib/proof-baseline.js
src/lib/proof-gate.js
src/lib/proof-layout.js
src/lib/proof-layout-gate.js
src/lib/proof-record.js
src/lib/proof-replay.js
src/lib/proof-replay-event.js
src/lib/proof-replay-prepare.js
src/lib/proof-replay-runner.js
src/lib/proof-replay-verify.js
src/lib/proof-runtime.js
src/lib/proof-scope.js
src/lib/proof-summary.js
src/lib/proof-transport.js
```

> **Why `.github/workflows/**` is NOT narrowed to 7 named files (PR 122 & PR 123 MUST-1)**: An earlier draft listed only 7 workflow files (`contract-gate.yml`, `grant-valid.yml`, `gate.yml`, `self-gate.yml`, `sdlc.yml`, `proof-replay.yml`, `image.yml`). That narrowing is **explicitly removed**: `.github/workflows/**` covers **every existing and NEW workflow file**, because any same-repo `pull_request` workflow granted `checks:write` could post a competing success status for a required check name. `bin/merge-pr.mjs` is included because it enforces merge preconditions (`headRefOid`, grant verification, required checks).
>
> **Why `src/lib/pr-threads.js` is included (MUST-2)**: `src/lib/contract-binding.js:21` imports `isAppAuthor` from `src/lib/pr-threads.js`; tampering with it would let an app-authored PR on a non-`sdlc/` branch opt out of enrollment.
>
> **Note on `src/commands/prework.js` (NICE-5)**: Intentionally **outside** the exception set. It only builds an untrusted URL fragment for James's browser; `relay/contract-page.js` independently validates the schema, recomputes the SHA-256 hash, and fetches `.sdlc/protected-paths` from the base ref.
>
> **Note on `blog`**: `blog` has the same grant/workflow surface under `.github/workflows/**`, `rules/**`, `.github/CODEOWNERS`, `orca.yaml`, etc., and consumes `agent-tools` as its pinned gate image.

### 4. Second signal: domain-separated **`sdlc-grant-exception-v1`** grant (MUST-3, Option (b))

A normal `sdlc-grant-v2` merge grant does **NOT** prove that James acknowledged editing gate/grant code — it is already required on every PR targeting `main`. Under Patricia's direction (Option (b)), touching any path in `GATE_GRANT_EXCEPTION_PATHS` requires either:

- **Path A (admin patch)**: Patricia lands the change as an admin PR/push using her admin bypass.
- **Path B (domain-separated exception grant `sdlc-grant-exception-v1`)**:
  - **Prefix & strict domain separation**:
    - Prefix: `sdlc-grant-exception-v1` (distinct from `sdlc-grant-v2` and `sdlc-contract-grant-v1`).
    - A normal `sdlc-grant-v2` grant **MUST NOT** satisfy the exception-set check.
    - A `sdlc-grant-exception-v1` grant **MUST NOT** satisfy `sdlc / grant-valid`'s normal `sdlc-grant-v2` merge grant check.
    - Both checks are strictly independent and separately verified.
  - **Payload format & canonicalization** (single base64url JSON line, max 16 KiB, duplicate JSON keys rejected via `contractJSON`):
    ```json
    {
      "v": 1,
      "kind": "exception",
      "repo": "JamesMillerBlog/agent-tools",
      "pr": 123,
      "sha": "<40-char-lowercase-hex-head-sha>",
      "exceptionPaths": ["bin/merge-pr.mjs", "relay/worker.js"],
      "approvedAt": "2026-12-22T12:00:00.000Z",
      "exp": "2026-12-23T12:00:00.000Z",
      "credId": "<base64url>",
      "authenticatorData": "<base64url>",
      "clientDataJSON": "<base64url>",
      "signature": "<base64url>"
    }
    ```
  - **Canonical sort order for `exceptionPaths` (MUST-R2-4)**: **UTF-16 code-unit order EVERYWHERE** (`a < b ? -1 : a > b ? 1 : 0`, matching `Array.prototype.sort()` with no comparator and `src/lib/grant.js`'s `compareEntries`). **Never** use `localeCompare`. Enforce this exact rule in the signer (`relay/contract-page.js`), relay (`relay/worker.js`), `sdlc / grant-valid`, `contract-gate`, `bin/merge-pr.mjs`, and all tests.
    - Reject any non-NFC path (e.g., NFD `"e\u0301.js"` vs NFC `"\u00e9.js"`) **before** sorting or matching.
    - Required sort edge-case vectors:
      - Case: `"B.js"` < `"a.js"` (`0x42 < 0x61`, opposite of `en` `localeCompare`).
      - Punctuation: `"a-b.js"` < `"a_b.js"` (`0x2D < 0x5F`).
      - Non-BMP surrogate pairs: `"\u{1F600}.js"` (UTF-16 lead `0xD83D`) < `"\u{FF00}.js"` (`0xFF00`).
    - **Size cap vs `MAX_BODY_BYTES`**: cap `exceptionPaths` at max **64 entries** and max **8 KiB** serialized JSON so the full `{ line: "sdlc-grant-exception-v1 <b64url>" }` request body fits inside `relay/worker.js:25` (`MAX_BODY_BYTES = 16 * 1024`). A PR touching >64 exception paths requires Patricia's admin patch (fail closed, never truncate).
  - **Canonical signed challenge**:
    ```text
    base64url(SHA-256("sdlc-grant-exception-v1\n" + canonicalContract({
      v, kind, repo, pr, sha, exceptionPaths, approvedAt, exp
    })))
    ```
    where `exceptionPaths` is the **exact**, deduplicated, UTF-16 code-unit sorted array of every exception-set path touched by the PR (including both `filename` and `previous_filename` for renames/copies, deletions, and mode-only changes).
  - **Exact-set match (fail closed)**:
    - A **superset** (`exceptionPaths` contains a path not in the PR's touched exception set) **fails**.
    - A **subset** (`exceptionPaths` omits any exception path touched by the PR) **fails**.
    - Only exact equality passes.
  - **Expiry & timestamps**: `approvedAt` and `exp` MUST be strict ISO-8601 UTC millisecond strings (`STRICT_ISO`). Requires `approvedAt <= now < exp` and `exp - approvedAt <= MAX_GRANT_LIFETIME_MS` (24 hours).
  - **Replay protection (across heads, PRs, repos)**:
    - Signed payload binds `{ repo, pr, sha, exceptionPaths }`.
    - Verifier checks `open.filter(p => p.head?.sha === headSha).length === 1` (no ambiguous shared-head PRs).
    - Verifier unconditionally re-reads `GET /repos/{repo}/pulls/{number}` after checking comments and fails closed if `head.sha`, `state !== 'open'`, or `base.ref !== defaultBranch` changed.
    - Comment author and visible markdown text are ignored completely; only the WebAuthn ES256 signature from base-ref `rules/grant-credential.json` (`UP=1`, `UV=1`, valid `origin`, `rpIdHash`, and `challenge`) is trusted.
  - **Who verifies**:
    - **`contract-gate-enrolled`** (enrolled PRs touching exception paths) AND **`contract-gate-not-enrolled`** (non-enrolled PRs touching exception paths) verify `sdlc-grant-exception-v1` via a shared verifier module (e.g. `verifyExceptionGrant()` imported by both the gate and relay).
    - **`sdlc / grant-valid` (`bin/grant-valid.mjs`)** AND **`bin/merge-pr.mjs`** verify **both** independently per PR 122 **`REQ-GV-11`**: `bin/grant-valid.mjs` invokes `verifyExceptionGrant()` when a PR touches `GATE_GRANT_EXCEPTION_PATHS` (failing closed with code `exception_grant_missing` if missing/mismatched/expired), never letting `sdlc-grant-exception-v1` satisfy the `sdlc-grant-v2` check or vice versa.
    - **Note on hardcoded `'main'` (NICE-3)**: `bin/grant-valid.mjs:69` currently checks `pr.base?.ref !== 'main'` rather than `defaultBranch`. If `contract-gate` passes a dynamic `defaultBranch`, the shared verifier should compare against `defaultBranch` (both repos currently use `main`).
  - **What the merge grant page shows before James signs `sdlc-grant-exception-v1`**:
    - Prominent **RED FLAG** banner: *"This PR modifies gate/grant exception code. Signing this assertion authorizes ONLY the exact head commit and exact exception paths listed below."*
    - The exact sorted `exceptionPaths` list (rendered strictly as text nodes, never HTML).
    - The **unified diff** of those exact exception files (fetched via a bounded, fixed read-only route in `relay/private-page.mjs`, Section (c.1); fails closed if truncated or unavailable, disabling signing until James reviews the diff).
    - Signing button is explicitly separate from the normal `sdlc-grant-v2` merge grant button so James knows he is signing an exception grant.
  - **Automatic recheck trigger (MUST-6, MUST-R2-5, DECIDED; aligned with PR 122 Option A)**:
    - `contract-gate.yml` stays strictly `pull_request_target: types: [opened, synchronize, reopened, edited]` (never triggered by `issue_comment`, so `LINEAR_READ_KEY` is never exposed to comment events).
    - **Coordination with PR 122**: In PR 122 Option A, `grant-valid.yml` drops `actions: write` and restores `checks: write` (no native `grant-valid` job to rerun). Therefore, rerunning `contract-gate-enrolled` / `contract-gate-not-enrolled` lives in its **own separate pinned workflow** (`.github/workflows/exception-grant-recheck.yml`, holding `actions: write` and `pull-requests: read` only, **no** `LINEAR_READ_KEY`, **no** PR checkout).
    - **Abuse & safety guards (MUST-R2-5)**:
      - `concurrency: { group: 'exception-recheck-${{ github.event.issue.number }}', cancel-in-progress: false }` (prevents comment-spam storms).
      - Guard `github.event.issue.pull_request != null` before any API call (ignore plain issues).
      - Filter `issue_comment` (`types: [created, edited, deleted]`) on **both** `github.event.comment.body` and `github.event.changes.body.from` for `'sdlc-grant-exception-v1 '` (matching PR 122's edited-comment filter so grant removals/edits re-evaluate immediately).
      - Always fetch **live** `GET /repos/{repo}/pulls/{number}` for `head_sha` (never trust stale/event-payload fields).
      - Skip if a `contract-gate` run is already `queued` or `in_progress` for that `head_sha`, and never rerun an already-`success` job.
      - **Known GitHub rerun limitation**: `POST /actions/jobs/{job.id}/rerun` re-executes the **original run's `contract-gate.yml` version**, not latest `main` if a security fix landed in between. After a `contract-gate.yml` security fix, require a fresh push/reopen or manual run.
    - Requires updating `test/grant-job-workflow.test.js` (pinning `exception-grant-recheck.yml`, updating `CONTRACT_GATE_TEMPLATE_SHA256`, and narrowly updating `HEAD_REF_PATTERN` for the metadata-only git fetch/diff step) in Step 1.

---

## (c) What the Contract Approval Page and Exception Grant Page Show

### 1. Fixed read-only relay routes in `relay/private-page.mjs` (MUST-5)

Today `PUBLIC_READ` in `relay/private-page.mjs:61-62` only matches:
```js
/^\/repos\/JamesMillerBlog\/(?:agent-tools|blog)\/(?:pulls\/[1-9]\d*|commits\/[a-f0-9]{40}\/check-runs)$/
```
It **rejects** `/contents/.sdlc/protected-paths` with 404. Do **NOT** loosen `PUBLIC_READ` to a general `/contents/*` proxy. Instead, add two **fixed, bounded, read-only** routes in `relay/private-page.mjs`:

1. **`GET /api/github/repos/JamesMillerBlog/(agent-tools|blog)/protected-paths`**:
   - Resolves the repo's default branch commit SHA via installation token.
   - Fetches `.sdlc/protected-paths` at that exact commit SHA.
   - Bounds response size to 64 KiB, validates syntax with `parseProtectedPaths`, returns `{ sha, paths }` JSON (`Cache-Control: no-store`, `X-Content-Type-Options: nosniff`).
2. **`GET /api/github/repos/JamesMillerBlog/(agent-tools|blog)/pulls/{number}/exception-diff?head={sha40}`**:
   - Validates `number` (positive integer) and `head` (40 lowercase hex).
   - Uses its **own 512 KiB bounded reader** (rather than `relay/private-page.mjs:7`'s `API_MAX_BYTES = 256 * 1024`, NICE-R2-5) so valid diffs do not silently overflow `boundedJson`.
   - Fetches PR metadata and verifies `pr.head.sha === head` (fails closed on mismatch/stale head).
   - Fetches `/pulls/{number}/files` (fails closed at 3,000-file cap), filters strictly to paths matching base-ref `GATE_GRANT_EXCEPTION_PATHS`, and returns `{ head, exceptionPaths, files: [{ filename, previous_filename, status, patch, binary, oldMode, newMode }] }`:
     - **Binary files**: `patch: null, binary: true` — UI displays *"Binary file changed (no text diff)"* and requires James's explicit acknowledgement checkbox.
     - **Deletions (`removed`)**: returns full removed patch (or `"File deleted"` + byte count if empty).
     - **Renames (`renamed`)**: includes both `previous_filename` and `filename`, plus patch (or `"Renamed without content change"` when empty).
     - **Mode-only changes (`100644` ↔ `100755`)**: includes `oldMode`, `newMode`, and `"Mode change only: 100644 -> 100755"` when `patch` is empty.
     - **Omitted/truncated non-binary content change** (or total > 512 KiB): fails closed and disables signing so James never signs blind.

Both routes render strictly via `textContent` / DOM text nodes (never `innerHTML`), preventing XSS from hostile filenames, bidi overrides, or patch text.

### 2. Contract approval page (`relay/contract-page.js`)

1. **Fetch trusted flags from the base ref** using the new fixed `/protected-paths` route (never from the URL fragment alone), and import `GATE_GRANT_EXCEPTION_PATHS` directly from the deployed trusted module.
   - If `/protected-paths` cannot be fetched, **fail closed**: show an error banner and disable signing so a broken fetch can never silently hide red flags.
2. **Per-entry classification in `Allowed files:`** (text nodes only):
   - **Normal path**: neutral styling.
   - **Sensitive path (matches base `.sdlc/protected-paths`, not exception set)**: prominent **RED FLAG** badge (`[RED FLAG — sensitive path]`), red callout banner at top listing each flagged entry and matching rule, plus confirmation text: *"Approving this contract lets the PR edit these sensitive files without an admin patch."*
   - **Exception-set path (matches `GATE_GRANT_EXCEPTION_PATHS`)**: stronger distinct marker (**`[NEEDS SECOND SIGNAL — gate/grant code]`**, dark crimson banner at top) stating explicitly: *"Contract approval alone CANNOT authorize these files. Either Patricia must land an admin patch, or James must sign a domain-separated `sdlc-grant-exception-v1` grant covering the exact exception paths and PR head diff."*
   - **`.sdlc/protected-paths` itself**: red flag noting: *"Modifying this list only changes future red-flag markers; it does not unlock gate/grant exception files."*
3. **Browser-side validation**: re-runs `validateContract()` (glob syntax, root-wildcard rejection, NFC/bidi rejection, exception/sensitive classification) and verifies the displayed SHA-256 matches the canonical contract JSON before enabling the passkey button.

---

## (d) Impact on Every Existing Check, Path, and Ownership Boundary

### 1. Requirement ownership: PR 123 (JAM-374) vs PR 122 (JAM-373) (MUST-1, MUST-6)

| Concern | Owning doc / ticket | Shared alignment |
| --- | --- | --- |
| `GATE_GRANT_EXCEPTION_PATHS` (including **all** of `.github/workflows/**` and `bin/merge-pr.mjs`), import-closure test, `sdlc-grant-exception-v1`, raw git modes, TOCTOU re-read, non-enrolled exception check, `REQ-LOCK-1..13` | **PR 123** (`docs/ticket-scope-lock-design.md`, JAM-374) | Both docs agree `.github/workflows/**` is NOT narrowed to 7 files |
| `sdlc / grant-valid` state machine, `exception_grant_missing` failure code, `REQ-GV-10` (no `workflows` or `checks:write` on `agent-sdlc-tools`), `REQ-GV-11` (`grant-valid` + `bin/merge-pr.mjs` invoking `verifyExceptionGrant`), waiting & already-granted UI display | **PR 122** (`docs/grant-valid-waiting-design.md`, JAM-373) | PR 123 **references `REQ-GV-11`** instead of duplicating the `grant-valid` state machine; PR 122 also lists `.github/workflows/exception-grant-recheck.yml` in its workflow inventory (NICE-R2-2) |
| Automatic `issue_comment` rerun on `sdlc-grant-exception-v1` comments | **Joint** (Step 1 pinned workflow `.github/workflows/exception-grant-recheck.yml`) | `contract-gate.yml` stays `pull_request_target`-only; separate pinned workflow holds `actions: write` (aligned with PR 122 Option A dropping `actions: write` from `grant-valid.yml`) and filters both `comment.body` and `changes.body.from` |

### 2. Component impact table

| Component / file | Today | Under JAM-374 | In exception set? | How it lands |
| --- | --- | --- | --- | --- |
| `src/lib/protected.js` | Used to **block** PRs | Helper for red-flag matching and git reads; no longer blocks enrolled PRs | **Yes** | Admin patch (bootstrap) or `sdlc-grant-exception-v1` |
| `src/commands/ci.js` (`protectedPathChecks`) | Fails `protected-changes` for any path in `.sdlc/protected-paths` | For **enrolled** PRs: demoted to informational. For **non-enrolled** PRs: keeps blocking (DECIDED) | **Yes** | Admin patch (bootstrap) or `sdlc-grant-exception-v1` |
| `src/lib/contract-format.js` | `LOCKED` list + hard-rejects overlap with `LOCKED` ∪ `.sdlc/protected-paths` | Splits into `GATE_GRANT_EXCEPTION_PATHS` (pinned, self-including, triggers `sdlc-grant-exception-v1`) and sensitive red-flag matching (allowed). Hardens NFC/bidi/case checks | **Yes** | Admin patch (bootstrap) or `sdlc-grant-exception-v1` |
| `src/lib/contract-authority.js` | Merges `[...LOCKED, ...protectedPaths]` | Returns `{ sensitive, exceptionPaths }` separately; bumps PR files `pages(..., 30)` | **Yes** | Admin patch (bootstrap) or `sdlc-grant-exception-v1` |
| `src/lib/contract-gate.js` | Checks `scopeContract` only; docs-only skips scope | 3,000-file cap, unconditional `live` TOCTOU re-read, raw git mode check (`120000`/`160000`), mode-only tracking, enrolled docs-only skips `proofs-required` only (never `scope`), enforces `sdlc-grant-exception-v1` for **both** enrolled & non-enrolled PRs | **Yes** | Admin patch (bootstrap) or `sdlc-grant-exception-v1` |
| `src/lib/proof-contract.js` | `scopeContract()` checks `filename` + `previous_filename` | Same + returns exact touched exception paths | **Yes** | Admin patch (bootstrap) or `sdlc-grant-exception-v1` |
| `src/lib/pr-threads.js` | Defines `isAppAuthor` used by `classifyEnrollment` | Unchanged, now inside `GATE_GRANT_EXCEPTION_PATHS` | **Yes** | No change needed |
| `bin/grant-valid.mjs` | Verifies `sdlc-grant-v2` | Verifies **both** independently per PR 122 **`REQ-GV-11`**: invokes `verifyExceptionGrant()` when a PR touches `GATE_GRANT_EXCEPTION_PATHS` (failure code `exception_grant_missing`), never letting `sdlc-grant-exception-v1` satisfy `sdlc-grant-v2` or vice versa; note hardcoded `'main'` at line 69 | **Yes** | Admin patch (bootstrap) or `sdlc-grant-exception-v1` |
| `relay/private-page.mjs` | `PUBLIC_READ` allows only `/pulls/{n}` and `/check-runs` | Adds fixed `/protected-paths` and `/pulls/{n}/exception-diff` routes (bounded, fail-closed) | **Yes** | Admin patch (bootstrap) or `sdlc-grant-exception-v1` |
| `relay/contract-page.js` & `grant-page-src/` | Plain `Allowed files:` list; `sdlc-grant-v2` only | Fetches `/protected-paths`, renders RED FLAG / NEEDS SECOND SIGNAL banners; adds separate `sdlc-grant-exception-v1` signing flow with exact `exceptionPaths` + diff | **Yes** | Admin patch (bootstrap) or `sdlc-grant-exception-v1` |
| `relay/worker.js` | Accepts `sdlc-grant-v2` and `sdlc-contract-grant-v1` | Also relays `sdlc-grant-exception-v1` to the PR after signature + head verification | **Yes** | Admin patch (bootstrap) or `sdlc-grant-exception-v1` |
| `.github/workflows/contract-gate.yml` | Runs `run-contract-gate.mjs.txt` under `pull_request_target` | Adds named-ref `git fetch --no-tags --filter=blob:none origin "+${BASE_SHA}:refs/pr/base" "+refs/pull/${PR_NUMBER}/head:refs/pr/head"` + raw diff step (never `FETCH_HEAD`, verifies `BASE_SHA` & `live.head.sha`); updates `CONTRACT_GATE_TEMPLATE_SHA256` and narrow `HEAD_REF_PATTERN` | **Yes** | Admin patch or `sdlc-grant-exception-v1` |
| `.github/workflows/exception-grant-recheck.yml` | Does not exist yet | Separate pinned `issue_comment` workflow (`actions: write` + `pull-requests: read` only, no `LINEAR_READ_KEY`, no `checks: write`, no checkout) that filters `comment.body` and `changes.body.from` for `sdlc-grant-exception-v1 ` and reruns failed `contract-gate-enrolled` / `contract-gate-not-enrolled` jobs (aligned with PR 122 Option A) | **Yes** | Admin patch or `sdlc-grant-exception-v1` |
| `test/grant-job-workflow.test.js` | Pins `contract-gate.yml` SHA-256 | Updated pin + SHA-256 pin for `GATE_GRANT_EXCEPTION_PATHS`; itself inside exception set | **Yes** | Admin patch or `sdlc-grant-exception-v1` |
| `src/lib/attest.js` & provenance | Verifies container attestation | **Unchanged.** Stays in exception set | **Yes** | No change |
| `src/commands/pr.js` (`sdlc pr open` privacy gate) | Runs `privacyScan` (gitleaks + denylist) | **Unchanged.** Orthogonal to file scope | **No** | No change |
| `src/commands/prework.js` | Uses `authority.locked` | Prints red-flag and `"needs second signal"` warnings in CLI output (outside exception set — NICE-5) | **No** | Normal PR |
| `skills/worker/sdlc-build/SKILL.md` | "Never edit paths matching `.sdlc/protected-paths`..." | Update to distinguish sensitive paths (editable with approved contract + red flag) vs exception paths (admin patch or `sdlc-grant-exception-v1`); copied into the container image by `image/Dockerfile`, so inside `GATE_GRANT_EXCEPTION_PATHS` | **Yes** | Admin patch or `sdlc-grant-exception-v1` |
| `skills/worker/review-agent-pr/SKILL.md` (NICE-4) | Checks no edits to `.sdlc/protected-paths` | Update reviewer checklist to verify red-flag contract approval on sensitive paths and `sdlc-grant-exception-v1` on exception paths | **No** | Normal PR |
| `docs/worker-start-template.md`, `docs/protected-paths.md` | Documents blocking behavior | Update wording to match JAM-374 | **No** | Normal PR |

---

## (e) Migration, Rollout Order, Rollback, and Compatibility

### 1. Bootstrap problem, rollout order, and rollback plan (NICE-1, NICE-2)

Changing gate, contract, relay, and workflow files cannot happen as a normal ungranted PR because those files are currently locked and are in the exception set itself.

**Rollout order**:

1. **Step 0 — Design approval (this PR)**: Merge `docs/ticket-scope-lock-design.md` after fresh re-review and Patricia/James sign-off.
2. **Step 1 — Exception set + `sdlc-grant-exception-v1` + relay/workflow updates (admin patch #1 by Patricia)**:
   - Implement `GATE_GRANT_EXCEPTION_PATHS` (full directory globs + `src/lib/pr-threads.js`, `bin/merge-pr.mjs`, `image/**`, `recipes/mac-docker/**`, `patches/**`, `rules/**`, `orca.yaml`, `package.json`, `package-lock.json`, `test/grant-job-workflow.test.js`) and `test/exception-import-closure.test.js`.
   - Implement `sdlc-grant-exception-v1` verifier, relay forwarding, and UI (with fixed `/protected-paths` and `/pulls/{n}/exception-diff` routes in `relay/private-page.mjs`).
   - Update `contract-authority.js`, `contract-gate.js`, `proof-contract.js`, `contract-format.js` (3,000-file cap, unconditional TOCTOU `live` re-read, raw git mode check, NFC/bidi/case checks, non-enrolled exception check).
   - Update `contract-gate.yml` (raw git mode fetch/diff, no checkout), add pinned `.github/workflows/exception-grant-recheck.yml` (`sdlc-grant-exception-v1` rerun trigger, aligned with PR 122 Option A), and update `test/grant-job-workflow.test.js` (`CONTRACT_GATE_TEMPLATE_SHA256` + exception-list pin + recheck workflow pin).
   - Deploy the updated relay/private grant page **before** Step 2 so James never signs a sensitive contract without seeing red flags.
3. **Step 2 — Demote `protected-changes` blocking in `src/commands/ci.js` (admin patch #2 by Patricia)**:
   - Only **after** Step 1 is live on `main` and deployed to the grant page!
   - Update `src/commands/ci.js` so `protected-changes` stops blocking **enrolled** PRs (keeps blocking non-enrolled PRs).
   - Rebuild the container image and bump `image.lock`, `gate.yml`, `self-gate.yml`, and `grant-valid.yml` pins together.
   - *CLI lag note (NICE-2)*: between Step 1 and Step 3, `src/commands/prework.js` does not yet print CLI warnings for sensitive/exception paths; the browser approval page always shows them from Step 1 onward. Ship Step 3 promptly (or bundle `prework.js` with Step 1).
4. **Step 3 — Normal PRs (CLI + docs + non-image skills)**:
   - Update `src/commands/prework.js`, `skills/worker/review-agent-pr/SKILL.md`, `docs/worker-start-template.md`, `docs/protected-paths.md`, and `docs/grant-private.md`.
   - `skills/worker/sdlc-build/SKILL.md` is in `GATE_GRANT_EXCEPTION_PATHS` (copied into the image by `image/Dockerfile`) and lands via admin patch or `sdlc-grant-exception-v1` PR.
5. **Step 4 — Mirror to `JamesMillerBlog/blog`**:
   - Bump `blog`'s pinned `sdlc` image digest in `.github/workflows/sdlc.yml` and `.github/workflows/grant-valid.yml`.
   - Ensure `blog`'s `.sdlc/protected-paths` lists `blog`-specific sensitive files.
   - Enable `contract-gate.yml` on `blog` with the same model.

**Rollback plan (NICE-1)**:
- If **Step 2** breaks `sdlc / gate`: revert the `image.lock` / `gate.yml` / `self-gate.yml` / `grant-valid.yml` pin bump back to the previous digest (re-enables `protected-changes` blocking immediately for all PRs).
- If **Step 1** breaks `contract-gate-enrolled` or `contract-gate-not-enrolled`: revert admin patch #1 on `main` (restores prior `contract-gate.yml` and `CONTRACT_GATE_TEMPLATE_SHA256`), and roll back the Cloudflare Worker deployment via Wrangler to the previous version.

### 2. Compatibility with PR types

| PR type | Enrolled? | `allowed-files` | `.sdlc/protected-paths` | `GATE_GRANT_EXCEPTION_PATHS` |
| --- | --- | --- | --- | --- |
| **Agent PRs** (`agent-sdlc-tools[bot]` or `sdlc/*`) | **Yes** | Sole scope gate (docs-only skips `proofs-required`, never `scope`) | Non-blocking (red flag on approval page) | Requires `sdlc-grant-exception-v1` (exact `exceptionPaths` + `headSha`) or admin patch |
| **In-flight enrolled PRs** (pre-Step 1) | **Yes** | Existing approved contracts remain valid (hashes unchanged) | Same as above | Unchanged unless PR touches exception paths |
| **Non-enrolled human PRs** (non-`sdlc/` branch) | **No** | Not required | **Keeps blocking** in `sdlc ci gate` (DECIDED) | **Enforced** by required `sdlc / grant-valid` (`REQ-GV-11`, `exception_grant_missing`) and `bin/merge-pr.mjs` (plus `contract-gate-not-enrolled` for visibility) — requires `sdlc-grant-exception-v1` or admin bypass (MUST-4, MUST-R2-1 Option (b)) |
| **Dependabot / automated dependency PRs** | **No** | Not required | **Keeps blocking** in `sdlc ci gate` (DECIDED) | **Plain operational rule (NICE-R2-3 accepted)**: Because `package.json`, `package-lock.json`, and `.github/workflows/**` are in `GATE_GRANT_EXCEPTION_PATHS`, **every Dependabot PR touching those files requires `sdlc-grant-exception-v1` (or admin bypass)** — enforced by `sdlc / grant-valid` (`REQ-GV-11`, `exception_grant_missing`) and `bin/merge-pr.mjs` (MUST-R2-1 Option (b)) |
| **Release-please PRs** | **No** | Not required | **Keeps blocking** in `sdlc ci gate` (DECIDED) | **Enforced** by required `sdlc / grant-valid` (`REQ-GV-11`, `exception_grant_missing`) and `bin/merge-pr.mjs` (plus `contract-gate-not-enrolled` for visibility) |
| **`blog` workflows** | Same model | If enrolled | Blocking if not enrolled | Same model |

---

## (f) Attack List and Mitigations

| # | Attack | Impact | Mitigation |
| --- | --- | --- | --- |
| 1 | **Ticket `allowed-files` too broad** | Agent gains broad edit rights | Red-flag banner on contract approval page for every sensitive entry; James approves with passkey. `**` at repo root and mid-path `**` are hard-rejected. Exception-set files always require `sdlc-grant-exception-v1`. |
| 2 | **`allowed-files: ["**"]` or `["*"]` or `["src/**/x.js"]`** | Catch-all contract | `validateContractGlob` hard-rejects wildcards in repo root or non-final directory segments, and rejects `**` except trailing `dir/**`. |
| 3 | **Contract edited in Linear after approval** | Widen `allowed-files` post-approval | SHA-256 hash binding over canonical JSON (`sdlc-contract-grant-v1`). Any byte change fails `contract-gate-enrolled`. |
| 4 | **`allowed-files` includes exception-set files** | Agent weakens gate/grant code via normal contract or single tap on normal merge grant | Marked `"needs second signal"`; **neither** `sdlc-contract-grant-v1` **nor** normal `sdlc-grant-v2` passes. Requires domain-separated `sdlc-grant-exception-v1` binding exact `exceptionPaths` + `headSha`. |
| 5 | **Adding a brand-new workflow `.github/workflows/evil.yml`** | Arbitrary CI execution / check spoofing | `.github/workflows/**` covers ALL existing and new workflow files (MUST-1). PR 122's `REQ-GV-10` additionally forbids `agent-sdlc-tools` from holding `workflows` or `checks:write`. |
| 6 | **Editing transitive gate/enrollment import (e.g. `src/lib/pr-threads.js`)** | Enrollment opt-out or gate bypass | Included in `GATE_GRANT_EXCEPTION_PATHS`; `test/exception-import-closure.test.js` fails if any new import falls outside the set (MUST-2). |
| 7 | **Rename / copy / deletion / mode-only tricks** | Evade `allowed-files` or exception check | Both `filename` and `previous_filename` checked; deletions and mode-only changes (`100644` ↔ `100755`) count as touching the file; missing `previous_filename` fails closed. |
| 8 | **Symlink (`120000`) or submodule (`160000`)** | Indirect overwrite or tooling confusion | `contract-gate.yml` fetches PR head tree objects (no checkout) and runs `git diff --raw --no-abbrev --no-renames -z`; fails closed on `120000`/`160000`. |
| 9 | **PR edits `.sdlc/protected-paths` to un-flag files** | Hide future red flags | Editing `.sdlc/protected-paths` itself triggers a red flag. `GATE_GRANT_EXCEPTION_PATHS` is separate and pinned, so emptying `.sdlc/protected-paths` cannot unlock gate/grant code. |
| 10 | **PR shrinks `GATE_GRANT_EXCEPTION_PATHS` or alters pin test** | Shrink exception set | Self-inclusion + `test/grant-job-workflow.test.js` inside exception set + base-ref execution (`github.sha`). |
| 11 | **Normal `sdlc-grant-v2` replayed as exception grant (or vice versa)** | Single tap satisfies both checks | Strict prefix & domain separation (`sdlc-grant-exception-v1` vs `sdlc-grant-v2`); each verifier rejects the other prefix. |
| 12 | **`exceptionPaths` superset or subset mismatch** | Signed approval covers wrong set of files | Exact canonical sorted array equality required; superset or subset fails closed. |
| 13 | **Force-push TOCTOU between `/pulls/{n}` and `/pulls/{n}/files`** | Files validated against wrong head SHA | Unconditional re-read of `GET /repos/{repo}/pulls/{number}` after fetching files and raw modes; fails closed if `head.sha`, `state`, or `base.ref` changed (MUST-8). |
| 14 | **Non-enrolled PR edits `relay/**` or `contract-*.js`** | Bypass exception check via non-`sdlc/` branch | Required `sdlc / grant-valid` (`REQ-GV-11`, `exception_grant_missing`) and `bin/merge-pr.mjs` (plus `contract-gate-not-enrolled` for visibility) enforce `GATE_GRANT_EXCEPTION_PATHS` for all non-enrolled PRs (MUST-4, MUST-R2-1 Option (b)). |
| 15 | **Case / Unicode / bidi / XSS in paths or patches** | Evade match or spoof approval UI | Reject control/bidi/zero-width and non-NFC paths; ASCII case-folded overlap check against exception set; strict `textContent`-only DOM rendering on relay pages. |
| 16 | **PR > 3,000 files (API truncation)** | Unchecked files slip past scope | `pages(..., 30)` + cross-check `live.changed_files`; fail closed if page 30 is full or `live.changed_files > files.length` or `>= 3000`. |
| 17 | **Fragment tampering on contract approval URL** | Hide red flags by omitting protected paths | Contract approval page fetches `/protected-paths` from fixed read-only relay route at base ref; fails closed if unavailable. |
| 18 | **Accidental contract approval within 24h window** | No instant revoke in v1 | Bounded by 24h `MAX_GRANT_LIFETIME_MS`. **Known v1 limitation**: James cannot revoke an accidental contract approval inside those 24 hours until `sdlc-contract-revoke-v1` ships in the follow-up ticket (NICE-7). |

---

## (g) Requirements List (`REQ-LOCK-1`..`REQ-LOCK-13`)

Each requirement lists a failing-first test description and proof format.

- **`REQ-LOCK-1`: Approved `allowed-files` is the sole file-scope gate for enrolled PRs (including docs-only).**
  - Failing-first test: an enrolled PR editing a path in base `.sdlc/protected-paths` (not in exception set) listed in `allowed-files` passes `sdlc ci gate` and `contract-gate-enrolled`; omitting it fails `scope`; an enrolled docs-only PR outside `allowed-files` still fails `scope` (only `proofs-required` is skipped).
  - Proof format: Vitest output (`test/ticket-scope-lock.test.js`) exit 0.
- **`REQ-LOCK-2`: `.sdlc/protected-paths` stops blocking enrolled PRs, keeps blocking non-enrolled PRs.**
  - Failing-first test: `sdlc ci gate` reports informational `protected-changes` for enrolled PRs touching `.sdlc/protected-paths`, and fails `protected-changes` for non-enrolled PRs touching the same path.
  - Proof format: Vitest output (`test/ci.test.js`).
- **`REQ-LOCK-3`: Separate pinned `GATE_GRANT_EXCEPTION_PATHS` with self-inclusion.**
  - Failing-first test: `GATE_GRANT_EXCEPTION_PATHS` contains its own defining module, `.github/workflows/**`, `bin/merge-pr.mjs`, `src/lib/pr-threads.js`, `rules/**`, `orca.yaml`, `image.lock`, `image/**`, `recipes/mac-docker/**`, `patches/**`, `package.json`, `package-lock.json`, `test/grant-job-workflow.test.js`, `test/exception-import-closure.test.js`, `relay/**`, `grant-page-src/**`, `grant-page/**`, and all gate/grant/proof modules. Mutating the list or shrinking it in the same PR as an `allowed-files` edit fails the SHA-256 pin test and requires `sdlc-grant-exception-v1`.
  - Proof format: Vitest pin test output (`test/grant-job-workflow.test.js`).
- **`REQ-LOCK-4`: Domain-separated `sdlc-grant-exception-v1` grant with exact UTF-16 sorted `exceptionPaths` match.**
  - Failing-first test: (a) a normal `sdlc-grant-v2` grant does **not** satisfy the exception check; (b) a `sdlc-grant-exception-v1` grant does **not** satisfy `sdlc / grant-valid`'s `sdlc-grant-v2` check; (c) `exceptionPaths` superset or subset mismatch fails; (d) stale head, wrong PR, wrong repo, or expired grant fails; (e) exact matching valid `sdlc-grant-exception-v1` passes; (f) UTF-16 code-unit sort vectors (`"B.js" < "a.js"`, `"a-b.js" < "a_b.js"`, `"\u{1F600}.js" < "\u{FF00}.js"`) and NFD rejection match across signer, verifier, gate, and `bin/merge-pr.mjs`; (g) `exceptionPaths` >64 entries or >8 KiB fails closed; (h) `exception-grant-recheck.yml` tests cover non-PR issue comments, edited comment removing `sdlc-grant-exception-v1 `, skipping already-green/in-progress jobs, and concurrency group.
  - Proof format: Vitest output (`test/exception-grant.test.js`).
- **`REQ-LOCK-5`: Contract gate fails closed on >3,000 files or truncated file lists.**
  - Failing-first test: mock API returning 30 full pages (3,000 items) or `live.changed_files > files.length` fails closed in `runContractGate`.
  - Proof format: Vitest output (`test/ticket-scope-lock.test.js`).
- **`REQ-LOCK-6`: Renames, copies, deletions, mode-only changes, symlinks, and submodules (named refs, never `FETCH_HEAD`).**
  - Failing-first test (wired through `runContractGate`, not synthetic `diffEntries`): (a) renaming an exception file counts both paths; (b) missing `previous_filename` fails closed; (c) deleting or chmod-ing (`100644` ↔ `100755`) an exception file triggers `sdlc-grant-exception-v1`; (d) a **real symlink change** (mode `120000` added or modified in the PR commit) fetched via the named-ref command (`+BASE:refs/pr/base` and `+refs/pull/N/head:refs/pr/head`) produces a **non-empty** raw diff with `git rev-parse refs/pr/head == live.head.sha` and is **refused** (fails closed), and a submodule (`160000`) likewise fails closed; (e) in a shallow repo fetched with those two refspecs, the diff between named refs **must** equal the API file list (never empty as with `FETCH_HEAD`); (f) `refs/pr/head` mismatching `live.head.sha`, insufficient shallow depth, or empty raw diff while the API file list is non-empty all fail closed.
  - Proof format: Vitest output (`test/ticket-scope-lock.test.js`).
- **`REQ-LOCK-7`: Glob hardening, case-folding, and Unicode/NFC rejection.**
  - Failing-first test: `validateContractGlob` rejects `**`, `*`, `*.js`, `src/**/a.js`, non-NFC paths, bidi/zero-width chars, and `Relay/worker.js` case-conflicting with exception paths.
  - Proof format: Vitest output (`test/contract-format.test.js`).
- **`REQ-LOCK-8`: Relay fixed read-only routes + approval page red flags, exception diff, and XSS safety.**
  - Failing-first test: (a) `relay/private-page.mjs` serves `/protected-paths` and `/pulls/{n}/exception-diff?head=<sha>` and still rejects arbitrary `/contents/*` with 404; (b) `relay/contract-page.js` renders `[RED FLAG — sensitive path]` and `[NEEDS SECOND SIGNAL — gate/grant code]`, disables signing if `/protected-paths` fails, and renders hostile bidi/HTML strings strictly as text nodes (no XSS).
  - Proof format: `relay/private-page.acceptance.mjs` output exit 0.
- **`REQ-LOCK-9`: `sdlc prework` surfaces red flags and `"needs second signal"` markers.**
  - Failing-first test: `sdlc prework` output tags sensitive `allowed-files` with red-flag warnings and exception-set entries with `"needs second signal"`.
  - Proof format: Vitest output (`test/prework.test.js`).
- **`REQ-LOCK-10`: Unconditional force-push TOCTOU re-read and duplicate open-PR head check.**
  - Failing-first test: (a) mock API where PR `head.sha` changes between `GET /pulls/{n}` and `GET /pulls/{n}/files` fails closed (for both enrolled and non-enrolled PRs); (b) two open PRs sharing `headSha` fail closed during exception grant verification.
  - Proof format: Vitest output (`test/ticket-scope-lock.test.js`).
- **`REQ-LOCK-11`: Every existing and NEW file under `.github/workflows/**` (and `bin/merge-pr.mjs`) is exception code.**
  - Failing-first test: (a) adding a brand-new `.github/workflows/spoof-check.yml` triggers `sdlc-grant-exception-v1` and fails without it; (b) modifying `bin/merge-pr.mjs` triggers `sdlc-grant-exception-v1` and fails without it.
  - Proof format: Vitest output (`test/ticket-scope-lock.test.js`).
- **`REQ-LOCK-12`: Automated import-closure test over gate/grant/proof/CI entry points.**
  - Failing-first test: `test/exception-import-closure.test.js` fails if (a) any statically or dynamically imported local module (including `src/lib/coderabbit-tag.js`, `src/lib/coderabbit-tag.json`, and `src/lib/github.js`) falls outside `GATE_GRANT_EXCEPTION_PATHS`, or (b) any non-literal dynamic `import(...)` / `require(...)` appears outside the explicit `src/cli.js:119` S0 command allowlist.
  - Proof format: Vitest output (`test/exception-import-closure.test.js`).
- **`REQ-LOCK-13`: Non-enrolled PRs cannot change exception-set files without `sdlc-grant-exception-v1` (enforced via PR 122 `REQ-GV-11` in required `sdlc / grant-valid` + `bin/merge-pr.mjs`).**
  - Failing-first test: a non-enrolled PR (human non-`sdlc/` branch, Dependabot touching `package.json`/`package-lock.json`/`.github/workflows/**`, or release-please) editing `relay/worker.js` or `src/lib/contract-gate.js` fails **`sdlc / grant-valid`** (failure code `exception_grant_missing`, per PR 122 **`REQ-GV-11`**) and **`bin/merge-pr.mjs`** (and `contract-gate-not-enrolled` for visibility) with a message naming the exception paths and requiring `sdlc-grant-exception-v1` (or admin bypass), and passes once a valid `sdlc-grant-exception-v1` covers exact paths and head.
  - Proof format: Vitest output (`test/ticket-scope-lock.test.js`).

---

## (h) Impact on Active Work and Open PRs

- **JAM-373 (PR 122 — `grant-valid` waiting + already-granted display)**:
  - Touches `relay/**`, which is in `GATE_GRANT_EXCEPTION_PATHS` (requires admin patch or `sdlc-grant-exception-v1`).
  - PR 122 owns `REQ-GV-10` (invariant that `agent-sdlc-tools` has no `workflows` or `checks:write` permission), **`REQ-GV-11`** (`grant-valid` and `bin/merge-pr.mjs` verifying `sdlc-grant-exception-v1` with exact `exceptionPaths`, failure code `exception_grant_missing`), and the waiting/already-granted UI display.
- **Paused `protect-grant-surface` PR (`sdlc/JAM-360/protect-grant-surface`)**:
  - **Cancelled / superseded by JAM-374.** Its goal of expanding blocking `.sdlc/protected-paths` to protect `relay/**` and `grant-page-src/**` is directly replaced by `GATE_GRANT_EXCEPTION_PATHS` + `sdlc-grant-exception-v1`.
- **Open PRs**:
  - Existing open enrolled PRs touching only non-sensitive, non-exception files are unaffected.
  - Any open PR (enrolled or non-enrolled) touching any path in `GATE_GRANT_EXCEPTION_PATHS` falls under the exception rule once Step 1 lands.

---

## (i) Decisions (Approved by Patricia/James, 2026-12-22)

All five design decisions are **DECIDED** (no open decisions remain):

1. **Exception-set paths in contracts — DECIDED**: Exception-set files **MAY** be listed in a ticket contract, marked `"needs second signal"`, with the hard **`sdlc-grant-exception-v1`** check enforced by `contract-gate-enrolled` at PR time (upgraded from `sdlc-grant-v2` per MUST-3 Option (b)). *Rationale*: preserves James's approved option (4) while ensuring his signature explicitly acknowledges the exact exception paths touched at that head.
2. **Docs-only exemption in `contract-gate-enrolled` — DECIDED**: Enrolled docs-only PRs may skip `proofs-required`, **never** `scope`. *Rationale*: keeps rule (1) universal with zero exceptions to `allowed-files` enforcement.
3. **Contract approval expiry vs revocation — DECIDED**: Use the existing 24h expiry (`MAX_GRANT_LIFETIME_MS`) for v1. An explicit `sdlc-contract-revoke-v1` ledger revocation format is deferred to a **follow-up ticket** (created by the coordinator). *Rationale*: keeps v1 rollout small; note plainly that accidental contract approvals cannot be revoked inside the 24h window until that follow-up lands.
4. **Automatic recheck on grant comment — DECIDED**: A separate pinned workflow (`.github/workflows/exception-grant-recheck.yml`, `actions: write` + `pull-requests: read` only, no `LINEAR_READ_KEY`, no `checks: write`, no checkout; filtering both `comment.body` and `changes.body.from`) reruns failed `contract-gate-enrolled` / `contract-gate-not-enrolled` jobs when James posts/edits/deletes a `sdlc-grant-exception-v1` comment, while `contract-gate.yml` stays `pull_request_target`-only and `grant-valid.yml` stays aligned with PR 122 Option A. *Rationale*: avoids exposing `LINEAR_READ_KEY` to `issue_comment` and avoids widening `grant-valid.yml` with `actions: write`.
5. **Non-enrolled PR rule — DECIDED**: Keep `.sdlc/protected-paths` **blocking** in `sdlc ci gate` for non-enrolled PRs (Dependabot, release-please, human non-`sdlc/` PRs), **and** enforce `GATE_GRANT_EXCEPTION_PATHS` in required `sdlc / grant-valid` (`REQ-GV-11`, `exception_grant_missing`) and `bin/merge-pr.mjs` (plus `contract-gate-not-enrolled` for visibility) (MUST-4, MUST-R2-1 Option (b)). *Rationale*: non-enrolled PRs have no approved ticket contract, so they must not bypass either `.sdlc/protected-paths` or exception-set protection.
