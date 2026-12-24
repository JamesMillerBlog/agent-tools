# Deterministic Planner/Builder Pipeline Design

- **Ticket:** [JAM-340](https://linear.app/james-miller-home-lab/issue/JAM-340)
- **Design PR:** [PR #141](https://github.com/JamesMillerBlog/agent-tools/pull/141) (`docs/pipeline-design.md`)
- **Contract Ledger Issue:** [#115](https://github.com/JamesMillerBlog/agent-tools/issues/115) (`rules/contract-grants.json` -> `ledgerIssue: 115`, public repo)
- **Baseline commit:** [`5fcbc85`](https://github.com/JamesMillerBlog/agent-tools/commit/5fcbc85) (`JamesMillerBlog/agent-tools` `origin/main`)
- **Authoring role:** Approved planner (`antigravity` / `gemini-neon` / `medium`)
- **Status:** Design document only (no implementation patches). All six design decisions (`OD-1`..`OD-6`) were finalized by James on 2026-12-23 (§8); build slices (`REQ-PIPE-B1`..`REQ-PIPE-B8`, §9) follow in order.
- **Related tickets & PRs:**
  - [JAM-381](https://linear.app/james-miller-home-lab/issue/JAM-381) / [PR #136](https://github.com/JamesMillerBlog/agent-tools/pull/136) — Antigravity CLI (`agy` 1.6.1) in container
  - [JAM-382](https://linear.app/james-miller-home-lab/issue/JAM-382) — `SDLC_GH_TOKEN` for `prework` and `start-agent`; `grant-valid` suite-attachment diagnosis
  - [JAM-384](https://linear.app/james-miller-home-lab/issue/JAM-384) — `sdlc / grant-valid` required-check lifecycle
  - [JAM-373](https://linear.app/james-miller-home-lab/issue/JAM-373) — Single-producer `bin/grant-valid.mjs`
  - [JAM-355](https://linear.app/james-miller-home-lab/issue/JAM-355) — Container Ed25519 attestation (`src/lib/attest.js`)
  - [JAM-359](https://linear.app/james-miller-home-lab/issue/JAM-359) — Contract gate enrolment (`src/lib/contract-binding.js`)
  - [JAM-349](https://linear.app/james-miller-home-lab/issue/JAM-349) & [JAM-358](https://linear.app/james-miller-home-lab/issue/JAM-358) — tmpfs credential boundaries (`bin/keith-auth-tmpfs.mjs`, `bin/keith-inject-credential.mjs`)
  - [JAM-335](https://linear.app/james-miller-home-lab/issue/JAM-335), [PR #135](https://github.com/JamesMillerBlog/agent-tools/pull/135), [PR #138](https://github.com/JamesMillerBlog/agent-tools/pull/138) — `grant-valid` blocked-PR evidence

---

## 1. Purpose, Scope, and Honest Limits

This document specifies a config-driven, deterministic SDLC pipeline for `JamesMillerBlog/agent-tools` and `JamesMillerBlog/blog`. Today, orchestration steps are partly driven by coordinator prompts, model choices are split across local config (`$XDG_CONFIG_HOME/sdlc/config.json`) and host/container conventions, and planner/builder separation is enforced socially rather than by code.

This design moves control flow out of prompts and into **one deterministic host script per ticket**, backed by **one versioned role configuration file** (`.sdlc/agents.json`) and **five code-enforced, fail-closed gates**.

### 1.1 Honest Limits

Model outputs are **not deterministic**: given identical inputs, an LLM's plan prose, code edits, or watcher diagnostics will vary across runs due to sampling, provider updates, and context sensitivity. What **is** deterministic is everything around the model:

- Which role runs in which step, with which harness, model, effort, and container placement.
- The exact inputs passed into each step and the exact schema-validated outputs required before advancing.
- The five hard gates that fail closed on missing records, unapproved planners, role collisions, unapproved contracts, or modified planner tests.
- The failure signals, retry cap, and hand-off sequence for the watcher/fix loop.
- The human authority boundaries (contract approval and head-bound passkey merge grant).

This design also does **not** prove:

- Independent provider-side model identity (a signed plan record attests to what the host launcher started per `.sdlc/agents.json`, not remote API weights).
- OS-level isolation during the pre-[JAM-381](https://linear.app/james-miller-home-lab/issue/JAM-381) interim when a host-side planner runs as the same OS user as the host signing key (§2.4, §5.1).
- Defense against a compromised host process running as the same OS user with Keychain access to `sdlc-attest-ca`, or against a repo admin editing `rules/attest-ca.pub` or `.sdlc/agents.json` on `main`.

### 1.2 Hard Boundaries (Out of Scope / Never Permitted)

- **Work-employer content and private notes stay out of this pipeline entirely** (never read or written by any pipeline step or container).
- **Non-public personal or work repositories are excluded** from this pipeline.
- **Public ledger hygiene:** Because `JamesMillerBlog/agent-tools` and ledger issue [#115](https://github.com/JamesMillerBlog/agent-tools/issues/115) are public, **no plan prose, no secrets, and no personal or work-employer details** may ever be written to `sdlc-plan-record-v1` comments; full plan text lives exclusively on the private Linear ticket.
- **Never run agents outside containers** on any workstation once containerization lands.
- **Agents publish only via `sdlc pr open`** as `agent-sdlc-tools[bot]` with a valid container attestation (`src/lib/attest.js`).
- **No script or agent ever merges a PR.** Merge is exclusively a human action by the repo owner after passkey grant.

---

## 2. Role Configuration (`.sdlc/agents.json`)

All agent roles are defined by configuration, never hardcoded in scripts, skills, or prompts.

### 2.1 File Location and Protection

- **Path:** `.sdlc/agents.json` in the target repository (`JamesMillerBlog/agent-tools`, replicated to `JamesMillerBlog/blog`).
- **Protection:** `.sdlc/**` is already listed in `.sdlc/protected-paths` and in `LOCKED` (`src/lib/contract-format.js`). Therefore `.sdlc/agents.json` is automatically versioned, code-reviewed, and admin-landed by a repo admin; no builder or planner PR can modify it. Each gate module is added to `.sdlc/protected-paths` and `LOCKED` in an admin-landed commit immediately after its final planned build slice lands (`src/lib/agents-config.js` after `REQ-PIPE-B2`; `bin/lib/start-agent.mjs` after `REQ-PIPE-B4`/`B4b`; `src/lib/plan-record.js` after `REQ-PIPE-B5`) so no subsequent builder PR can weaken the gate implementation.
- **Trusted-base reads:** Runtime and CI consumers always read `.sdlc/agents.json` from the trusted default-branch tip (`main` / `GITHUB_SHA`), never from an untrusted PR checkout.

### 2.2 Schema and Fixed Role Table

There is **one config row per role**. Every role maps to four mandatory fields: `harness`, `model`, `effort`, and `placement`.

- **Required roles (exact set of 5):** `planner`, `builder`, `watcher`, `fix-planner`, `fix-builder`. Per `OD-2`, there is **no** in-container `reviewer` role in the pipeline; review is covered by Neon-authored planner tests the builder cannot edit, the `allowed-files` check, and CodeRabbit as an optional second opinion (not a required step).
- **Placement rule:** `placement` is **always** `"container"` for every role. There is **no host option** and no exception once Antigravity runs inside containers ([JAM-381](https://linear.app/james-miller-home-lab/issue/JAM-381)). Any config specifying a non-container placement **fails closed**.
- **Fail-closed validation:** Unlike `src/lib/sdlc-config.js` (which falls back to defaults on missing or invalid JSON), `loadAgentsConfig()` has **zero default fallbacks**. A missing file, unreadable file, invalid JSON, duplicate JSON key (parsed via `contractJSON()`-equivalent strict token check), non-object root, partial config, unknown `harness`, unknown or unallowlisted `model`, unknown `role`, unknown `effort`, unknown JSON key, missing required role, duplicate allowlist/planner entries, empty `approvedPlanners`, out-of-bounds policy numbers, or non-`"container"` `placement` **fails closed** immediately with exit code `21`.
- **One-line model swap:** Because each role is a single object row in `.sdlc/agents.json`, swapping a model (within the allowlist) is a **one-line** config change reviewed and admin-landed to `main`.

```json
{
  "v": 1,
  "approvedPlanners": [
    { "harness": "antigravity", "model": "gemini-neon" }
  ],
  "allowedModels": {
    "antigravity": ["gemini-neon", "gemini-helium"],
    "pi": ["opencode/glm-5.3"]
  },
  "allowedEfforts": ["low", "medium", "high"],
  "policy": {
    "noProgressMinutes": 15,
    "fixRetryCap": 2
  },
  "roles": {
    "planner":     { "harness": "antigravity", "model": "gemini-neon",      "effort": "medium", "placement": "container" },
    "builder":     { "harness": "pi",          "model": "opencode/glm-5.3", "effort": "medium", "placement": "container" },
    "watcher":     { "harness": "antigravity", "model": "gemini-helium",    "effort": "medium", "placement": "container" },
    "fix-planner": { "harness": "antigravity", "model": "gemini-neon",      "effort": "medium", "placement": "container" },
    "fix-builder": { "harness": "antigravity", "model": "gemini-helium",    "effort": "medium", "placement": "container" }
  }
}
```

Validation invariants enforced by `src/lib/agents-config.js` (`loadAgentsConfig()`):

1. Strict JSON parsing that rejects malformed JSON, non-object roots, and duplicate JSON keys at any nesting level (reusing the `contractJSON()` strategy from `src/lib/contract-format.js`).
2. `v === 1` and exact top-level keys only (`v`, `approvedPlanners`, `allowedModels`, `allowedEfforts`, `policy`, `roles` — no `hold`, `override`, or `purpose` keys).
3. `roles` contains the exact set of 5 required role keys (`planner`, `builder`, `watcher`, `fix-planner`, `fix-builder` — no missing roles, no extra roles), and each role object has exact keys `harness`, `model`, `effort`, `placement`.
4. Every role's `placement === "container"`.
5. `approvedPlanners` is a non-empty array of unique `{ harness, model }` objects, each present in `allowedModels`; `allowedModels` arrays and `allowedEfforts` are non-empty arrays of unique non-empty strings.
6. Every role's `harness` is in `Object.keys(allowedModels)`, `model` is in `allowedModels[harness]`, and `effort` is in `allowedEfforts`.
7. `policy` has exact keys `noProgressMinutes` (safe integer `1..120`, decided default `15`) and `fixRetryCap` (safe integer `0..5`, decided default `2`).
8. `opencode-go` models are unconditionally rejected (preserving the existing hard rule from `src/lib/sdlc-config.js`).
9. `roles.planner` and `roles["fix-planner"]` must appear in `approvedPlanners` (Gate 1).
10. The planner role set `{ roles.planner, roles["fix-planner"] }` and the builder role set `{ roles.builder, roles["fix-builder"] }` MUST be completely disjoint in `(harness, model)` pairs: planner and builder are **never the same harness and model**, and no builder or fix-builder may share `(harness, model)` with either planner or fix-planner (Gate 2).

### 2.3 Relationship to `$XDG_CONFIG_HOME/sdlc/config.json`

Today, `src/lib/sdlc-config.js` loads `$XDG_CONFIG_HOME/sdlc/config.json` (which also stores GitHub App `app_id`, `installation_id`, and `allowed_repos` for `src/commands/token.js`). Under this design:

- Role selection (`harness`, `model`, `effort`, `placement`) moves exclusively to repo-tracked `.sdlc/agents.json` with **zero override ordering**: neither `$XDG_CONFIG_HOME/sdlc/config.json`, `SDLC_CONFIG`, `START_AGENT_HOST_MODEL_STATE`, nor CLI flags can override any role's harness, model, effort, or placement.
- `$XDG_CONFIG_HOME/sdlc/config.json` retains local machine metadata (`app_id`, `installation_id`, `allowed_repos`, computer names).
- `bin/lib/start-agent.mjs` continues to reject `--model`, `--agent`, and `--effort` CLI flags, and removes `--host-model-state` / `--target host` for pipeline roles immediately when [JAM-381](https://linear.app/james-miller-home-lab/issue/JAM-381) cuts over (no deprecation window, per `OD-6`).

### 2.4 Interim Reality and Cutover ([JAM-381](https://linear.app/james-miller-home-lab/issue/JAM-381))

- **Interim (today, before [JAM-381](https://linear.app/james-miller-home-lab/issue/JAM-381) lands):** Antigravity (`agy` 1.6.1, standalone Mach-O arm64 binary) runs on the macOS host in a **read-only handoff** workflow for planning (read-only snapshot folder, write only to `OUT/`, no git/gh/network). **Honest boundary note:** during this interim, a Mac-side planner executes as the same OS user as the host, so there is no OS-level isolation between the planner process and the host's Keychain (`sdlc-attest-ca`); containment during the interim relies on the read-only handoff convention rather than a container trust boundary. Builders already run contained (`pi` + `opencode/glm-5.3` inside `sdlc-computer`).
- **Cutover (once [JAM-381](https://linear.app/james-miller-home-lab/issue/JAM-381) lands):** The Linux `amd64` + `arm64` release of `agy` 1.6.1 (pinned by `sha256` per arch) is baked into the container image, its egress allowlist is confirmed by live probe, and its credential (`sdlc-antigravity-credential`) is injected into container `tmpfs`. At cutover:
  1. `.sdlc/agents.json` is admin-landed with `"placement": "container"` for all five roles (no host placement value is ever added to the schema).
  2. `bin/lib/start-agent.mjs` immediately removes `--target host` and host-placement field support for pipeline roles (`OD-6`) and requires `--role <role>` + a proven container target.
  3. The Mac read-only handoff directory workflow is retired.

---

## 3. Deterministic Per-Ticket Script Flow

One deterministic host script (`bin/sdlc-pipeline.mjs`, exposed as `sdlc pipeline run <TICKET> --repo <owner/repo> --computer <name>`) drives a ticket from intake to merge readiness. Per `OD-5`, each invocation names its target computer explicitly via `--computer <name>` with an atomic host lockfile per computer.

**Core invariant:** **the script decides** what runs next based on explicit state transitions and exit codes. Models only plan, build, or diagnose inside their own bounded step; no model invokes the next stage or mutates pipeline state directly.

```
[1. Pre-flight] -> [2. Planner (container)] -> [3. Prework & Contract Link]
                                                       |
                                            (human owner approves passkey)
                                                       v
[8. Human Merge] <- [7. Grant Link] <- [6. CI / Proofs / Review Threads] <- [5. sdlc pr open] <- [4. Host Proof-Context + Builder]
                                                |
                                      (failure signal)
                                                v
                                     [Watcher -> Fix-Planner -> Fix-Builder] (capped -> stop and ask)
```

### 3.1 Numbered Steps (Fixed Inputs, Outputs, and Exit Codes)

Every step is idempotent on re-entry: re-running `sdlc pipeline run JAM-n --repo <owner/repo> --computer <name>` acquires an atomic host lockfile per computer (`.sdlc-run/locks/<computer>.lock`, created with `O_CREAT | O_EXCL` / `wx` containing PID, ticket, and timestamp), reads persistent host checkpoint state (`.sdlc-run/<TICKET>/state.json`, written atomically via temp file + `fsync` + `rename`), inspects live GitHub/Linear/ledger state, and resumes at the exact first incomplete step.

| Step | Name | Executor | Fixed Inputs | Fixed Outputs | Success Exit | Non-Zero / Wait Exit Codes |
| --- | --- | --- | --- | --- | --- | --- |
| **1** | **Pre-flight & slot lock** | Host script | `ticket`, `repo`, `computer`, `SDLC_GH_TOKEN`, trusted-base `.sdlc/agents.json` | Validated role config; atomic per-computer host lockfile; verified container health & `/run/sdlc/proof-context.json` slot check (absent -> free; present for this same `(repo, ticket, contractHash)` with no live worker -> resumable; present for any other ticket/hash -> exit `40`); branch `sdlc/<TICKET>/<slug>` from `origin/main` | `0` (advance) | `2` usage; `21` config/planner invalid; `22` role separation fail; `40` container slot busy; `41` GitHub rate limit / API error |
| **2** | **Planner** | Container (`roles.planner`) via `bin/start-agent --role planner --target <computer> --repo <repo> --ticket <ticket> --spec-file <path> --item <n>` | Read-only repo snapshot + ticket brief + trusted-base `.sdlc/agents.json` (Gate 1 & Gate 2 enforced) | Container planner writes untracked local handoff artifacts (plan text + `## Proof contract` JSON) and tracked failing-first `planner tests` named `test/plan-<ticket>-*.test.{js,mjs}` (`OD-4`); the **host script** (using host-only Linear credentials — containers never receive Linear credentials or egress) updates the **private Linear ticket** description with the full plan text and `## Proof contract`, removes the untracked handoff artifacts from the worktree, validates schema/naming (Gate 3) and runs failing-first verification **inside the container** (never on the host), commits/pushes only `test/plan-<ticket>-*.test.{js,mjs}` to branch (`planCommitSha`), and signs/posts the minimal public **plan record** (`sdlc-plan-record-v1` — holding only ticket id, planner harness+model, `planSha256` of the Linear plan text, planner test file paths each with their `sha256` and git tree metadata, and `contractHash`; zero plan prose, zero secrets, zero personal or work-employer details) to ledger issue [#115](https://github.com/JamesMillerBlog/agent-tools/issues/115). Crash-idempotent: if `planCommitSha` already exists with valid outputs and no ledger record, mint/post the record without re-running the planner; if a valid plan record already exists on [#115](https://github.com/JamesMillerBlog/agent-tools/issues/115) for `(ticket, contractHash)`, skip Step 2. | `0` (advance) | `21` unapproved planner; `22` same harness+model; `23` missing plan text/contract/planner tests or invalid test naming; `1` worker crash |
| **3** | **Prework & contract link to owner** | Host script (`src/commands/prework.js`) | `ticket`, `repo`, `SDLC_GH_TOKEN`, Linear ticket description (plan text + `## Proof contract`), ledger issue [#115](https://github.com/JamesMillerBlog/agent-tools/issues/115) | Contract SHA-256 hash; approval URL `https://grant.jamesmiller.blog/?kind=contract#...` emitted to stdout/JSON for the coordinator to send to the human owner. If already approved for current hash, advances immediately. | `0` (already approved) | `10` waiting on human owner contract passkey approval; `23` contract schema/overlap invalid or missing Linear plan text/planner tests |
| **4** | **Host proof-context provisioning & Builder start** | Host script -> `bin/provision-proof-context.mjs` -> `bin/start-agent --role builder --target <computer> --repo <repo> --ticket <ticket> --spec-file <path> --item <n>` | `ticket`, `repo`, `computer`, pinned `(baseSha, planCommitSha, contractHash)`, `SDLC_GH_TOKEN`, Linear ticket plan text, approved contract, signed plan record | Gate 4 verified atomically against pinned SHAs (`start-agent` checks the signed plan record, approved planner, approved contract, Linear plan text hashing to `record.planSha256`, committed planner tests, and `planCommitSha` ancestry); host writes `/run/sdlc/proof-context.json` (tmpfs `0400`) if not already present for this exact `(repo, ticket, contractHash)`; builder starts in container on `sdlc/<TICKET>/<slug>` | `0` (builder exited clean) | `24` Gate 4 refusal (`start-agent refuses`); `40` proof-context occupied by another ticket; `1` builder non-zero exit (triggers Step 6 / Watcher) |
| **5** | **Proofs & `sdlc pr open`** | Container (`roles.builder`) | Clean worktree on `sdlc/<TICKET>/<slug>`, `/run/sdlc/proof-context.json`, `/run/sdlc/attest.key` + `attest.cert` | Local Gate 5 check in `sdlc pr` (`src/commands/pr.js`) verifies builder diff does not touch planner tests or protected paths; signed proof records (`sdlc proof run`), commit with `Ticket: JAM-n` trailer, PR opened/updated via `sdlc pr open` as `agent-sdlc-tools[bot]` with container attestation block and proof URLs | `0` (PR open, head SHA recorded) | `25` Gate 5 local refusal; `1` proof failure or `sdlc pr` refusal (triggers Watcher) |
| **6** | **CI checks, proofs, and review threads** | Host script | `prNumber`, `headSha`, `SDLC_GH_TOKEN` | Verified green `sdlc / gate`, `contract-gate-enrolled` (including Gate 5 plan-record & planner-test immutability CI check), `test`, proofs bound to contract hash, `sdlc / grant-valid` either absent/pending (normal pre-grant state per `bin/grant-valid.mjs`) or `completed/success` (never `completed/failure`), and zero unresolved human `review threads` authored by trusted repository maintainers (`authorAssociation` in `["OWNER", "MEMBER", "COLLABORATOR"]` and `author.__typename === "User"`, excluding bots such as `coderabbitai[bot]` and untrusted external commenters). Per `OD-2`, there is no in-container reviewer step; review is covered by Neon-authored planner tests the builder cannot edit, the `allowed-files` check, and CodeRabbit as an optional second opinion (not a required step). | `0` (all green, ready for grant) | Triggers Watcher/Fix loop (§4) on failure signals or unresolved trusted-maintainer review threads; `30` retry cap exhausted (`stop and ask` the human owner); `41` GitHub rate limit |
| **7** | **Grant link to owner** | Host script (`bin/grant-request.mjs`) | `repo`, `prNumber`, `headSha`, green check summary | Head-bound passkey merge-grant URL for the human owner (via the coordinator). If `sdlc / grant-valid` is already `completed/success` for `headSha` and `mergeStateStatus === "CLEAN"`, advances to Step 8. | `0` (grant verified & PR clean) | `11` waiting on human owner merge grant; `30` granted-but-`BLOCKED` anomaly -> stop and ask the human owner |
| **8** | **Merge (human-only)** | Human owner (GitHub UI / passkey) — **never the script** | `mergeStateStatus === "CLEAN"`, valid passkey grant | PR merged by the human owner. Script observes `merged === true`, releases the host lockfile, recycles/clears `/run/sdlc/proof-context.json` on the idle container, and exits `0`. | `0` (merged) | `12` ready to merge, awaiting human owner manual merge click |

### 3.2 Standardized Exit Code Table

| Exit Code | Meaning | Script / Caller Action |
| --- | --- | --- |
| `0` | Stage or full ticket pipeline succeeded | Advance or report completion |
| `1` | Unexpected runtime or worker error | Capture logs; hand to watcher if inside build/CI phase |
| `2` | Invalid CLI usage or malformed arguments | Abort immediately (no retry) |
| `10` | Waiting for human owner to approve contract (`prework`) | Post approval link to the human owner; re-run script after approval |
| `11` | Waiting for human owner to sign head-bound merge grant | Post grant link to the human owner; re-run script after grant |
| `12` | Granted and `CLEAN`, awaiting human owner to merge | Notify the human owner PR is ready to merge |
| `21` | Gate 1 refusal: unapproved planner or invalid `.sdlc/agents.json` | Fail closed; admin fix required |
| `22` | Gate 2 refusal: planner and builder (or fix-planner and fix-builder) share harness and model | Fail closed; admin config fix required |
| `23` | Gate 3 refusal: planner outputs incomplete, test paths violate `test/plan-<ticket>-*.test.{js,mjs}`, or contract invalid | Fail closed; re-run planner or escalate |
| `24` | Gate 4 refusal: `start-agent refuses` builder launch (missing/invalid plan record, Linear plan text hash mismatch, unapproved contract, or uncommitted planner tests) | Fail closed; do not launch builder |
| `25` | Gate 5 local refusal: builder diff touches planner tests or protected paths | Fail closed; block `sdlc pr` / trigger fix loop |
| `30` | Watcher/fix `retry cap` exhausted or unfixable defect | `stop and ask` the human owner (via the coordinator) with escalation bundle |
| `40` | Container slot busy (`/run/sdlc/proof-context.json` present for another ticket) | Queue or target a second proven computer |
| `41` | Upstream GitHub/Linear rate limit or outage after bounded backoff | Pause and re-run later; do not count against fix retry cap |

---

## 4. Watcher and Fix Loop

When Steps 4–6 fail, **the script decides** to invoke the watcher/fix loop rather than letting a builder thrash indefinitely.

### 4.1 Fixed Failure Signals

The host script evaluates four deterministic failure signals (no model is consulted to decide whether a failure occurred):

1. **`non-zero exit`:** Builder, `sdlc proof run`, or `sdlc pr open` exits with a non-zero exit code.
2. **Failing tests or proofs:** Any test suite failure or proof record with `result.status !== "PASS"`.
3. **`no progress` for `N` minutes:** No new git commit, no workspace file modification, and no structured step heartbeat for `policy.noProgressMinutes` (`N = 15`, per `OD-3`). The host script terminates the stalled worker process cleanly before handing off.
4. **`failed check`:** Any GitHub check run (`sdlc / gate`, `contract-gate-enrolled`, `test`, `sdlc / grant-valid`) reaches `completed/failure`, `completed/timed_out`, or `completed/cancelled` (an absent/pending `sdlc / grant-valid` check before human grant is normal per `bin/grant-valid.mjs` and is not a `failed check`).

### 4.2 Watcher Judgement and Hand-Off Chain

Each hand-off is a deterministic script step with fixed JSON inputs and schema-validated JSON outputs:

1. **Step W1 — Watcher (`roles.watcher`: `antigravity` / `gemini-helium` / `medium` / `container`):**
   - **Fixed input (`watcher-input.json`):** `{ ticket, repo, headSha, signal, exitCode, failingChecks, logTail, diffStat, retryCount, retryCap }`.
   - **Judgement on top of fixed signals:** The watcher inspects the failure bundle and emits `watcher-verdict.json` matching a strict enum:
     - `transient_infra`: e.g., flaky network/registry hiccup -> script retries the failed check/command (does not invoke fix-planner; separate transient cap of 1).
     - `fixable_code`: implementation bug, lint/type error, or unresolved human `review threads` authored by trusted repository maintainers (`authorAssociation` in `["OWNER", "MEMBER", "COLLABORATOR"]` and `author.__typename === "User"`, excluding bots such as `coderabbitai[bot]` and untrusted external commenters) -> script proceeds to **hand-off** to `fix-planner`.
     - `contract_or_test_defect`: planner test itself is wrong, contract scope is too narrow, or a protected path change is needed -> script **immediately stops** (exit `30`) and asks the human owner, because no fix loop may alter planner tests or the approved contract.
     - `escalate_human`: ambiguous or security-relevant failure -> script immediately exits `30`.
2. **Step W2 — Fix-Planner (`roles["fix-planner"]`: `antigravity` / `gemini-neon` / `medium` / `container`):**
   - **Fixed input:** `watcher-verdict.json` + failing logs + read-only repo state + approved contract `allowed-files`.
   - **Fixed output (`fix-plan.json`):** `{ rootCause, filesToTouch, steps, verificationCommand }`.
   - **Script guard:** The host script validates that every path in `fix-plan.json.filesToTouch` falls inside `contract["allowed-files"]` and does **not** touch any planner test file or protected path; otherwise it fails closed (`exit 30`).
3. **Step W3 — Fix-Builder (`roles["fix-builder"]`: `antigravity` / `gemini-helium` / `medium` / `container`):**
   - **Launcher:** Invoked via `bin/start-agent --role fix-builder --target <computer> --repo <repo> --ticket <ticket> --spec-file <path> --item <n>` (enforcing Gates 1, 2, and 4 identically to `--role builder`).
   - **Pre-launch persistence:** Before spawning `fix-builder`, the host script increments and atomically persists `retryCount` in `.sdlc-run/<TICKET>/state.json` (so a mid-step crash cannot reset the retry counter or cause an infinite loop).
   - **Fixed input:** `fix-plan.json` + container worktree + existing `/run/sdlc/proof-context.json`.
   - **Fixed output:** New commit on `sdlc/<TICKET>/<slug>` with `Ticket: JAM-n` trailer, fresh proofs (`sdlc proof run`), and updated PR via `sdlc pr open`.
   - **Script action:** Return to Step 6 (CI checks, proofs, and review threads). Because the head SHA changed, any prior merge grant is automatically voided.

### 4.3 Retry Cap and Escalation

- The `retry cap` (`policy.fixRetryCap = 2`, per `OD-3`) is tracked by the host script in persistent host state (`.sdlc-run/<TICKET>/state.json` outside the repo, never editable by any container) and incremented **before** each `fix-builder` launch.
- When `retryCount >= fixRetryCap` and a failure signal recurs, the script refuses further automated retries, writes a structured escalation summary (ticket, PR URL, failing checks, last watcher verdict, last fix plan), and exits `30` to **`stop and ask` the human owner (via the coordinator)**.

---

## 5. The Five Hard Gates (Code-Enforced, Fail Closed)

Every gate is enforced in code and designed to **fail closed** on any missing file, malformed JSON, invalid signature, network error, or policy violation.

### 5.1 Plan Record Design

The **plan record** is the cryptographic link between the approved planner, the private Linear plan text, the contract hash, and the committed planner tests.

- **Public vs. private split (`OD-1`):**
  - The **full plan text** lives exclusively on the **private Linear ticket** for James to read.
  - The signed `sdlc-plan-record-v1` comment on ledger issue [#115](https://github.com/JamesMillerBlog/agent-tools/issues/115) is **public** (`JamesMillerBlog/agent-tools` is a public repository). Therefore the public record holds **only**: ticket id (`ticket`), planner `harness` + `model`, `planSha256` (SHA-256 of the normalized Linear plan text), the `plannerTests` file paths each with their `sha256` (plus git tree `mode` and `blobSha` for Gate 5 verification), and `contractHash` — alongside the minimal cryptographic binding envelope (`v`, `kind`, `repo`, `baseSha`, `planCommitSha`, `createdAt`, `exp`, `sig`).
  - **Strictly forbidden in `sdlc-plan-record-v1`:** plan prose, summaries, Linear descriptions, secrets, container/host metadata, or any personal or work-employer details. `mintPlanRecord()` enforces a closed schema and rejects any unexpected key.

- **Schema (`sdlc-plan-record-v1`):**
  ```json
  {
    "v": 1,
    "kind": "plan-record",
    "repo": "JamesMillerBlog/agent-tools",
    "ticket": "JAM-390",
    "baseSha": "<40-hex origin/main SHA>",
    "planCommitSha": "<40-hex commit SHA containing committed planner tests>",
    "contractHash": "<64-hex SHA-256 from parseContract()>",
    "planner": {
      "harness": "antigravity",
      "model": "gemini-neon"
    },
    "planSha256": "<64-hex SHA-256 of canonicalized Linear plan text>",
    "plannerTests": [
      {
        "path": "test/plan-jam-390-gates.test.js",
        "mode": "100644",
        "sha256": "<64-hex file content SHA-256>",
        "blobSha": "<40-hex git blob SHA at planCommitSha>"
      }
    ],
    "createdAt": "2026-12-23T00:00:00.000Z",
    "exp": "2026-12-30T00:00:00.000Z",
    "sig": "<base64 Ed25519 signature>"
  }
  ```
- **Canonical Linear plan text hashing (`extractPlanText` & `planSha256`):** Both `mintPlanRecord()` and `start-agent` call a single helper `extractPlanText(ticketDescription)` that removes the `## Proof contract` heading and its first fenced JSON block, normalizes `\r\n`/`\r` to `\n`, strips trailing horizontal whitespace per line, and applies `.trim()`, then computes `hashPlanText(planText) = sha256(utf8(planText))`. Editing the plan prose on Linear changes `planSha256` and causes `start-agent` to fail closed until re-signed.
- **Where it is stored:** Posted by the host script (using `SDLC_GH_TOKEN`) as a domain-separated comment `sdlc-plan-record-v1 <base64url(canonicalJSON)>` on the repository's existing public contract ledger issue ([https://github.com/JamesMillerBlog/agent-tools/issues/115](https://github.com/JamesMillerBlog/agent-tools/issues/115), `rules/contract-grants.json` -> `ledgerIssue: 115`), alongside `sdlc-contract-grant-v1` comments. Storing only the signed minimal hash record on the ledger issue avoids touching `.sdlc/**` in PR diffs, keeps plan prose private on Linear, and reuses `contractAuthority()` (`src/lib/contract-authority.js`) in both host and CI.
- **Signed by whom & threat model (forgery and public disclosure):**
  - Signed on the **host** by the Ed25519 attestation CA private key in the Mac Keychain (`sdlc-attest-ca`, `src/lib/attest-host.js`), using a domain-separated payload `sdlc-plan-record-v1\n<canonicalContract(recordWithoutSig)>`. The verifier reads the public half from trusted-base `rules/attest-ca.pub` (`loadAnchor()` in `src/lib/attest.js`).
  - **Public disclosure threat model (`OD-1`):** Because `JamesMillerBlog/agent-tools` and issue [#115](https://github.com/JamesMillerBlog/agent-tools/issues/115) are public, any text written into a ledger comment is world-readable and permanently archived in GitHub history/mirrors. Keeping full plan prose on the private Linear ticket and restricting `sdlc-plan-record-v1` via a closed allowlisted schema (ticket id, planner harness+model, `planSha256`, public repo test file paths + hashes, `contractHash`, and cryptographic envelope) prevents accidental leakage of plan prose, secrets, personal notes, or work-employer content. The only public metadata exposed on [#115](https://github.com/JamesMillerBlog/agent-tools/issues/115) is the ticket ID (`JAM-n`), planner harness/model, hashes, and public repository test file paths (`test/plan-<ticket>-*.test.{js,mjs}`), which already appear in public commits and PRs.
  - **Cannot forge (post-[JAM-381](https://linear.app/james-miller-home-lab/issue/JAM-381)):** Any containerized builder, containerized planner, containerized watcher/fix worker, or external PR contributor — the CA private key never enters any container, and containers cannot write `.sdlc/agents.json` or `rules/attest-ca.pub`.
  - **Can forge / trust assumptions:** (a) Any compromised host process running as the same macOS user with Keychain access to `sdlc-attest-ca`; (b) during the pre-[JAM-381](https://linear.app/james-miller-home-lab/issue/JAM-381) interim, a Mac-side Antigravity planner runs as the same OS user as the host, so OS-level key isolation does not exist until [JAM-381](https://linear.app/james-miller-home-lab/issue/JAM-381) containerizes the planner; (c) anyone holding the `sdlc-attest-ca` private key; (d) a repo admin who modifies `rules/attest-ca.pub` or `.sdlc/agents.json` on `main`.
  - **What the signature attests:** It attests that the host launcher ran the configured planner role and hashed its Linear plan text and committed planner tests; it does not cryptographically prove remote LLM provider weights.
- **Expiry, replay, rollback, revocation, and clock skew:**
  - `createdAt` and `exp` must be strict canonical millisecond ISO-8601 UTC strings (`isStrictIso()` in `src/lib/contract-binding.js`). Maximum lifetime is 7 days (`exp - createdAt <= 7 * 86400 * 1000`). Clock-skew tolerance is 5 minutes (`createdAt <= now + 300_000` and `exp > now`).
  - **Replay:** Binding `(repo, ticket, baseSha, planCommitSha, contractHash, planSha256)` prevents replay across repositories, tickets, plans, or contracts.
  - **Rollback & revocation:** Each re-plan that changes planner tests MUST also update the Linear `## Proof contract` (or include a new requirement/check digest) so `contractHash` changes and the human owner re-approves; older plan records bound to the prior `contractHash` are automatically rejected. Deleting a ledger comment revokes an unapproved record; rotating `rules/attest-ca.pub` invalidates all prior CA signatures.
- **How `start-agent` and CI verify it (`verifyPlanRecord()` in `src/lib/plan-record.js`):**
  1. Read `rules/attest-ca.pub` and `.sdlc/agents.json` exclusively from the current trusted default-branch tip (`origin/main` on the host; `GITHUB_SHA` in CI `pull_request_target`) — never from `record.baseSha` or an untrusted PR checkout.
  2. Paginate all comments on the ledger issue via `contractAuthority()` (`src/lib/contract-authority.js`). Parse candidate `sdlc-plan-record-v1` comments with strict duplicate-key rejection (`contractJSON()`) and closed-schema validation, silently skipping comments whose Ed25519 signature fails verification against `rules/attest-ca.pub` (so untrusted public commenters on [#115](https://github.com/JamesMillerBlog/agent-tools/issues/115) cannot DoS the pipeline). Among cryptographically valid records matching `(repo, ticket, contractHash)`, require at least one and **fail closed** if multiple valid records disagree on `(baseSha, planCommitSha, planSha256, plannerTests)` (preventing rollback until superseded comments are deleted or `contractHash` is bumped).
  3. Verify `createdAt`/`exp` bounds with 5-minute clock-skew tolerance and 7-day maximum lifetime.
  4. Verify `(record.planner.harness, record.planner.model)` is in trusted-base `.sdlc/agents.json` `approvedPlanners` and `roles.planner.placement === "container"` (proving it was **made by an approved planner**).
  5. Verify `record.contractHash` equals the SHA-256 hash of the currently approved Linear contract (`parseContract()`), and verify `record.baseSha` is an ancestor of `record.planCommitSha` and `record.planCommitSha` is an ancestor of `headSha`.
  6. **Linear plan-text hash verification (host `start-agent`, `OD-1`):** `start-agent` fetches the private Linear ticket, canonicalizes its plan text, computes `sha256(planText)`, and verifies it equals `record.planSha256` (failing closed with exit `24` if missing or mismatched). *(CI `contract-gate-enrolled` has no Linear API credentials, so CI verifies the signed `planSha256` presence/format and all GitHub-verifiable invariants in steps 1–5 and 7, while `start-agent` enforces the live Linear plan-text hash match before any builder starts.)*
  7. Verify every file in `record.plannerTests` matches the `test/plan-<ticket>-*.test.{js,mjs}` naming rule (`OD-4`) and exists at `planCommitSha` (and in CI, at `headSha`) as a regular git file (`mode` `100644` or `100755`, never `120000` symlink or `160000` gitlink) with the exact recorded `blobSha` and content `sha256`.

### 5.2 Gate-by-Gate Specification

#### Gate 1 — Approved Planner List

- **Rule:** The plan step runs only with a planner harness and model present in the **approved planner list** (`approvedPlanners`) in `.sdlc/agents.json`, with `placement === "container"`. Any unknown harness, model, role, or placement fails closed.
- **Enforcing file and function:**
  - `src/lib/agents-config.js` -> `loadAgentsConfig(text)` and `assertApprovedPlanner(config, role)` (new module, replacing hardcoded placement tables in `src/lib/sdlc-config.js`).
  - Called by `bin/lib/start-agent.mjs` -> `main()` & `planWorkerStart()` before spawning any `planner` or `fix-planner` worker, by `bin/sdlc-pipeline.mjs` -> `runPlannerStep()`, and by `src/lib/contract-gate.js` -> `evaluateContractGate()` in CI.
- **Failure exit code:** `21` (refused: unapproved planner or invalid role config).
- **Failing-first proof command (for `REQ-PIPE-B1`):**
  ```sh
  node --test test/pipeline-gate-1-approved-planner.test.js
  ```
  *(Verifies that configuring `roles.planner` to `pi` + `opencode/glm-5.3`, an unknown harness, missing/invalid/duplicate-key JSON, or a non-container placement causes `loadAgentsConfig` / `bin/start-agent --role planner` to exit `21` and spawn zero processes.)*

#### Gate 2 — Planner/Builder Separation

- **Rule:** The planner role set `{ roles.planner, roles["fix-planner"] }` and the builder role set `{ roles.builder, roles["fix-builder"] }` MUST be completely disjoint in `(harness, model)` pairs: planner and builder are **never the same harness and model**, and no builder or fix-builder may share `(harness, model)` with either planner or fix-planner.
- **Enforcing file and function:**
  - `src/lib/agents-config.js` -> `validateRoleSeparation(config)` (invoked inside `loadAgentsConfig()`).
  - Enforced at launch time in `bin/lib/start-agent.mjs` -> `planWorkerStart()` and in CI config validation in `src/lib/contract-gate.js` -> `evaluateContractGate()`.
- **Failure exit code:** `22` (refused: planner and builder share harness and model).
- **Failing-first proof command (for `REQ-PIPE-B2`):**
  ```sh
  node --test test/pipeline-gate-2-role-separation.test.js
  ```
  *(Verifies that any `.sdlc/agents.json` where `{ roles.planner, roles["fix-planner"] }` and `{ roles.builder, roles["fix-builder"] }` overlap on any `(harness, model)` pair fails closed with exit code `22`.)*

#### Gate 3 — Planner Outputs (Plan, Ticket Contents, Planner Tests)

- **Rule:** The **planner writes the plan** (full plan text on the private Linear ticket), the Linear ticket contents (including a valid `## Proof contract` block), and the **planner tests** the builder must pass (named `test/plan-<ticket>-*.test.{js,mjs}` per `OD-4`). `sdlc prework` refuses to emit an approval link unless all three exist, pass schema and naming validation, the public plan record contains zero prose/secrets (only `planSha256` and allowlisted fields per `OD-1`), and the planner tests fail before the builder runs (failing-first check). The failing-first execution of planner-authored tests MUST run inside the target container (never on the macOS host), with no host Keychain or `sdlc-attest-ca` access; `validatePlannerOutputs()` accepts only a host-captured container execution exit result or invokes the container runner over `docker exec`.
- **Enforcing file and function:**
  - `src/lib/plan-record.js` -> `extractPlanText(ticketDescription)`, `hashPlanText(planText)`, `validatePlannerOutputs({ ticket, ticketDescription, plannerTestPaths, locked, containerFailingFirstResult })`, and `mintPlanRecord(...)` (new module).
  - Wired into `src/commands/prework.js` -> `run()` (extending the existing `parseContract()` check) and `bin/sdlc-pipeline.mjs` -> `runPlannerStep()`.
- **Failure exit code:** `23` (refused: missing Linear plan text, malformed contract block, invalid planner test path naming, or missing/empty/passing planner tests).
- **Failing-first proof command (for `REQ-PIPE-B3`):**
  ```sh
  node --test test/pipeline-gate-3-planner-outputs.test.js
  ```
  *(Verifies that `sdlc prework` fails closed with exit code `23` when any of the Linear plan text, Linear contract block, or container-executed failing-first `test/plan-<ticket>-*.test.{js,mjs}` planner tests is absent or invalid, verifies failing-first tests never run on the host, and verifies `mintPlanRecord()` emits only the minimal allowlisted fields with `planSha256` and zero plan prose.)*

#### Gate 4 — Builder Launch Refusal in `start-agent` (and CI Backstop)

- **Rule:** **`start-agent refuses`** to start any `builder` or `fix-builder` until all six conditions hold simultaneously:
  1. A cryptographically valid, non-expired **plan record** exists on the contract ledger ([#115](https://github.com/JamesMillerBlog/agent-tools/issues/115)) for `(repo, ticket, contractHash)` (with no conflicting valid records for the same key).
  2. The plan record was **made by an approved planner** (signature verified against current `origin/main` `rules/attest-ca.pub`, and `record.planner` is in current `origin/main` `.sdlc/agents.json` `approvedPlanners`).
  3. The private Linear ticket's plan text (`extractPlanText(ticketDescription)`) hashes to `record.planSha256` (`OD-1`).
  4. The contract is approved by the human owner (`requireApprovedContract()` in `src/lib/contract-authority.js`).
  5. Every file in `record.plannerTests` matches `test/plan-<ticket>-*.test.{js,mjs}` and is committed on the target branch at `planCommitSha` (ancestor of current head) as a regular file with matching `blobSha` and `sha256`.
  6. The launching role's `(harness, model)` from current `origin/main` `.sdlc/agents.json` is not equal to `(record.planner.harness, record.planner.model)` (preventing `planner == builder` bypass across config rotations).
- **Bypass defense (builder launched outside `start-agent`):** Because a host caller could invoke `orca orchestration worker-start` directly, `src/lib/contract-gate.js` -> `evaluateContractGate()` ALSO requires a valid signed `sdlc-plan-record-v1` (made by an approved planner) for every enrolled non-docs-only PR in CI. Thus a builder started outside `start-agent` cannot pass `contract-gate-enrolled`.
- **Enforcing file and function:**
  - `bin/start-agent` -> `bin/lib/start-agent.mjs` -> `main()` & `verifyBuilderPreconditions()` (new function added in `REQ-PIPE-B4`), calling `src/lib/contract-authority.js` -> `requireApprovedContract()` and `src/lib/plan-record.js` -> `verifyPlanRecord()` (with live Linear `planText` checked against `record.planSha256`).
  - CI backstop: `src/lib/contract-gate.js` -> `evaluateContractGate()` calling `src/lib/plan-record.js` -> `verifyPlanRecord()`.
- **Failure exit code:** `24` in `bin/start-agent` (refused: builder pre-conditions unmet); `1` in CI `contract-gate-enrolled`.
- **Failing-first proof command (for `REQ-PIPE-B4`):**
  ```sh
  node --test test/pipeline-gate-4-start-agent-refusal.test.js
  ```
  *(Verifies that `bin/start-agent --role builder` and `--role fix-builder` exit `24` with zero `worker-start` calls when (a) plan record is missing or conflicting, (b) plan record signature is tampered or expired, (c) planner is not in current `origin/main` `approvedPlanners`, (d) Linear plan text is missing or does not hash to `record.planSha256`, (e) contract is unapproved, (f) planner test file is uncommitted or modified, or (g) launching role `(harness, model)` equals `record.planner`.)*

#### Gate 5 — Planner Test Immutability (Builder Scope & CI Check)

- **Rule:** The builder **cannot edit the planner tests** (they are outside its `allowed-files`), and a **CI check** enforces it on every enrolled PR.
  1. **Contract-time exclusion:** `validateContract()` (`src/lib/contract-format.js`) rejects any `allowed-files` glob that overlaps a declared planner test path from the plan record (or any locked path in `.sdlc/protected-paths` / `LOCKED`). In addition to checking declared `planRecord.plannerTests`, `validateContract()` unconditionally rejects any `allowed-files` glob that can match `test/plan-*` (defense-in-depth alongside `OD-4`).
  2. **Scope-time reconciliation (avoiding `scopeContract()` deadlock):** Because planner tests are committed on the ticket branch at `planCommitSha` before the builder runs, they appear in GitHub's `/pulls/{n}/files` diff against `main`. Therefore `evaluateContractGate()` (`src/lib/contract-gate.js`) runs `verifyPlannerTestsUnchanged()` FIRST, and passes the verified planner-test path set to `scopeContract(loaded.contract, files, { verifiedPlannerTests })` (`src/lib/proof-contract.js`) so ONLY verified, byte-identical regular-file planner tests are exempted from `allowed-files`, while every other changed path (including any renamed, deleted, copied, symlinked, or modified planner test) fails closed.
  3. **CI check enforcement (tree/mode/hash/ancestry):** `.github/workflows/contract-gate.yml` (`contract-gate-enrolled` job, running `pull_request_target` from immutable `GITHUB_SHA` without checking out PR code) invokes `src/lib/contract-gate.js` -> `evaluateContractGate()`, which calls `src/lib/plan-record.js` -> `verifyPlannerTestsUnchanged()` to verify via GitHub API:
     - `planCommitSha` is an ancestor of `headSha` (`GET /repos/{repo}/compare/{planCommitSha}...{headSha}` has `status` in `["ahead", "identical"]`).
     - In the git tree at `headSha`, resolve each `planRecord.plannerTests` path by walking parent trees component-by-component (or checking `truncated === false` on `recursive=1`, failing closed if `truncated === true`) and verify regular-file git mode (`100644` or `100755`, rejecting `120000` symlinks and `160000` gitlinks), exact `blobSha`, and `sha256` of the blob fetched from `GET /repos/{repo}/git/blobs/{blobSha}`.
     - Verify that every path in `planRecord.plannerTests` is executed by the repo `test` workflow (covering both `.js` and `.mjs`) and/or bound by a `## Proof contract` check so no planner test can remain unexecuted.
  4. **Local pre-PR refusal:** `src/commands/pr.js` (`sdlc pr open`, before pushing/opening) and `src/commands/ci.js` (`sdlc ci`) check `changedPaths(cwd, env, planCommitSha, "HEAD")` (`src/lib/protected.js`) against `planRecord.plannerTests` and `matchProtected()` against `.sdlc/protected-paths`, failing closed with exit `25` if any planner test or protected path was touched by builder commits.
- **Enforcing file and function:**
  - `src/lib/plan-record.js` -> `verifyPlannerTestsUnchanged({ planRecord, headSha, files, api, repo })`
  - `src/lib/contract-gate.js` -> `evaluateContractGate()` (invoked by `.github/workflows/contract-gate.yml` `contract-gate-enrolled`)
  - `src/lib/proof-contract.js` -> `scopeContract()` & `src/lib/protected.js` -> `matchProtected()` / `changedPaths()`
  - `src/commands/pr.js` -> pre-open check (local exit `25`)
- **Failure exit code:** `1` in CI (`evaluateContractGate()` returns `{ ok: false, exitCode: 1 }`, failing `contract-gate-enrolled`); `25` in local pre-PR check (`sdlc pr open`).
- **Failing-first proof command (for `REQ-PIPE-B5`):**
  ```sh
  node --test test/pipeline-gate-5-planner-tests-immutable.test.js
  ```
  *(Verifies that modifying, deleting, renaming, replacing with a symlink, binary-editing, or rebasing away a planner test file — or hitting `truncated === true` on recursive tree lookup, leaving a `.mjs` planner test unexecuted, or adding any `test/plan-*` / planner test path to `allowed-files` — causes `evaluateContractGate()` to return `{ ok: false, exitCode: 1 }` and local `sdlc pr open` pre-check to exit `25`, while an untouched planner test committed at `planCommitSha` passes `scopeContract()`.)*

---

## 6. Credential Model per Harness and Light Skill

### 6.1 Credential Model (tmpfs Only, Own Egress, Keychain Re-Injection)

Every harness runs inside a container with the same strict boundary established by [JAM-349](https://linear.app/james-miller-home-lab/issue/JAM-349) (`bin/keith-auth-tmpfs.mjs`), [JAM-358](https://linear.app/james-miller-home-lab/issue/JAM-358) (`bin/keith-inject-credential.mjs` stdin-only injection pattern), and `bin/container-computer.mjs` / `src/commands/recipe.js` (Keychain-backed refresh):

- **Storage:** **tmpfs** only under `/run/sdlc/` (directory mode `0700`, credential files `0400`/`0600`, filesystem verified as `tmpfs` via `stat -f -c %T`). Never written to persistent container layers, bind mounts, workspace directories, or shell profiles (`bin/lib/computer-provider.mjs` strips legacy `OPENCODE_API_KEY` exports).
- **Injection:** Host-side **keychain** re-injection over `docker exec -i` stdin on container start/restart (never via CLI argv, env vars visible in `docker inspect`, or files on disk). Container restarts wipe `tmpfs`, requiring the host injector to re-inject.
- **Network:** Each harness gets **its own egress allowlist entry** on the container proxy/firewall, scoped strictly to that provider's API endpoints; unrelated harnesses cannot reach each other's endpoints.

| Harness | Binary / Version | Mac Keychain Item | Container `tmpfs` Path | Own `egress` Allowlist Entry |
| --- | --- | --- | --- | --- |
| `antigravity` | `agy` `1.6.1` (official Linux `amd64` + `arm64`, pinned by `sha256` per arch; [JAM-381](https://linear.app/james-miller-home-lab/issue/JAM-381)) | `sdlc-antigravity-credential` | `/run/sdlc/antigravity/credential` (`0400`, `agent:agent`) | Antigravity API endpoints confirmed by [JAM-381](https://linear.app/james-miller-home-lab/issue/JAM-381) live probe (drop telemetry endpoints if `agy` works without them) |
| `pi` (OpenCode / GLM) | `pi` in `sdlc-computer` image | `sdlc-opencode-api-key` | `/run/sdlc/opencode-api-key` (`0400`, read via `!cat /run/sdlc/opencode-api-key` in `bin/lib/computer-provider.mjs`) | `opencode.ai` (`/zen/v1`) |
| Container attestation & GitHub App | `sdlc` CLI | `sdlc-attest-ca` (stays on host only; never injected); GitHub App key stays on host | `/run/sdlc/attest.key` + `/run/sdlc/attest.cert` (`src/lib/attest-host.js`); short-lived installation token | `api.github.com` (app-scoped only; no personal PAT) |

### 6.2 Light Skill (`skills/shared/sdlc-pipeline/SKILL.md`)

A very light **skill** (registered in `skills/manifest.yaml` under coordinator/bot agent entries) exists solely to bridge human/bot chat to the deterministic script:

- **Only job:** run `bin/sdlc-pipeline.mjs <TICKET> --repo <owner/repo> --computer <name> --json`, parse the structured JSON output and exit code, and report the exact status or action link (contract approval URL on exit `10`, merge-grant URL on exit `11`, merge-ready notice on exit `12`, or escalation bundle on exit `30`) to the human owner (via the coordinator).
- **Explicit prohibitions:** The skill never selects or overrides models, never constructs `worker-start` commands directly, never edits `.sdlc/agents.json`, and never decides to skip or retry a failed gate.

---

## 7. Operational Constraints Designed Around

The script explicitly accommodates every live operational constraint of the current environment:

1. **One proof-context file per `sdlc-computer` container:** `bin/provision-proof-context.mjs` enforces `test ! -e /run/sdlc/proof-context.json`. Therefore a single computer runs **one builder ticket at a time**. Parallelism requires additional proven computers (currently on hold). Step 1 acquires an atomic host lockfile per computer (`OD-5`) and inspects `/run/sdlc/proof-context.json`, failing closed with exit code `40` if occupied by another ticket (while allowing idempotent resume for the same `(repo, ticket, contractHash)` when no worker PID is active).
2. **Per-ticket proof-context provisioning is a fixed HOST step:** The host script calls `provisionContractProofContext()` (`bin/provision-proof-context.mjs`) after verifying Gate 4 and before calling `bin/start-agent --role builder`. The container never reads Linear or mints its own proof context.
3. **Head-bound passkey grants:** `sdlc-grant-v2` binds to a single 40-hex `headSha`. Any fix-builder commit changes `headSha`, automatically invalidating any prior grant; Step 7 always generates a fresh grant link for the current `headSha`.
4. **Contract hash changes void proofs:** `bindRecordsToContract()` (`src/lib/contract-binding.js`) requires `record.contract.hash === loaded.hash` and matching `approvedAt`. If the Linear `## Proof contract` changes, all prior proofs are void, the plan record hash no longer matches, and the human owner must re-approve via `sdlc prework`.
5. **Authenticated `SDLC_GH_TOKEN` ([JAM-382](https://linear.app/james-miller-home-lab/issue/JAM-382)):** `prework`, `start-agent`, and the pipeline script all authenticate GitHub API reads with `SDLC_GH_TOKEN` (minted from the GitHub App on the host), avoiding unauthenticated 60 req/hr limits and personal PATs.
6. **GitHub API rate limits:** All polling loops in Step 6/7 inspect `X-RateLimit-Remaining` and `Retry-After`, apply exponential backoff with jitter (floor 30s, cap 300s), and exit `41` cleanly if budget is exhausted without consuming a fix retry.
7. **`sdlc / grant-valid` required-check lifecycle ([JAM-384](https://linear.app/james-miller-home-lab/issue/JAM-384), [JAM-373](https://linear.app/james-miller-home-lab/issue/JAM-373)):**
   - Per `bin/grant-valid.mjs` and `.github/workflows/grant-valid.yml` (`issue_comment`, `workflow_run`, `schedule`, `workflow_dispatch`; `cancel-in-progress: false`), the single producer treats an ungranted PR as a **no-op**: it intentionally creates **no** `in_progress` run so the required check remains absent/pending until the human owner posts a valid passkey grant. Once granted, `bin/grant-valid.mjs` POSTs a fresh `completed/success` check run for `headSha` (and retires any stranded legacy `in_progress` runs as `completed/neutral`).
   - As documented in the [PR #135](https://github.com/JamesMillerBlog/agent-tools/pull/135) / [PR #136](https://github.com/JamesMillerBlog/agent-tools/pull/136) / [PR #138](https://github.com/JamesMillerBlog/agent-tools/pull/138) investigation ([JAM-335](https://linear.app/james-miller-home-lab/issue/JAM-335), [JAM-382](https://linear.app/james-miller-home-lab/issue/JAM-382)), if a check run ever lands in a cancelled suite, GitHub can leave `mergeStateStatus=BLOCKED` even when all checks appear green. Step 6 treats an absent/pending `sdlc / grant-valid` check as normal pre-grant state (not a `failed check`), and Step 7 detects `grant-valid === success && mergeStateStatus === BLOCKED` as an infrastructure anomaly and exits `30` to alert the human owner instead of looping.

---

## 8. Decisions (James, 2026-12-23)

**Open decisions:** none. All six decisions below were finalized by James on 2026-12-23 on [JAM-340](https://linear.app/james-miller-home-lab/issue/JAM-340) (previously drafted with a planner **Recommendation** each); the table records each final choice and its concrete consequence in this design.

| ID | Topic | Decision (James, 2026-12-23) | Consequence |
| --- | --- | --- | --- |
| **OD-1** | Storage and privacy of the signed **plan record** and plan text | Signed `sdlc-plan-record-v1` comment on the public ledger issue [#115](https://github.com/JamesMillerBlog/agent-tools/issues/115) (`rules/contract-grants.json` -> `ledgerIssue: 115`), verified with `rules/attest-ca.pub`, **with a privacy split**: the full plan text lives exclusively on the private Linear ticket for James to read; the public ledger comment holds only ticket id, planner `harness`+`model`, `planSha256` of the Linear plan text, planner test file paths each with their `sha256` (and git tree metadata), and `contractHash` — no plan prose, no secrets, no personal or work-employer details. | `mintPlanRecord()` enforces a strict closed schema rejecting any prose or extra keys; `start-agent` fetches the private Linear plan text and verifies `sha256(planText) === record.planSha256` before starting any builder (exit `24` on mismatch); CI verifies the signed ledger record and planner-test immutability without Linear access; no `.sdlc/**` files are touched in PRs. |
| **OD-2** | In-container `reviewer` role and CodeRabbit | **No** in-container `reviewer` role in the pipeline. Review is covered by Neon-authored planner tests the builder cannot edit, the `allowed-files` check, and CodeRabbit as an optional second opinion (not a required step). *(Note: the earlier `REQ-PIPE-1` contract prose on [JAM-340](https://linear.app/james-miller-home-lab/issue/JAM-340) predates this 2026-12-23 `OD-2` decision; `OD-2` is authoritative for implementation.)* | `.sdlc/agents.json` defines the 5 roles (`planner`, `builder`, `watcher` on Helium medium, `fix-planner`, `fix-builder`) with no `reviewer` role; Step 6 verifies CI checks, proofs, and unresolved trusted-maintainer `review threads` without launching a reviewer container; CodeRabbit stays informational and never blocks Step 7 or merge. |
| **OD-3** | Default `no progress` timeout (`N`) and `retry cap` | `noProgressMinutes = 15`, `fixRetryCap = 2` in `.sdlc/agents.json` `policy`. | Stalled workers are terminated after 15 minutes of no progress and handed to the watcher; after 2 fix-builder retries the pipeline stops with exit `30` to ask the human owner; both thresholds are admin-tunable in `.sdlc/agents.json`. |
| **OD-4** | Naming convention for planner-authored test files | Fixed lowercase prefix `test/plan-<ticket>-*.test.{js,mjs}` plus explicit list in the signed plan record. | `validatePlannerOutputs()` (Gate 3) and `verifyPlanRecord()` (Gate 4/5) enforce `^test/plan-<ticket_lower>-[a-z0-9-]+\.test\.m?js$` on every planner test path while the signed plan record remains the cryptographic source of truth for `blobSha` and `sha256`. |
| **OD-5** | Multi-computer scheduling once the single-computer hold lifts | Explicit `--computer <name>` flag per invocation, with an atomic host lockfile per computer (`.sdlc-run/locks/<computer>.lock`). | `bin/sdlc-pipeline.mjs` requires `--computer <name>`, keeps scheduling deterministic with zero hidden pool state, and fails closed with exit `40` if that computer's `/run/sdlc/proof-context.json` slot is occupied by another ticket. |
| **OD-6** | Retirement timeline for host-placement fields in `$XDG_CONFIG_HOME/sdlc/config.json` (`src/lib/sdlc-config.js`) | Remove host-placement support for `bin/start-agent` pipeline roles immediately when [JAM-381](https://linear.app/james-miller-home-lab/issue/JAM-381) cuts over (no deprecation window). | Once [JAM-381](https://linear.app/james-miller-home-lab/issue/JAM-381) passes live container verification, `--target host` and `--host-model-state` are removed from `bin/lib/start-agent.mjs` immediately so no stale host fallback path can silently re-activate. |

---

## 9. Later Build Requirements (`REQ-PIPE-B1`..`REQ-PIPE-B8`)

Each build requirement below maps directly to an ordered build ticket (`B1`..`B8`) following this approved design. Every requirement includes a **failing-first** proof command that fails on baseline [`5fcbc85`](https://github.com/JamesMillerBlog/agent-tools/commit/5fcbc85) and passes only when implemented. The `test/pipeline-*.test.js` names below are logical placeholders until Linear ticket IDs are created for `B1`..`B8`; when each build ticket `JAM-n` is planned, Neon writes **only** `OD-4`-compliant planner test files (`test/plan-jam-<n>-<slug>.test.js`) and binds that exact command in the ticket's `## Proof contract` (no duplicate non-`OD-4` planner test file is created).

| ID | Requirement & Target Files | Failing-First Proof Command |
| --- | --- | --- |
| **REQ-PIPE-B1** | Implement `.sdlc/agents.json` fail-closed schema loader (strict duplicate-key rejection, zero default fallback, exact 5 roles `planner`, `builder`, `watcher`, `fix-planner`, `fix-builder` with no `reviewer` role per `OD-2`, `policy: { noProgressMinutes: 15, fixRetryCap: 2 }` per `OD-3`) and Gate 1 (`approved planner list`, container-only placement, fail closed on unknown harness/model/role/placement) in `src/lib/agents-config.js`, and admin-land `.sdlc/agents.json`. | `node --test test/pipeline-gate-1-approved-planner.test.js` |
| **REQ-PIPE-B2** | Implement Gate 2 (`validateRoleSeparation` ensuring `{ planner, fix-planner }` and `{ builder, fix-builder }` are completely disjoint in `(harness, model)` pairs) in `src/lib/agents-config.js`, wire into `bin/lib/start-agent.mjs` (`planWorkerStart`) and `src/lib/contract-gate.js` (`evaluateContractGate`, admin-landed), and protect `src/lib/agents-config.js` in `.sdlc/protected-paths`/`LOCKED` after B2 lands. | `node --test test/pipeline-gate-2-role-separation.test.js` |
| **REQ-PIPE-B3** | Implement `src/lib/plan-record.js` (`extractPlanText`, `hashPlanText`, `validatePlannerOutputs`, `mintPlanRecord`, `verifyPlanRecord` with closed public schema holding only ticket id, planner harness+model, `planSha256`, `test/plan-<ticket>-*.test.{js,mjs}` paths+hashes, `contractHash`, and envelope per `OD-1`/`OD-4`, current-tip CA/config reads, full ledger pagination, invalid-signature skip, conflicting-record fail-closed, `exp`, clock-skew, ancestry, and regular-file mode checks) and Gate 3 in `src/commands/prework.js` (`run`) requiring private Linear plan text, valid Linear `## Proof contract`, and container-executed failing-first planner tests before emitting a prework approval link. | `node --test test/pipeline-gate-3-planner-outputs.test.js` |
| **REQ-PIPE-B4** | Implement Gate 4 in `bin/lib/start-agent.mjs` (`main` & `verifyBuilderPreconditions`) plus CI backstop in `src/lib/contract-gate.js` (`evaluateContractGate`, admin-landed): `start-agent` accepts `--role` (covering `builder` and `fix-builder`), enforces `.sdlc/agents.json`, and refuses builder launch (exit `24`) unless the signed non-expired plan record exists on [#115](https://github.com/JamesMillerBlog/agent-tools/issues/115), is made by an approved planner, the Linear plan text hashes to `record.planSha256` (`OD-1`), the launching role's `(harness, model)` differs from `record.planner`, the contract is approved, and planner tests are committed with matching hashes; remove host-placement support immediately in cutover commit `B4b` at [JAM-381](https://linear.app/james-miller-home-lab/issue/JAM-381) cutover (`OD-6`) and protect `bin/lib/start-agent.mjs` in `.sdlc/protected-paths`/`LOCKED`. | `node --test test/pipeline-gate-4-start-agent-refusal.test.js` |
| **REQ-PIPE-B5** | Implement Gate 5 (`verifyPlannerTestsUnchanged` in `src/lib/plan-record.js` with component-wise tree/blob verification, fail-closed truncation, and `.js`/`.mjs` execution binding; overlap + unconditional `test/plan-*` rejection in `src/lib/contract-format.js` `validateContract`; verified-planner-test reconciliation in `src/lib/proof-contract.js` `scopeContract`; local refusal in `src/commands/pr.js`; CI enforcement in `src/lib/contract-gate.js` `evaluateContractGate` / `.github/workflows/contract-gate.yml`), then protect `src/lib/plan-record.js` in `.sdlc/protected-paths`/`LOCKED` after B5 lands. | `node --test test/pipeline-gate-5-planner-tests-immutable.test.js` |
| **REQ-PIPE-B6** | Implement the deterministic per-ticket script `bin/sdlc-pipeline.mjs` (Steps 1–8, explicit `--computer <name>` with atomic per-computer lockfile per `OD-5`, idempotent crash-safe resume, host-only Linear publish + container failing-first check in Step 2, host proof-context provisioning via `bin/provision-proof-context.mjs`, Step 6 CI/proofs/trusted-maintainer `review threads` gate with no in-container reviewer role and CodeRabbit non-required per `OD-2`, `SDLC_GH_TOKEN` rate-limit backoff, standardized exit codes `0`/`10`/`11`/`12`/`21`..`25`/`30`/`40`/`41`). | `node --test test/pipeline-script-flow.test.js` |
| **REQ-PIPE-B7** | Implement the watcher and fix loop in `bin/lib/pipeline-watcher.mjs` (fixed failure signals: `non-zero exit`, failing tests/proofs, `no progress` for `N = 15` minutes, `failed check`; watcher -> fix-planner -> fix-builder hand-off; pre-launch persisted `retry cap = 2` enforcement per `OD-3` exiting `30` to stop and ask the human owner). | `node --test test/pipeline-watcher-loop.test.js` |
| **REQ-PIPE-B8** | Add the light skill `skills/shared/sdlc-pipeline/SKILL.md` (registered in `skills/manifest.yaml`) that only invokes `bin/sdlc-pipeline.mjs` and reports structured status/links, plus `grant-valid` `BLOCKED`-anomaly detection in Step 7. | `node --test test/pipeline-skill-and-grant-check.test.js` |
