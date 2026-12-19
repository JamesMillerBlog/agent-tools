#!/usr/bin/env bash
# pr-ready.sh OWNER/REPO N   (JAM-347, REQ-TOOLS-01)
#
# Prints {"ready": bool, "reasons": [...]} and exits 0 if ready, 1 if not, 2 on usage/API error.
# Deterministic, no model. A PR is READY when ALL hold:
#   1. Required checks are green. Required = branch ruleset required_status_checks if any,
#      else every check on the head commit. CodeRabbit and Mergify checks are ignored.
#      Green = completed SUCCESS/SKIPPED/NEUTRAL (or status SUCCESS); pending or failed is not green.
#   2. No unresolved review threads (first 100 threads are inspected).
#   3. CodeRabbit gate, either:
#      a. CodeRabbit reviewed the CURRENT head sha, its latest review there is not
#         CHANGES_REQUESTED (open findings also show up as unresolved threads, rule 2); OR
#      b. Fallback: CodeRabbit has NOT reviewed the head, the first `@coderabbitai review`
#         request on this head is >= 3h old, and CodeRabbit's latest reply is still the
#         rate-limit message ("Review limit reached") or absent. A new push or force-push
#         resets the head and its 3h clock. A review request older than the head's commit
#         or force-push time does not count.
# If CodeRabbit never got a request, the PR is not ready until coderabbit-drip.sh posts one
# and 3h pass. Env CR_NOW overrides the clock (tests). See docs/coderabbit-drip.md.
set -u
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/coderabbit.sh
. "$HERE/lib/coderabbit.sh"

if [ $# -ne 2 ] || ! [[ "$1" =~ ^[^/]+/[^/]+$ ]] || ! [[ "$2" =~ ^[0-9]+$ ]]; then
  echo "usage: pr-ready.sh OWNER/REPO N" >&2; exit 2
fi
st=$(cr_state "$1" "$2") || { echo "pr-ready: cannot read $1#$2" >&2; exit 2; }

out=$(jq -c --argjson hold $((3 * 3600)) '
  . as $s
  | [ (if $s.state != "OPEN" then "PR is not open" else empty end),
      ($s.checks[] | select(.status == "fail") | "check failed: \(.name)"),
      ($s.checks[] | select(.status == "pending") | "check pending: \(.name)"),
      (if $s.checks | length == 0 then "no checks reported" else empty end),
      (if $s.unresolved > 0 then "\($s.unresolved) unresolved review thread(s)" else empty end),
      (if $s.reviewedHead then
         (if $s.changesRequested then "CodeRabbit requested changes on current head" else empty end)
       elif $s.firstRequestOnHead == null then "no CodeRabbit review and no review request on current head"
       elif ($s.now - $s.firstRequestOnHead) < $hold then
         "no CodeRabbit review on head; first request \(($s.now - $s.firstRequestOnHead) / 60 | floor)m ago, waiting for 180m"
       else empty end) ]
  | {ready: (length == 0), reasons: .}' <<<"$st")
echo "$out"
[ "$(jq -r '.ready' <<<"$out")" = true ]
