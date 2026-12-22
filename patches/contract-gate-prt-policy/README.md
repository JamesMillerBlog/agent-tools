# Contract gate `startup_failure` — Actions event policy fix

No workflow file edit is required. The cause is a **repository/org Actions policy setting**.

## Root cause

`JamesMillerBlog/agent-tools` is a **public** repository (`private: false`).
Since 2026-12-02, GitHub Actions blocks `pull_request_target` on public repositories by default unless an Actions event policy explicitly allows it. Every run of `.github/workflows/contract-gate.yml` since install (`c23cbef`) — 41/41 runs — ended in `startup_failure` with 0 jobs created and 0 check runs, matching the exact same failure already documented for PR 38 in `docs/proofs/cp2b-workflow-fix.md`.

Ruled out:
- **YAML / expressions / permissions / action SHAs**: `contract-gate.yml` parses cleanly (YAML valid, no CRLF/tabs/BOM/non-ASCII); all `${{ ... }}` expressions are valid; `actions: read`, `contents: read`, `issues: read`, `pull-requests: read` are a subset of `proof-replay.yml`'s permissions; `actions/checkout@11d5960a...` and `actions/setup-node@49933ea5...` are identical to `gate.yml` and `proof-replay.yml`.
- **`proofs` environment branch policy**: `proofs` exists with `LINEAR_READ_KEY` and custom branch policy `main`. `proof-replay.yml` uses the exact same `environment: proofs` and runs normally (deploying to `proofs` on `ref: main`). Moreover, environment branch policy rejections fail after creating a job, never with a 0-job `startup_failure`.

## Setting change (admin, no workflow patch)

In GitHub:
1. Open **Settings > Actions > General > Actions policies** for `JamesMillerBlog/agent-tools` (or the owning account/org policy).
2. Add or update an **Actions event policy** to allow `pull_request_target` (scoped to `.github/workflows/contract-gate.yml` if policy scoping is available).
3. Keep `grant-valid.yml` and `proof-replay.yml` on `workflow_run` (do not broaden the exception).

Why a setting change instead of rewriting `contract-gate.yml` to `workflow_run`:
- `patches/proofs-activation-v3/grant-page-contract-check.patch` explicitly requires `wfRun.event === 'pull_request_target'`.
- `test/pr98-security-review.test.js` and `test/contract-gate-enrolment.test.js` assert `pull_request_target`.
- `docs/grant-valid-waiting-design.md:132` already designates `contract-gate.yml` as the narrow `pull_request_target` exception.

## Verification

Run the read-only check script before and after changing the setting:

```sh
node patches/contract-gate-prt-policy/check-contract-gate-policy.mjs JamesMillerBlog/agent-tools
```

- Before enabling the policy: exits `1` with `conclusion: "startup_failure"`, `jobsCount: 0`.
- After enabling the policy and triggering a PR event: exits `0` once the latest `pull_request_target` run creates job(s) and does not end in `startup_failure`.
