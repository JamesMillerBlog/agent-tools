# PR body sections

`sdlc / gate` (`sdlc ci gate`, check `pr-body`) fails a PR whose body lacks real text in
**Summary**, **Verification** and **Risks** (JAM-355). `sdlc pr open` and
`bin/push-from-container.sh` refuse to open without the same text. Both use
`src/lib/pr-body.js`, so what the CLI accepts is what the gate accepts.

## Rules

Headings may be any level and case, in any order, and `Risks and follow-up` counts as Risks.
A section ends at the next heading of the same or higher level. The `sdlc:pr` managed block,
HTML comments and fenced code are ignored. CRLF is fine.

| Section | Needs |
|---|---|
| Summary | at least 20 characters and 4 words of real sentences |
| Verification | at least 20 characters naming a command (`npm test`, inline code, a code block) or a proof file; never `None` |
| Risks | named risks (12+ characters), or `None: <reason>` with a reason of at least 3 words, e.g. `None: docs only change` |

Rejected: missing heading, empty or whitespace, comment-only, punctuation or bullets only,
placeholders (`TBD`, `TODO`, `N/A`, `...`, `WIP`, `xxx`, a lone `None`), and unedited template
prompt text. The error names the section and the problem.

## Opening a PR

```sh
sdlc pr open --ticket JAM-355 --reqs REQ-CI-05 \
  --summary 'Gate rejects empty PR body sections.' \
  --verification 'Ran `npm test`, exit 0; proof in /tmp/proof-bodygate.md' \
  --risks 'None: gate-only change, existing open PRs need their sections filled'
# or: --body-file body.md  (with ## Summary, ## Verification, ## Risks; flags win)
```

Rerunning `sdlc pr open` on a branch with an open PR rewrites its three sections, so it is
the fix for a PR the gate now rejects. Editing the PR body also re-runs the gate.

## Rollout

The gate runs from the pinned image (`gate.yml`, `image.lock`). Merging this code changes
nothing in CI until the image is rebuilt and the pin bumped: see `patches/bodygate/README.md`.
Branches cut before this merge lack the new flags in their checked-out `bin/sdlc`, so rebase
before using `push-from-container.sh`.
