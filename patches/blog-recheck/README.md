# Blog requires-recheck — admin-only bundle (JAM-358)

No live workflow changes in this PR. James/Patricia applies this bundle only
after James decides whether the containment attestation should land.

## Reviewed inputs

- Agent-tools reusable workflow: `patches/cp5/requires-recheck.yml.txt`, already
  landed byte-for-byte as `.github/workflows/requires-recheck.yml` at immutable
  main ref `d7181b6378486fec1c7630c9ac7daaec1a300ae8`.
- Public blog main audited at `38687d606b476b793efc95df917a4f9d8c49a2bf`.
  No requires-recheck caller existed; its release tests assert landed workflow
  state, not patch application. Existing gate/grant jobs and pins stay intact.
- `requires-recheck.yml.txt` is a **caller**, not a copy of the reusable body.
  The reusable implementation stays in agent-tools. Caller permissions are
  exactly contents read, actions write, pull-requests read; no secrets inherit.
- Cadence: every 15 minutes and manual dispatch. One caller, one job, exact
  immutable ref. No push trigger is added to blog.

## Apply order (admin, not worker)

1. Review [evidence and limits](../../docs/containment-evidence.md), including
   [sanitized coordinator receipts](../../proofs/containment-receipts.md).
   James must explicitly decide to land the attestation. Because worker proof
   creation was safety-blocked, the **draft** is
   `docs/containment-proof.draft.json.txt`; Patricia must independently review it
   and write its exact contents to `proofs/containment.json` if authorized.
   Do not mistake the draft or fixture verification for the remote dependency
   being met. Confirm current main image.lock still matches; refresh evidence
   if the image changes. Recheck the date if landing on a later day.
2. On a clean, current blog admin branch, audit drift from the baseline above.
   `git apply --check /path/to/agent-tools/patches/blog-recheck/blog.patch`
   then `git apply /path/to/agent-tools/patches/blog-recheck/blog.patch`.
   Paths here are operator placeholders, not commands executed by this worker.
3. **Same admin push rule:** commit BOTH
   `.github/workflows/requires-recheck.yml` AND
   `scripts/release/requires-recheck.test.mjs` together. Do not land a workflow
   while leaving stale patch-applying tests. The new test reads the actual
   landed caller and detects duplicate callers; it never applies this patch.
   Exact text pins make review intentional when changing the caller later.
4. Run `node --test scripts/release/*.test.mjs` in the patched blog checkout.
   From an agent-tools checkout with dev dependencies installed, run
   `SDLC_BLOG_ROOT=/path/to/blog npx vitest run test/containment-evidence.test.js`.
   This parses actual landed YAML, runs the blog test, and exercises the real
   pinned reusable shell against stubbed API/query responses. Exact jq
   expressions are asserted statically; no live GitHub API or jq execution is
   claimed by the shell harness. Verify YAML with
   actionlint if installed. Do not claim an unavailable linter ran.
5. After authorized attestation landing, run
   `node bin/sdlc proof verify containment --json` in agent-tools. Exit **0**
   is required before expecting held consumer gates to rerun. Exit **1** means
   not met; inspect exact problems. The CLI reads the default branch, not local
   proof/draft. Raw GitHub caches may delay observations by about five minutes.
6. James/Patricia lands the blog admin push through their authorized route.
   Observe a scheduled/authorized dispatch run and an eligible held PR's gate
   rerun. Preserve actual run URLs/exits. No live dispatch, consumer unblocking
   or merge is claimed by this delivery.

## Recheck semantics and limits

The pinned reusable first verifies remote containment. If unmet, it exits
without reruns. It lists open PRs with `sdlc:requires` in their body, looks up
the latest `pull_request` run of workflow `sdlc` for each PR head, and invokes
`gh run rerun --failed` only when that latest run's conclusion is `failure`.
Success, cancelled, running and unmarked PRs stay untouched. Tests exercise
these boundaries, including an old failure behind a newer success and unmet
proof. This is narrow retry behavior, not grant-check automation or bypass.

Inherited limits: scan capped at 200 PRs; literal substring filter can match
non-marker prose; reusable checks out agent-tools default branch for its CLI
rather than pinning that checkout; run lookup/rerun is not an atomic head-race
barrier. This bundle does not change locked reusable code. Scheduled workflow
execution and required-check recovery remain live operator acceptance steps.

## Rollback (admin)

Remove the caller and its landed-state test together in one reviewed admin
push. Do not change other gate/grant workflows or remove required checks.
Held dependency gates remain fail-closed; rollback only removes automatic
retry. Never apply this patch twice or use it from consumer tests.
