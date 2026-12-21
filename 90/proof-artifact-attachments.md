# JAM-359: supported PR artifact attachments only

Head: 2fba51229066318b87223f6dc5c9e9934b5fe665. Base: main eca277cda433653868f028218bb609a4ea385df5.

## Why

Real PR 89 publish workflow failed twice because signed machine JSON was passed through gh-pr-artifact --attach, which supports media extensions only. This small trusted-base publisher fix must land before PR 89 can publish its existing summary table.

## Changes

Attach only png, jpg, jpeg, gif, webp, svg, mp4, mov, webm (case-insensitive). Existing Markdown/text handling and summary safety remain. Unsupported extensions, including machine JSON, are omitted without attachment, content dump, or failure; summary retains record references and digests. HTML remains excluded. SVG is passed as supported media attachment, not inline HTML. Upload transport and stale-upload deletion in src/commands/pr.js are unchanged.

## Real checks

- Tests first: npx --no-install vitest run test/publish-pr-artifacts.test.js — exit 1, expected RED before implementation.
- npx --no-install vitest run test/publish-pr-artifacts.test.js test/proof-summary-report.test.js — exit 0, 37 tests passed.
- npm test — exit 0: Node acceptance 7 passed; Vitest 54 files passed, 1452 passed, 73 expected failures, 2 skipped.
- bash -n bin/publish-pr-artifacts.sh — exit 0.
- git diff --check and staged diff check — exit 0.
- Primary LSP for changed test — zero errors.
- git diff main -- src/commands/pr.js src/lib/proof-summary.js — empty, exit 0; stale-upload deletion and summary renderer unchanged.

Only bin/publish-pr-artifacts.sh and its test changed. No protected live path, workflow, credential, policy or image pin changed. No merge performed. Only app-container sdlc pr open may publish this branch. Live Actions result is separate evidence; local unit fixtures do not prove the remote Artifacts feature.
