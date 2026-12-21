# CodeRabbit drip and readiness (JAM-347)

Covers REQ-TOOLS-01 layout (new `bin/` scripts). Deterministic shell, no model tokens per PR.
Decision (James): get CodeRabbit feedback where possible; never wait for it. If it cannot review, merge without it.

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

Prints `{"ready": bool, "reasons": [...], "notes": [...]}`; exit 0 ready, 1 not ready, 2 usage or API error.

James's rule: never wait for CodeRabbit. Ready means all of:

- Required checks green. Required = ruleset `required_status_checks` if any, else all checks on the head
  commit. CodeRabbit and Mergify checks are ignored. Pending or failed is not green.
- No unresolved review threads (first 100 inspected). CodeRabbit findings are review threads, so open
  findings block through this rule only.
- Mergeable: no merge conflict (`CONFLICTING` blocks; `UNKNOWN`, still computing, blocks until it settles).

CodeRabbit state is informational: `notes` reports reviewed, rate-limited, requested or not requested, and is
never a blocker. `reasons` lists blockers only. The drip still asks for reviews when quota allows, but
nothing waits on the result.

## Hourly Orca automation

Runs `coderabbit-drip.sh` from the clean checkout `~/agent-tools-main` as an Orca `--precheck` (bot Keith,
hourly cron, results none). The precheck always exits non-zero, so no agent run starts; the side effect (the
comment) is the product. Notes: the precheck has a timeout (the script does about 2 API calls per open PR, well
inside it), and **Run now bypasses the precheck**, so Run now starts a real model run. Use the cron schedule only.

Tests: `test/coderabbit.test.js` (fake `gh` on PATH).
Requires `jq` and `gh` on PATH (host scripts; the pinned worker image has no `jq`, so the tests skip there and run in the `test` workflow).

## Automatic tag on PR open (JAM-362)

CodeRabbit skips bot-authored PRs ("Review skipped. Bot user detected. To trigger a single review, invoke the
`@coderabbitai review` command") until the owner is off the trial. `sdlc pr open` therefore posts one
`@coderabbitai review` comment as the app, in-process, after the PR exists and its body is written.

- Code: `src/lib/coderabbit-tag.js`; config: `src/lib/coderabbit-tag.json` (`enabled`, `repos` allowlist =
  `JamesMillerBlog/agent-tools` and `JamesMillerBlog/blog`, `comment`, `marker`). It sits under `src/` so the image ships it.
- Idempotent: the comment ends with a hidden marker (`<!-- sdlc:coderabbit-tag v1 -->`). Any existing comment
  holding the marker skips the post, so head pushes and reruns of `sdlc pr open` add nothing.
- Best effort: a failed list or post never fails the open. The JSON result gains `coderabbit`:
  `posted`, `exists` or `failed` (absent for repos outside the allowlist or when disabled).
- No workflow, no locked path touched. The gh shim still refuses writes; the comment goes through `sdlc` only.
- The comment text starts with the command, so the drip's request detection counts it as a review request
  (the drip will not double-request inside its 55 minute window).
- Whether CodeRabbit answers an app-authored comment is unproven until the first PR opened with this code;
  evidence is recorded in that PR (JAM-362).

Tests: `test/coderabbit-tag.test.js` (injected fake poster and fake fetch; no network).
