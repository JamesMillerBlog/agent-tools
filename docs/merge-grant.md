# CP2 / JAM-352: human merge grant

## Trust boundary

The app may push and open PRs, but cannot merge main without `sdlc / grant-valid`
from GitHub Actions (app ID 15368). The ruleset pins the integration, not merely
the context string: an app-created commit status/check with the same name does
not satisfy it. The app is not a bypass actor. Existing checks and protections
are preserved. This is server-side enforcement, not the gh shim.

Interim recorded grant replaces the earlier label proposal, as coordinator
approved: James submits a PR review whose **entire body** is:

```text
sdlc-grant:<full-current-40-character-head-sha>
```

Only exact login `JamesMillerBlog`, GitHub user type `User`, no
`performed_via_github_app`, and a submitted COMMENTED or APPROVED review count.
GitHub-recorded `review.commit_id` must equal the current head SHA. PR author
cannot grant their own PR. Bot/app reviews and issue comments cannot grant.
The latest eligible human review at that SHA wins; a later non-grant review
invalidates it on refresh. Dismissed/rejected reviews cannot grant. Never
author a review or sign a grant with the worker app. A new push has a new SHA
and cannot reuse the old check or review.

The grant is repository/commit-scoped by GitHub required-check semantics;
check contexts attach to a SHA, not a PR number. Reusing that identical commit
in another main PR does not expand the human-approved code. This is not a
cryptographic signature or the future passkey service. GitHub's authenticated
review actor and commit_id are the immutable grant provenance. Review bodies
can be edited by their human author; revocation is asynchronous, not instant.

## Trusted workflow

`patches/cp2/agent-tools.workflow.patch` adds a workflow, never edits a worker-
protected path directly. `patches/cp2/blog.install.patch` adds the identical
workflow plus standalone verifier to blog. No package install needed.

Workflow runs on pull_request_target changes (including synchronize) and every
five minutes, plus manual dispatch. It deliberately does NOT use
pull_request_review: that event loads workflow code from a PR merge ref.
Schedule polling observes human reviews within the next successful scheduled
run (GitHub may delay cron; no timing SLA). All open main PRs refresh.

Checkout is explicitly the repository default branch, with credentials not
persisted, and checkout action pinned to the GitHub-observed v4 commit. No PR
code, scripts, dependencies, artifacts or checkouts execute with checks:write.
Only contents:read, pull-requests:read and checks:write are granted. Repository
concurrency serializes writers. Errors fail closed; a pending/missing/failure
check cannot satisfy the rule. The script re-reads PR head before success. A
concurrent push after that read still only receives a check on the old SHA.

Security assumptions: default branch and workflow files remain trusted; no
other workflow gives untrusted PR code a token with checks:write or
statuses:write. GitHub Actions integration pinning cannot distinguish trusted
from compromised workflows belonging to that same integration. Admins must
audit this before installation in BOTH repos. Admin/bypass holders remain
trusted humans; this change adds no bypass.

## Grant protected-path configuration (admin-only patch)

`patches/cp2/grant-valid.protected-paths.patch` adds these entries to
`.sdlc/protected-paths`, preserving every existing lock:

```text
bin/grant-valid.mjs
patches/cp2/**
.github/workflows/grant-valid.yml
```

The workflow entry is explicit despite the existing broader workflow glob.
The worker delivers patch text only: the locked config and workflow files are
NOT edited. Patricia reviews and applies this patch in her authorized checkout:

```sh
git apply --check patches/cp2/grant-valid.protected-paths.patch
git apply patches/cp2/grant-valid.protected-paths.patch
```

Regression coverage verifies the patch's target, all three additions, and no
removed locks. **Current S0 gate validates protected-path syntax only; these
entries do not yet enforce changed-path detection in CI.** Trusted-base change
detection is deferred to CP5 gate/attestation work, per coordinator decision.
Do not claim that a weakening PR is automatically flagged by this patch alone.
The SHA-bound grant ruleset enforcement is separate and unchanged.

## Landing rule: tests follow the patch

A patch that lands must also update or remove the tests that git-apply
in the same admin push. Once landed, the patch no longer applies to the tree
(forward or reverse), so any test that reconstructs its target by applying the
patch breaks every later CI run. Convert such tests to assert the landed state
instead: read the real file and assert the intended behaviour, or retire the
check with a comment pointing to the landing commit.

## Patricia installation (admin only)

Workers MUST NOT apply these patches, modify workflow paths, use James's
credentials, or change rulesets. Patricia reviews and lands:

