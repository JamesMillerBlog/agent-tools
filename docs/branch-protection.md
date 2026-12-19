# Required checks on main and agent merges (JAM-348)

Applied 2026-12-19 by `gh api` (approved change). Admin bypass (`RepositoryRole` 5, `always`) is kept for James only. The `agent-sdlc-tools` App is not a bypass actor in any ruleset.

## Required checks

| Repo | Required (ruleset `agentic-sdlc`) |
| --- | --- |
| agent-tools (id 30002657, new; also deletion + non_fast_forward) | `sdlc / gate`, `test`, `GitGuardian Security Checks` |
| blog (id 29987160, 3 added; `standard` ruleset untouched) | `sdlc / gate`, `Dependency Audit`, `Secret Scan`, `GitGuardian Security Checks` |

Rule: require a check only if it runs on every PR. Never require `publish`, `Mergify Merge Queue` (neutral/skipped), `CodeRabbit` (skipped/neutral, rate-limited), `smoke (arm64)`.

Left optional because they are path-filtered or conditional and would block unrelated PRs forever:

- agent-tools `smoke (amd64)`: `image.yml` runs on PRs only for `image/**`, `bin/**`, `src/**`, `package.json`, the entrypoint and the workflow. To require it, remove that `paths:` filter (a workflow change, separate PR).
- blog `ci`, `shellcheck`, `Coverage (80% per changed file)`: `pr-checks.yml` is path-filtered. `e2e` and `deploy`: conditional on PR preview.

Name drift: matrix names (`smoke (amd64)`), reusable workflow names (`sdlc / gate` = caller job `sdlc` + called job `gate`) and the blog `release-bypass` job that takes the name `sdlc / gate` on release branches. Renaming any of these makes the required check pending forever; change the ruleset in the same step.

## Revert

```sh
gh api -X DELETE repos/JamesMillerBlog/agent-tools/rulesets/30002657
gh api -X PUT repos/JamesMillerBlog/blog/rulesets/29987160 --input /tmp/ruleset-blog-29987160-revert-body.json
```

The revert body is the pre-change ruleset (one required check, `sdlc / gate`), attached to item 37.

## Agent merges

Agents must act as the App, never as James. The admin bypass applies to any merge made with his login, including `gh api -X PUT .../pulls/N/merge`.

1. Never run `gh pr merge --admin`, and never merge with James's gh login.
2. A merge is allowed only after `bin/pr-ready.sh <owner/repo> <N>` exits 0 (JAM-347). Until it is on main, use `sdlc pr shepherd <N> --json` and require exit 0.
3. Target path: Mergify queue merge as `mergify[bot]`, which is not a bypass actor, so the required checks bind it. A Mergify queue config must exist first (none in either repo).
