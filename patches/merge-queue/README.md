# Merge queue admin delivery — JAM-358

**Admin-only merge policy. Apply agent-tools then blog. Never merge as a worker.**
This delivery PR changes only `patches/` and `test/`; it does not activate Mergify
or edit live protected paths. James/Patricia decide whether to land policy.

## Baselines and contents

- agent-tools main: `5e6d0bbcf621af37ad2ee9e88a0eedcda71b971c`.
- blog main: `38687d606b476b793efc95df917a4f9d8c49a2bf`, with queue-specific gate
  handling already landed. Required checks read from live branch rules:
  `sdlc / gate`, `Dependency Audit`, `Secret Scan`, `GitGuardian Security Checks`,
  `sdlc / grant-valid`. There is no required blog `test` check.
- Each patch adds `.mergify.yml`, adds its exact path to `.sdlc/protected-paths`,
  and adds `docs/merge-queue.md`. No workflow or ruleset edits.
- Current documented keys fetched 2026-12-21: `merge_queue.max_parallel_checks`
  replaces obsolete `speculative_checks`; in-place eligibility is computed, so
  deprecated `allow_inplace_checks` is omitted. Distinct queue/draft conditions
  force a batch draft. Frozen documented-key list records source URLs.

## Authorized admin application

Use clean admin checkouts. Carry this bundle and its tests into the same push as
policy activation; do not land a policy change and only fix its tests later.
The tests assert desired LANDED state using immutable before/after fixtures and,
when active, actual policy files. They never apply a patch to the live checkout
or to moving `origin/main`, so landing the policy cannot break patch tests.

1. In agent-tools, inspect `agent-tools.merge-queue.patch`, then run:

   ```sh
   git apply --check patches/merge-queue/agent-tools.merge-queue.patch
   git apply patches/merge-queue/agent-tools.merge-queue.patch
   SDLC_ASSERT_LANDED_MERGE_QUEUE=1 npx vitest run test/merge-queue.test.js
   ```

   Review all three policy changes and ship their tests in the same push.
   If main's protected-path list changed, rebase/regenerate the admin patch with
   review rather than dropping newer protections or applying with fuzz.
2. In blog, use the absolute delivery-bundle path:

   ```sh
   git apply --check /path/to/agent-tools/patches/merge-queue/blog.merge-queue.patch
   git apply /path/to/agent-tools/patches/merge-queue/blog.merge-queue.patch
   ```

   From the agent-tools test checkout, validate actual blog landed files too:

   ```sh
   SDLC_ASSERT_LANDED_MERGE_QUEUE=1 SDLC_BLOG_ROOT=/path/to/blog npx vitest run test/merge-queue.test.js
   ```

   Review and ship blog policy in its authorized admin push, after agent-tools.
3. Preserve all installed rulesets and require all original-head checks at merge.
   Dashboard **Draft PRs for Batches** must stay ON. Do not enable auto-queue.
4. Follow `docs/merge-queue.md` exactly using an owner-granted throwaway PR in each
   repo. Record unchanged head, separate draft checks, actual merge identity,
   rule-suite evidence and no bypass. No live merge test has been performed here.

## Proof boundaries and risks

**Mergify Configuration Check NOT PROVEN until the admin lands .mergify.yml.**
Patch-only PR checks cannot validate an inactive root config. Local tests parse
YAML offline, validate documented current key contracts and both patched outputs,
and verify `.mergify.yml` becomes protected in both repos. After admin landing,
record Mergify's actual config-check conclusion/details URL and fresh PR head.

`branch_protection_injection_mode: none` prevents gate/grant checks leaking into
the draft requirements. The current reference says `none` requires a capable
`merge_bot_account`; this bundle deliberately sets no impersonation account so
merges remain attributable to the Mergify app. App/ruleset compatibility remains
an admin live-validation prerequisite, not proven by local tests. Do not fix a
refusal by adding bypasses. Blog's existing security jobs use job-level
`continue-on-error: true`; the policy does not strengthen those workflows.
GitGuardian draft execution is unproven, so only original-head admission requires
it. Both facts require James/Patricia review before enabling production merges.

## Five-line rationale for Patricia

1. Merge policy is delivered as an admin patch and becomes worker-protected in both repos.
2. Original head retains its SHA and grant; only a separate one-PR queue draft is tested.
3. Original-head admission requires every repository-required check; draft checks exclude grants it cannot hold.
4. Only JamesMillerBlog may queue/dequeue; no automatic queueing, branch update, impersonation or worker merge.
5. Offline contracts pass separately from unproven live config/app/ruleset behavior; owner throwaway proof gates rollout.
