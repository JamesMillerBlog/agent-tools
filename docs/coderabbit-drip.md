# CodeRabbit drip and readiness (JAM-347)

Covers REQ-TOOLS-01 layout (new `bin/` scripts). Deterministic shell, no model tokens per PR.
Decision (James): get CodeRabbit feedback where possible; if CodeRabbit cannot review, merge without it.

CodeRabbit's free OSS quota is about one review per hour. It replies "Review limit reached" when exhausted.

## `bin/coderabbit-drip.sh [--dry-run] [--repo OWNER/REPO]...`

Default repos: `JamesMillerBlog/agent-tools`, `JamesMillerBlog/blog`. Each run:

1. Lists open PRs; reads comments, reviews, threads and checks from GitHub only (nothing stored locally).
2. Keeps non-draft PRs with no CodeRabbit review on the current head sha.
3. Posts `@coderabbitai review` on the oldest of those (by PR creation time), one per run.
4. Throttle: if any open PR has a review request newer than 55 minutes, posts nothing. The quota is
   account-wide, so a recent request in either repo counts, not only the candidate's own.

One `drip:` line per decision. Always exits non-zero (1; 2 on bad usage) so an Orca precheck never starts
a model run. `--dry-run` prints `would-post` instead of commenting.

## `bin/pr-ready.sh OWNER/REPO N`

Prints `{"ready": bool, "reasons": [...]}`; exit 0 ready, 1 not ready, 2 usage or API error.

Ready means all of:

- Required checks green. Required = ruleset `required_status_checks` if any, else all checks on the head
  commit. CodeRabbit and Mergify checks are ignored. Pending or failed is not green.
- No unresolved review threads (first 100 inspected).
- CodeRabbit reviewed the current head with no change request (open findings are unresolved threads), OR
  it did not review the head, the first `@coderabbitai review` on this head is at least 3h old, and its
  latest reply is still the rate-limit message or absent. A push or force-push resets the head and the 3h clock.
  A PR that never got a request stays not-ready until the drip posts one and 3h pass.

## Hourly Orca automation

Runs `coderabbit-drip.sh` from the clean checkout `~/agent-tools-main` as an Orca `--precheck` (bot Keith,
hourly cron, results none). The precheck always exits non-zero, so no agent run starts; the side effect (the
comment) is the product. Notes: the precheck has a timeout (the script does about 2 API calls per open PR, well
inside it), and **Run now bypasses the precheck**, so Run now starts a real model run. Use the cron schedule only.

Tests: `test/coderabbit.test.js` (fake `gh` on PATH).
Requires `jq` and `gh` on PATH (host scripts; the pinned worker image has no `jq`, so the tests skip there and run in the `test` workflow).