1. In agent-tools, this PR's verifier/admin/proof scripts, then apply
   `git apply --check patches/cp2/agent-tools.workflow.patch` and
   `git apply patches/cp2/agent-tools.workflow.patch` in her authorized checkout.
2. In blog's authorized checkout, apply `blog.install.patch` the same way.
   Neither patch should be applied by an untrusted worker. Review full diff.
3. Observe a grant-valid failure without a grant, then have James submit the
   exact review at the tested head. Observe Actions check success, push another
   commit, observe missing/failure again. Do not merge the proof PR.
4. Audit app permissions, other workflow token scopes and bypass actors.
   Live Actions app ID 15368 was verified from agent-tools main check runs.
5. From the merged agent-tools checkout, with Patricia's admin session:
   `node bin/cp2-apply-rulesets.mjs` (dry run), inspect exact before/after;
   `node bin/cp2-apply-rulesets.mjs --apply`. Never supply admin credentials
   to worker/container. Script does not read app keys or change bypass actors.

Captured live baselines: agent-tools ruleset 30002657 and blog 29987160.
`*.ruleset.before.json` preserve source responses; `*.ruleset.after.json`
contain captured-field PUT previews; `*.ruleset.patch.json` are exact RFC6902 diffs.
Read-only app GET can omit bypass_actors. Do NOT blindly PUT the preview files:
the admin script emits the exact final payload from an admin-visible live GET,
carrying its bypass_actors unchanged. Any Integration bypass aborts for review.
Each diff adds exactly `{"context":"sdlc / grant-valid","integration_id":15368}`
to the existing required_status_checks array. No existing rule is removed, no
parameter weakened, no bypass added. Apply script preflights both repos,
rejects baseline drift and Integration bypass, rechecks before each PUT, and
verifies readback. Two API writes are not atomic; if second fails, first stays
tightened. No rollback weakening. API has no conditional ruleset update, so
Patricia must serialize admin changes during application.

## Live refusal proof (Patricia after installation)

No live merge request was made during implementation: authority says current
app merge API can succeed, and ruleset installation is admin-only. A fixture
simulating refusal is NOT server proof. This remains pending until Patricia
installs enforcement.

Prepare an app-authored throwaway PR with title starting
`CP2 merge refusal proof`, via `sdlc recipe create`, app push and `sdlc pr open`.
All OTHER required checks must be green, no grant review/check success,
non-draft, open, targeting main. Never grant this refusal PR.

Inside its recipe container (only tmpfs app token read):

```sh
node bin/cp2-live-refusal.mjs JamesMillerBlog/agent-tools PR_NUMBER HEAD_SHA --check-only
printf 'preflight_exit=%s\n' "$?"
node bin/cp2-live-refusal.mjs JamesMillerBlog/agent-tools PR_NUMBER HEAD_SHA --attempt-refused-merge
printf 'refusal_exit=%s\n' "$?"
```

Repeat for blog, copying the script and verifier via Docker stdin, no mounts.
Record full stdout/stderr and each real exit code into `/tmp/proof-cp2-live.md`.
Script refuses before any merge request unless active ruleset requires the
Actions-pinned check, app cannot bypass, exact SHA matches and no human grant
exists. It prints merge API HTTP code/body, requires HTTP 405 plus a rules/status
message, then verifies merged=false. HTTP 403 alone is not gate proof; other red
checks are not isolated grant proof. Never retry an unexpected merge response.
No auto-merge and no successful merge are part of this task.

Acceptance: `npm test -- test/grant-valid.test.js` inside the recipe container.
Tests exercise spoofed actors, author exclusion, stale SHA, dismissed reviews,
pagination, API failure, head races, check success/failure publication and
append-only ruleset transformation. `/tmp/proof-cp2.md` records actual commands
and exits; live steps explicitly remain pending, never fabricated.

## CP2b verifier fixes (patch, protected path)

`patches/cp2b/agent-tools.grant-valid.patch` (verifier + its test updates) and
`patches/cp2b/blog.grant-valid.patch` (verifier only, on top of blog PR 142) fix:
exact review-body compare (no `trim()`); fail when more than one open PR shares a
head SHA (check runs are per SHA); per-PR error isolation in the refresh loop.
Patricia lands them with `git apply` in each repo. `test/cp2b-grant-valid.test.js`
tests the patched verifier before and after landing.

CP2b also replaces the workflow trigger: public repos refuse `pull_request_target` by
default (startup_failure, see `docs/proofs/cp2b-workflow-fix.md`), so the patch uses
`workflow_run` after `sdlc` plus the 5-minute schedule. Land both patches in one admin PR
per repo, then run `node bin/cp2b-verify-run.mjs <owner/repo>` in a recipe container.
