#!/usr/bin/env bash
# coderabbit-drip.sh [--dry-run] [--repo OWNER/REPO]...   (JAM-347, REQ-TOOLS-01)
#
# Deterministic CodeRabbit review drip. No model tokens. The free OSS quota is
# about one review per hour, so each run requests at most ONE review.
#
# Per run: list open non-draft PRs in each repo (default JamesMillerBlog/agent-tools
# and JamesMillerBlog/blog), keep those with no CodeRabbit review on the CURRENT head
# sha, and post `@coderabbitai review` on the OLDEST (by PR creation time).
# Throttle: if any open PR already has a review request newer than 55 minutes the run
# posts nothing (the quota is account-wide, so a recent request in either repo counts).
# Nothing waits on the result: pr-ready.sh treats CodeRabbit as informational. The drip only
# asks for a review when quota allows.
# State lives only in GitHub (comments, reviews, timestamps); nothing is recorded locally.
#
# Prints one `drip:` log line per decision. ALWAYS exits non-zero (1; 2 on bad usage)
# so an Orca precheck never starts a model run. --dry-run prints "would-post" instead
# of posting. Env CR_NOW overrides the clock (tests).
set -u
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/coderabbit.sh
. "$HERE/lib/coderabbit.sh"

WINDOW=$((55 * 60))
dry=0
repos=()
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) dry=1 ;;
    --repo) shift; [ $# -gt 0 ] || { echo "drip: usage: --repo needs a value" >&2; exit 2; }; repos+=("$1") ;;
    *) echo "drip: usage: coderabbit-drip.sh [--dry-run] [--repo OWNER/REPO]..." >&2; exit 2 ;;
  esac
  shift
done
[ ${#repos[@]} -gt 0 ] || repos=(JamesMillerBlog/agent-tools JamesMillerBlog/blog)

cands=""
throttled=""
for repo in "${repos[@]}"; do
  list=$(gh pr list -R "$repo" --state open --limit 100 --json number --jq '.[].number') || { echo "drip: $repo error listing PRs"; continue; }
  for n in $list; do
    st=$(cr_state "$repo" "$n") || { echo "drip: $repo#$n error reading state"; continue; }
    last=$(jq -r '.lastRequest // empty' <<<"$st")
    if [ -n "$last" ] && [ $((CR_NOW - last)) -lt "$WINDOW" ]; then
      throttled="$repo#$n"
      echo "drip: $repo#$n recent-request ($(((CR_NOW - last) / 60))m ago, window 55m)"
    fi
    if [ "$(jq -r '.isDraft' <<<"$st")" = true ]; then echo "drip: $repo#$n skip draft"; continue; fi
    if [ "$(jq -r '.reviewedHead' <<<"$st")" = true ]; then echo "drip: $repo#$n skip reviewed-current-head"; continue; fi
    echo "drip: $repo#$n candidate (no review on head $(jq -r '.head[0:7]' <<<"$st"))"
    cands="$cands$(jq -r '.createdAt' <<<"$st")	$repo	$n
"
  done
done

pick=$(printf '%s' "$cands" | sort | head -n 1)
if [ -z "$pick" ]; then
  echo "drip: none (no PR needs a CodeRabbit review)"
elif [ -n "$throttled" ]; then
  echo "drip: throttled (review request on $throttled within 55m); posting nothing"
else
  repo=$(cut -f2 <<<"$pick"); n=$(cut -f3 <<<"$pick")
  if [ "$dry" = 1 ]; then
    echo "drip: would-post $repo#$n '@coderabbitai review' (dry-run)"
  elif gh pr comment "$n" -R "$repo" --body '@coderabbitai review' >/dev/null; then
    echo "drip: posted $repo#$n '@coderabbitai review'"
  else
    echo "drip: error posting to $repo#$n"
  fi
fi
exit 1
