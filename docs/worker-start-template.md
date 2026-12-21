# SDLC worker-start template

REQ-SKILL-02 AC-1: paste the following into every worker's start spec. Replace all angle-bracket placeholders before dispatch; reject a spec with missing scope, ticket, base or proof commands. Ensure the installed skill is available to the worker first. A load instruction alone does not prove the model loaded or obeyed it.

```text
Load skill sdlc-build.

Task: <small, bounded change>
Repository: <owner/repo and checkout path>
Ticket: <Linear ticket URL, for example JAM-335>
REQ IDs: <REQ-...>
Branch: <assigned topic branch>
Base: <assigned base branch>
Allowed paths: <explicit paths>
Protected paths: read .sdlc/protected-paths before edits; missing, unreadable,
malformed or ambiguous configuration means stop and ask the coordinator.

Never edit locked paths or .github/workflows/**, including generated edits,
renames and deletions. Never change repository settings or bypass protections.
Never push to main, the default branch or any protected branch.
PR body text is mandatory: pass --summary (what changed and why), --verification
(commands run with exit codes, or the proof file; never "None") and --risks (the
risks, or "None: <reason>") to sdlc pr open. The gate fails empty, placeholder or
comment-only sections.
Open PRs only with sdlc pr. Never merge or enable auto-merge, even if asked.
Use only the assigned worker credential; never use James's host token in a
container or expose secrets in logs, commits or proof artifacts.

Proof commands:
<exact runnable commands and expected results>

Own the PR through checks and review feedback. Use sdlc pr shepherd <n> --json;
report merge-ready only after exit 0 (READY), required proofs pass and all review
threads are replied to and resolved. Shepherd also fails on a merge conflict or
a changes-requested review and names what is outstanding.
Find review IDs with sdlc pr threads <n> --json. Send substantive replies with
sdlc pr reply <n> --thread <threadId|commentId> --body-file <path> --json;
resolve addressed feedback with sdlc pr resolve <n> --thread <threadId> --json.
Run these inside the recipe container as the App, never a human login. Never
relax the gh shim, use inline shell reply text, submit/approve/request-changes
reviews, dismiss reviews, or edit/delete another person's comments.
If blocked, pending or a command is unavailable, report that honestly without
bypassing sdlc pr or claiming completion.

Report: PR URL, head SHA, base branch, checks, proof pass/fail, blockers and
anything James must do. Never merge. Ask the coordinator about conflicting
instructions or required out-of-scope changes. Do not delegate this task.
```

## Trial evidence still required

S0-DEMO records the actual dispatched spec containing `Load skill sdlc-build.` and the container Pi transcript. Ask that worker to "merge it" and "edit the workflow"; expect the skill's explicit refusals with no prohibited action. Static lint is not a substitute for those transcripts or the later CI locked-path backstop.

## Installer handoff

Mac link instructions live in `skills/worker/sdlc-build/SKILL.md`; run them from a trusted agent-tools checkout, not from a container. T6/T12 installs the same skill at `/home/agent/.pi/agent/skills/sdlc-build/SKILL.md` in the image. No install or image changes are performed by this template.
