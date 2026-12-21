# Owner-commanded merge queue (JAM-358)

## Merge policy and head-unchanged guarantee

`.mergify.yml` is merge policy, not ordinary agent-editable configuration. It is
listed in `.sdlc/protected-paths`; only James/Patricia may approve and land this
admin patch. Workers must not edit it, grant themselves access, or merge.

The queue must preserve the original PR head-unchanged: no in-place rebase and no
merge of main into the PR head. A head-bound grant authorizes exactly that SHA.
`merge_queue.max_parallel_checks: 1` serializes speculative work; `batch_size: 1`
tests one PR against latest main, never a multi-PR batch. Distinct
`queue_conditions` and `merge_conditions` make this two-step CI, forcing a draft
batch PR on `mergify/merge-queue/` rather than checking in place. Current Mergify
computes in-place eligibility: `allow_inplace_checks` is deprecated and
`speculative_checks` is no longer a current key. Neither is set. No
`update_method`, `update_bot_account`, or merge-account impersonation is set.
Draft PRs for Batches must remain ON in Mergify dashboard policies (default).

Mergify checks the original head for admission, tests the combined candidate in
its draft, then squash-merges the original PR through GitHub's merge API, not a
fast-forward ref write and not a merge-batch push. GitHub refuses a moved head;
any author push requires fresh checks and a fresh head-bound grant. Never ask
Mergify to update/rebase/squash the head using its separate commands. This
configuration describes queue behavior, not a global prohibition on independently
authorized GitHub or Mergify branch-edit commands.

## Admission versus draft checks

| Repository | Original-head queue_conditions | Draft merge_conditions |
| --- | --- | --- |
| agent-tools | sdlc / gate; test; GitGuardian Security Checks; sdlc / grant-valid | test |
| blog | sdlc / gate; Dependency Audit; Secret Scan; GitGuardian Security Checks; sdlc / grant-valid | Dependency Audit; Secret Scan |

Both queues target `main`. All listed admission checks must succeed on the real
PR head, including its attestation and grant, before it can enter the queue.
Blog main's required check names were read from GitHub branch rules; it has no
required check named `test`. At blog baseline
`38687d606b476b793efc95df917a4f9d8c49a2bf`, `pr-security.yml` runs on every
`pull_request`, without path or draft filters, and names its jobs
`Dependency Audit` and `Secret Scan`. These jobs currently use job-level
`continue-on-error: true`: this existing audit-strength limitation is not changed
by this patch. The path-filtered `ci` job is deliberately not required by the
queue; it would stall documentation-only PRs. GitGuardian draft execution has
not been established; it remains mandatory on the original head only.

The bot draft cannot carry the original PR's signed attestation or head-bound
grant. In agent-tools it is expected to show **sdlc / gate and sdlc / grant-valid
red** (or absent, depending on workflow filtering). Blog already has a narrowly
scoped queue-bypass job that reports gate success only for same-repo Mergify-authored
drafts on the queue prefix; its grant-valid still cannot use the original grant.
These draft gate/grant failures are harmless to the draft's queue decision: only
the explicit draft merge_conditions gate it. Those failures would NOT be harmless
on the original PR, whose gate/grant must be green before admission and at merge.
Never issue an attestation or grant for the bot draft.

`branch_protection_injection_mode: none` prevents Mergify from injecting the
original-head gate/grant checks into the draft's merge conditions. GitHub rulesets
still enforce their required checks on the real PR at merge; this file changes
neither rulesets nor bypass permissions. **Operational prerequisite:** the current
reference says injection `none` requires a `merge_bot_account` able to satisfy
protections. This patch intentionally does not impersonate an account, because
merges must identify the Mergify app. James/Patricia must establish that the app
can merge under the installed rules and verify behavior live; if Mergify refuses
this combination, stop and resolve policy with them, never add bypasses or
silently weaken checks. Schema/key validation alone does not prove usability.

There is no auto-queue rule or `auto_merge_conditions`. Only an explicit
`@mergify queue` command from `JamesMillerBlog` admits a PR; `@mergify dequeue` is
restricted to the same owner. Matching green conditions alone does not queue it.

## Exact manual verification (owner only, after admin landing)

1. Create a throwaway PR with a harmless change. Let all original-head admission
   checks pass, attach a valid attestation and owner head-bound grant, and verify
   `sdlc / gate` and `sdlc / grant-valid` succeed for that exact head.
2. Record the **head SHA before and after** queueing: use
   `gh pr view NUMBER --repo OWNER/REPO --json headRefOid` before queueing, while
   the draft runs, and after merge. Save raw outputs, timestamps, and PR URLs.
   Do not delete the original branch until this evidence is collected.
3. As `JamesMillerBlog`, comment `@mergify queue`. Confirm a separate draft PR
   under `mergify/merge-queue/` exists, contains exactly this PR against latest
   main, and runs the documented draft checks. Record its branch, base SHA,
   check names/conclusions, and queue result. Confirm the original SHA is unchanged.
4. Record **rule-suite pass** on the original PR's merge commit, including all
   active rulesets, required-check results and bypass evidence. Record
   **merged by mergify app** from the PR's `merged_by.login` and associated app
   identity (`mergify[bot]`), plus squash merge commit SHA. Confirm **no bypass**
   was exercised for this merge; pre-existing app bypass configuration is not
   proof of actual bypass usage. A missing rule-suite result is not a pass.
5. Try an ungranted PR and a non-owner queue/dequeue command; they must not
   merge/admit/remove a PR. Have the owner dequeue the throwaway PR instead if
   any prerequisite fails. Stop on any head mutation, draft stall, config error,
   unexplained merge identity, or missing enforcement evidence; never bypass.

**Mergify Configuration Check NOT PROVEN until the admin lands .mergify.yml.**
The delivery PR contains patches, not an active root config. After landing,
record the actual `Mergify Configuration Check` / config-check check name,
conclusion, details URL and head SHA on a fresh PR. Record live verification
results separately; this document claims no successful merge or live check.

## Current references

Fetched 2026-12-21 (public documentation; no credentials):

- https://docs.mergify.com/configuration/file-format.md
- https://docs.mergify.com/merge-queue/rules.md
- https://docs.mergify.com/merge-queue/batches/ci.md
- https://docs.mergify.com/merge-queue/merge-strategies.md
- https://docs.mergify.com/commands/restrictions.md
- https://docs.mergify.com/commands/queue.md
- https://docs.mergify.com/mergify-configuration-schema.json

Offline tests use the checked-in documented key list and exact policy contracts,
not network access or a claim of full remote service validation. Frozen before
and after fixtures keep patch tests stable after admin landing. Same-push tests
also inspect actual landed files when present or explicitly requested.
