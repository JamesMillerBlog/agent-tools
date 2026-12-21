# Keith item 84 — blocked PR investigation (read-only)

## Result / boundary

PR 61 has a concrete blocker: two independently required failed `sdlc / gate` runs survive in GitHub's GraphQL rollup. `gh pr checks --required` collapses duplicate names and reports only a later success. This is not a stale grant-valid result.

PR 59 is **not explained by that same cause**: all required GraphQL contexts are successful. It still has an optional cancelled `publish` run and FAILURE aggregate rollup, but `isRequired=false` means cancellation alone does not prove why required-check enforcement reports BLOCKED. A shared root cause for both PRs, or an exact fix for PR 59, remains unproven. Do not report stale evaluation, app mismatch, or an out-of-date branch as established causes.

No reruns, dispatches, settings changes, check-run mutations or merges were performed during this investigation. Current API snapshots are not historical evidence that a PR was previously CLEAN.

## Reproducible read commands / observed output

These are read-only command equivalents of structured `gh_pr` / `gh_api` calls made in this session. Structured tools do not expose process exit codes; do not invent them. `/tmp/proof-shepherd.md` records actual shell commands and observed process exit codes separately.

```
gh pr view 59 -R JamesMillerBlog/agent-tools --json headRefOid,baseRefOid,mergeable,mergeStateStatus,statusCheckRollup
gh pr view 61 -R JamesMillerBlog/agent-tools --json headRefOid,baseRefOid,mergeable,mergeStateStatus,statusCheckRollup
gh pr checks 59 -R JamesMillerBlog/agent-tools --required
gh pr checks 61 -R JamesMillerBlog/agent-tools --required
gh api repos/JamesMillerBlog/agent-tools/rulesets/30002657
gh api repos/JamesMillerBlog/agent-tools/rules/branches/main
gh api 'repos/JamesMillerBlog/agent-tools/rulesets?includes_parents=true'
gh api repos/JamesMillerBlog/agent-tools/branches/main/protection
```

- PR 59 head `67f0285fb27e4bc60602c4d9be684144cea3788f`, PR 61 head `854aeed604c7687745abec85fd420986c7eae8cd`.
- Both: GraphQL `mergeable=MERGEABLE, mergeStateStatus=BLOCKED`; REST `mergeable=true, mergeable_state=blocked`.
- Both `gh pr checks --required` responses report four passing names. This is a lossy summary, not the full required-run evaluation.
- Only applicable ruleset returned (including parents): active `agentic-sdlc`, id `30002657`, include `refs/heads/main`, exclude `[]`; deletion, non-fast-forward and required-status-check rules. Strict/up-to-date policy is false. Required names: `sdlc / gate`, `test`, `GitGuardian Security Checks`, `sdlc / grant-valid`; only grant-valid is pinned, integration id `15368`.
- Legacy branch-protection endpoint returned HTTP 404 `Branch not protected`; that does not mean rulesets are absent. Effective rules endpoint above confirms them.
- Main currently `1b0f2a4dfa1debcec1129bf421e45d5b079c93c5`; cached PR base snapshots still `845a11d920ee7cb8b8c1b99687b0df4eea542fcc`. With strict policy false, behind-base status is not itself an evidenced required-check blocker.

### Full per-head runs, apps, suites and superseded attempts

```
gh api 'repos/JamesMillerBlog/agent-tools/commits/67f0285fb27e4bc60602c4d9be684144cea3788f/check-runs?filter=all&per_page=100'
gh api 'repos/JamesMillerBlog/agent-tools/commits/854aeed604c7687745abec85fd420986c7eae8cd/check-runs?filter=all&per_page=100'
gh api repos/JamesMillerBlog/agent-tools/commits/67f0285fb27e4bc60602c4d9be684144cea3788f/check-suites
gh api repos/JamesMillerBlog/agent-tools/commits/67f0285fb27e4bc60602c4d9be684144cea3788f/status
gh api repos/JamesMillerBlog/agent-tools/commits/854aeed604c7687745abec85fd420986c7eae8cd/statuses
```

Relevant rows observed:

| PR | check run | name | conclusion | suite | app |
|---|---:|---|---|---:|---:|
| 61 | 156415149041 | sdlc / gate | failure | 136969878469 | 15368 |
| 61 | 156415172539 | sdlc / gate | failure | 136969899013 | 15368 |
| 61 | 156417264082 | sdlc / gate | success | 136971610462 | 15368 |
| 61 | 156415262758 | sdlc / grant-valid | failure, superseded | 136969878469 | 15368 |
| 61 | 156541750785 | sdlc / grant-valid | success | 136969878469 | 15368 |
| 59 | 156413985202 | sdlc / gate | success | 136968941393 | 15368 |
| 59 | 156414011449 | sdlc / gate | failure, superseded | 136968962176 | 15368 |
| 59 | 156414669177 | sdlc / gate | success, rerun | 136968962176 | 15368 |
| 59 | 156417208125 | sdlc / gate | failure, superseded | 136971563725 | 15368 |
| 59 | 156417920712 | sdlc / gate | success, rerun | 136971563725 | 15368 |
| 59 | 156414550651 | sdlc / grant-valid | failure, superseded | 136968941393 | 15368 |
| 59 | 156541774241 | sdlc / grant-valid | success | 136968941393 | 15368 |
| 59 | 156413985940 | publish | cancelled | 136968941865 | 15368 |

