# Merge queue admin-bundle proof (JAM-358)

## Scope

Delivery contains only patches/merge-queue/ and test/ artifacts. Live .mergify.yml,
.sdlc/protected-paths, docs/merge-queue.md, workflows and repository settings were
not edited. No merge or owner command was performed. Host worker authored changes;
recipe-container app publication is the only permitted remote-write path.

## Tests first: actual executions

- `npx vitest run test/merge-queue.test.js` before fixtures/bundles: exit **1**;
  7 tests, 5 failed because required desired-state fixtures/admin bundles were absent.
- Same command after fixture and patch generation: exit **0**; 7 tests passed.
- Same focused command after final blog queue-bypass documentation correction:
  exit **0**; 7 tests passed. Final commit only changes documentation/patch text.
- `node /tmp/mq-generate.mjs`: exit **0**; generation verified every configured
  top-level, merge_queue and queue-rule key exists in fetched current JSON schema.
- `npm test`: exit **0**; 48 Vitest files passed, 1232 tests passed,
  118 expected failures, 2 skipped (1352 total), plus Node relay acceptance tests.
- `git diff --check`: exit **0**.
- Primary LSP diagnostics on test/merge-queue.test.js: 0 diagnostics.
- Session lens diagnostics: no issues in 13 dispatched files; Markdown server
  unavailable warnings do not establish Markdown semantic validation.

The focused tests perform YAML parsing with unique keys, documented-key contract
validation offline, owner-only queue/dequeue checks, exact original-head versus
draft check lists, one-PR squash serialization, no branch-update options, explicit
injection none, no automatic queueing, both protected-path additions, immutable
scratch patch application, exact desired-file comparison, and manual-proof docs.
Landed files are checked automatically when present; explicit landed flags fail
closed when files are missing. Patch tests use frozen baselines, never live main.

## Baselines and current documentation

- agent-tools main: 5e6d0bbcf621af37ad2ee9e88a0eedcda71b971c.
- blog main: 38687d606b476b793efc95df917a4f9d8c49a2bf.
- Direct public documentation/schema fetch: exit **0** on 2026-12-21.
  https://docs.mergify.com/configuration/file-format.md
  https://docs.mergify.com/merge-queue/rules.md
  https://docs.mergify.com/merge-queue/batches/ci.md
  https://docs.mergify.com/merge-queue/merge-strategies.md
  https://docs.mergify.com/commands/restrictions.md
  https://docs.mergify.com/mergify-configuration-schema.json
- Current max_parallel_checks replaces obsolete speculative_checks;
  allow_inplace_checks is deprecated/computed. Distinct phases force drafts.
- Read-only GitHub branch-rule inspection confirmed four agent-tools admission
  checks, five blog checks. Blog has no required test check. Its pr-security.yml
  triggers on all pull_request events without draft/path filters.

## Publication

- First `bin/push-from-container.sh` invocation: exit **0**; PR
  https://github.com/JamesMillerBlog/agent-tools/pull/78, initially head
  8f6595c5022d91cec032f2c73527df254dd59200. Publication uses recipe app identity.
- Initial checks: GitGuardian SUCCESS; artifact publish SUCCESS; tests/gate pending;
  grant-valid FAILURE (owner grant missing); Mergify Merge Queue NEUTRAL.
  No Mergify Configuration Check/config-check was reported.

## Unproven live behavior and risks

**Mergify Configuration Check NOT PROVEN until the admin lands .mergify.yml.**
This PR delivers inactive patches, so any absent config-check result is not proof.
Owner throwaway PR, unchanged head SHA, separate draft green checks, actual
Mergify app merge identity, all rule-suite passes and no bypass remain NOT PROVEN.

Current reference says injection none requires a capable merge_bot_account;
this policy does not impersonate an account. Admin must validate app/ruleset
compatibility before rollout, or stop without adding bypasses. Blog security
jobs already use continue-on-error true; unchanged limitation. GitGuardian on
drafts is unconfirmed and therefore required only on original-head admission.
Node used locally is v23.11.0, outside package's Node 22 engine range; successful
local commands do not replace supported-runtime CI evidence.
