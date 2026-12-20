#!/usr/bin/env bash
# Shared helpers for coderabbit-drip.sh and pr-ready.sh. Source, do not run.
# All state is derived from GitHub (PR comments, reviews, threads, checks); nothing is stored locally.
# Env: CR_NOW overrides "now" (epoch seconds) for tests.

CR_NOW="${CR_NOW:-$(date +%s)}"

CR_QUERY='query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){
 number state isDraft mergeable createdAt headRefOid baseRefName
 timelineItems(last:1,itemTypes:[HEAD_REF_FORCE_PUSHED_EVENT]){nodes{... on HeadRefForcePushedEvent{createdAt}}}
 commits(last:1){nodes{commit{oid committedDate statusCheckRollup{contexts(first:100){nodes{__typename
   ... on CheckRun{name status conclusion} ... on StatusContext{context state}}}}}}}
 reviewThreads(first:100){nodes{isResolved}}
 reviews(last:100){nodes{author{login} state commit{oid} submittedAt}}
 comments(last:100){nodes{author{login} body createdAt}}}}}'

# Reduces the GraphQL response to the facts both scripts need.
# jq args: --argjson now N --argjson required '[names]'
CR_JQ='
def cr: ((.author.login // "") | test("^coderabbitai(\\[bot\\])?$"));
def ts: fromdateiso8601;
.data.repository.pullRequest as $p
| $p.headRefOid as $head
| ($p.commits.nodes[0].commit) as $c
| ([($c.committedDate | ts)] + [$p.timelineItems.nodes[]? | .createdAt // empty | ts] | max) as $since
| [$p.comments.nodes[] | select((cr | not) and (.body | test("^\\s*@coderabbitai\\s+(full\\s+)?review"; "i"))) | (.createdAt | ts)] as $reqs
| [$p.reviews.nodes[] | select(cr and .commit.oid == $head and (.state != "PENDING") and (.state != "DISMISSED"))] as $revs
| ([$p.comments.nodes[] | select(cr)] | last) as $reply
| [$c.statusCheckRollup.contexts.nodes[]?
    | (if .__typename == "CheckRun"
        then {name: .name, status: (if .status != "COMPLETED" then "pending"
              elif (.conclusion | IN("SUCCESS", "SKIPPED", "NEUTRAL")) then "pass" else "fail" end)}
        else {name: .context, status: (if .state == "SUCCESS" then "pass"
              elif (.state | IN("PENDING", "EXPECTED")) then "pending" else "fail" end)} end)
    | select((.name | test("^(CodeRabbit|Mergify)"; "i") | not)
             and (($required | length) == 0 or (.name as $n | $required | index($n))))] as $checks
| {head: $head, number: $p.number, state: $p.state, isDraft: $p.isDraft, mergeable: $p.mergeable, createdAt: $p.createdAt,
   reviewedHead: ($revs | length > 0),
   changesRequested: (($revs | last | .state) == "CHANGES_REQUESTED"),
   lastRequest: ($reqs | max),
   firstRequestOnHead: ([$reqs[] | select(. >= $since)] | min),
   rateLimited: (($reply != null) and (($reply.body | test("Review limit reached|rate limited by coderabbit\\.ai")))),
   unresolved: ([$p.reviewThreads.nodes[] | select(.isResolved | not)] | length),
   checks: $checks, now: $now}'

# cr_state OWNER/REPO N -> JSON on stdout; non-zero on gh/jq failure.
cr_state() {
  local repo="$1" n="$2" raw base required
  raw=$(gh api graphql -f query="$CR_QUERY" -F owner="${repo%%/*}" -F name="${repo##*/}" -F number="$n") || return 1
  base=$(jq -r '.data.repository.pullRequest.baseRefName' <<<"$raw") || return 1
  required=$(gh api "repos/$repo/rules/branches/$base" \
    --jq '[.[] | select(.type == "required_status_checks") | .parameters.required_status_checks[].context]' 2>/dev/null) || required='[]'
  [ -n "$required" ] || required='[]'
  jq -c --argjson now "$CR_NOW" --argjson required "$required" "$CR_JQ" <<<"$raw"
}