All gate/test/grant-valid rows use GitHub Actions app `15368`; GitGuardian uses `46505`; CodeRabbit `347564`; Mergify `10562`. No app mismatch found. Grant-valid app exactly matches ruleset integration id. Later read-only snapshots observed additional successful grant-valid rows `156547289611` (59) and `156547267152` (61); these appeared while investigation was running, not due to this worker.

No legacy status contexts exist on either head. REST combined status on 59 reports `pending` with `statuses=[]`, which is not a hidden pending named status. An empty queued suite from app `80458` on 59 has zero check runs; no rule requiring that app was found. Do not count that empty suite as a proved required blocker.

### Authoritative distinction: GraphQL isRequired, not newest name

Query run with `gh api graphql -f query='query { repository(owner:"JamesMillerBlog",name:"agent-tools") { pullRequest(number:61) { mergeStateStatus statusCheckRollup { state contexts(first:100) { nodes { ... on CheckRun { databaseId name status conclusion isRequired(pullRequestNumber:61) checkSuite { databaseId app { databaseId slug } } } ... on StatusContext { context state } } } } } } }'`; same query for 59/58 with matching number in `isRequired`.

Observed 61: `state=FAILURE`; runs `156415149041` and `156415172539` both `conclusion=FAILURE, isRequired=true`, despite `156417264082` being `SUCCESS, isRequired=true`. These are separate check suites, not superseded attempts in one suite. Their workflow runs are `50690107964` and `50690115120`; later success is a different workflow run `50690758282`.

Observed 59: all three current gate rows, test, GitGuardian and latest grant-valid are `SUCCESS, isRequired=true`. Cancelled publish `156413985940` is `isRequired=false`; aggregate is nevertheless FAILURE. Superseded failed gate/grant runs from `filter=all` do not appear as active failed contexts. This disproves a blanket claim that every old same-name failure blocks forever.

Both synthetic merge commits have no check runs / null rollup: 59 `e6937b97780891d52f5846abad3c64ab1333a60c`, 61 `8cb19d4aa788de8a53ec5286f6bc8f321e359bc3`. No conflicting failed merge-ref check was found.

### Successful comparator: PR 58

```
gh api 'repos/JamesMillerBlog/agent-tools/commits/57fc3b4405e7d12933500d7ff495a63ca046e24e/check-runs?filter=all&per_page=100'
gh api 'repos/JamesMillerBlog/agent-tools/rulesets/rule-suites?ref=refs/heads/main&per_page=5'
gh api repos/JamesMillerBlog/agent-tools/rulesets/rule-suites/5976725158
```

58 head `57fc3b4405e7d12933500d7ff495a63ca046e24e`: active rollup SUCCESS, all three gate suites success; publish SKIPPED, not CANCELLED. Old failed grant-valid `156413019546` / `156413211142` are superseded by success `156541786549`. Historical merge at `2026-12-21T04:44:32Z`, commit `1b0f2a4dfa1debcec1129bf421e45d5b079c93c5`. Rule suite `5976725158` reports result `pass`, and specifically required_status_checks `pass`, not bypass. This provides a successful enforcement comparator, not a captured pre-merge `CLEAN` snapshot: merged PR now reports UNKNOWN, and no prior BLOCKED→CLEAN transition was recorded by this worker. Open PRs 60 and 62 also had actual required failed gate contexts; no currently CLEAN open comparator was found.

## Smallest fixes / further authorized evidence

- **61:** fix underlying gate cause if still present, then rerun the two original failed workflow runs/suites (not start a third successful run). Verify each required GraphQL gate context becomes success and GitHub changes to CLEAN. Rerunning existing runs is Actions write authority, not a ruleset/admin patch, and was not authorized/performed here. Source `self-gate.yml` triggers `opened`, `synchronize`, `reopened`, `edited` without concurrency; opening and body updates can create independent suites. A durable workflow trigger/concurrency/body publication design that does not strand earlier required suites needs a separately authorized admin patch to locked `.github/workflows/**`; mere cancellation is not presumed sufficient.
- **59:** no proven minimal fix yet. Smallest diagnostic mutation would be separately authorized rerun of original cancelled artifact workflow `50689743946`, without changing head/rules/grant, then re-read full rollup and mergeability. It can distinguish cancellation-related failure from remaining GitHub evaluation issues, but is **not** claimed as confirmed repair. Do not clear/disable rules or merge administratively. If still BLOCKED with a fully successful rollup, escalate to GitHub with these head/suite IDs and require UI/enforcement evidence rather than repeat stale-cache claims.
- CLI diagnostics should expose every required suite/run/app and GitHub merge-state separately; `gh pr checks`'s latest-name summary is insufficient. That is ordinary feature work, outside this no-code investigation.

External verification search was attempted but unavailable: search provider returned HTTP 402 `RESOURCE_EXHAUSTED`. Conclusions above rely on live repository API evidence, not unsourced general GitHub behavior.
