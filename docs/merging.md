# Merging PRs deterministically (JAM-358)

`bin/merge-pr.sh OWNER/REPO PR [--timeout SEC] [--interval SEC]` is the one way Patricia/James merge a PR. It runs
with the caller's own `gh` login (it never reads, passes or prints a token) and never bypasses a rule.

## What it does

1. Reads the PR over GraphQL: `state`, `isDraft`, `mergeable`, `mergeStateStatus`, head sha, base sha, and every
   check with `isRequired`, conclusion and app id. Refuses a draft/closed PR and a PR body without real
   **Summary**, **Verification** and **Risks** sections (empty or placeholder-only counts as missing).
2. If a grant-valid run on the head is not completed, waits for it (up to the timeout).
3. `mergeStateStatus` is `CLEAN`: `gh pr merge N --squash --match-head-commit <head>`. The head sha is pinned, so a
   push after the read fails the merge instead of merging new code. Prints `merged repo#N @ sha -> merge commit`.
4. Not `CLEAN`: only if the sole non-green required check is `sdlc / grant-valid` **and** a verified grant exists for
   the current head (grant line extracted from the PR comments, verified against `rules/grant-credential.json` on
   `main`), it dispatches the `grant-valid.yml` workflow once (`workflow_dispatch`, it takes no input and refreshes
   every open PR), then polls (default 300 s, `MERGE_PR_TIMEOUT` or `--timeout`) for a fresh successful run **and**
   `CLEAN`, and merges immediately. Head changed while waiting: abort.
5. Still not `CLEAN`: exit 1 and print the blockers: `mergeStateStatus`, each required check state, required
   contexts that never reported, and the newest rule-suite evaluation on `main` if readable.

Exit codes: 0 merged, 1 blocked or failed, 2 usage. It never passes admin, bypass or force flags (a guard refuses
any `gh` argument that looks like one), and never merges unless GraphQL says `CLEAN`. After a merge it reads the
newest rule-suite evaluation and warns loudly if GitHub recorded a bypass.

## Batch run order

Merge in order, one PR at a time. Each call re-reads the PR and, when the grant check is stale, re-dispatches
grant-valid right before merging, so check freshness cannot be the reason a merge is refused. Between PRs `main`
moves; the next call sees the new base and re-evaluates. Do not run two `merge-pr` calls at once.

```sh
for pr in 61 62 63; do bin/merge-pr.sh JamesMillerBlog/agent-tools "$pr" || break; done
```

## Evidence for the freshness hypothesis (test it during the next batch)

PRs 49 and 52 were `BLOCKED` with every required check successful. A REST merge by an admin was recorded as a
bypass with `Required status check "sdlc / grant-valid" is expected.` PRs 40 and 44 (same app 15368, same suite shape,
same failure-then-two-successes pattern) merged. The only difference found: 22 s and 55 s between the last
grant-valid success and the merge for 40/44, about 4 min 45 s for 49/52, with `main` moved twice since. The other
suspect is the in-progress run the refresh used to create (see below). `merge-pr` logs `freshness: last grant-valid
success <time> (<age>s ago); main commits since then: <n>` on every merge and dispatch: record those lines.

## Interaction with the completed-only patch

Once the patch below lands, an unchanged refresh writes no new check run. So `merge-pr` does not wait for a new check
run after it dispatches: the dispatched workflow run completing successfully is its freshness signal, then it needs
`CLEAN` with no grant-valid run pending. Consequence: with the patch, re-dispatching alone cannot refresh a stale
check, so it neither fixes nor tests the freshness hypothesis; if a PR is still `BLOCKED` after the dispatch, the
cause is elsewhere and `merge-pr` exits 1 with the reasons.

## Removing the in-progress window

`patches/mergefix/grant-valid-completed-only.patch` (agent-tools) and
`patches/mergefix/blog.grant-valid-completed-only.patch` (blog) change `bin/grant-valid.mjs` to compute the result
first and then write one already-completed run, and to skip the write when the newest run already says the same.
`bin/grant-valid.mjs` is protected: this is an admin patch for Patricia/James (`git apply patches/mergefix/...`).

## Admin recommendation (not code)

The ruleset's repository-admin `bypass_mode` is `always`, so a REST or UI merge by an admin silently bypasses
required checks. Change it to `pull_request` (bypass only through an explicit PR bypass request) or remove the
bypass actor. Changing it is an admin action for Patricia/James; this repo does not do it.
