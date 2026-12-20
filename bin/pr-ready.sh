#!/usr/bin/env bash
# pr-ready.sh OWNER/REPO N   (JAM-347, REQ-TOOLS-01)
#
# Prints {"ready": bool, "reasons": [...], "notes": [...]}; exit 0 ready, 1 not ready, 2 usage/API error.
# Deterministic, no model. Never waits for CodeRabbit (James's rule). READY means ALL of:
#   1. Required checks green. Required = branch ruleset required_status_checks if any,
#      else every check on the head commit. CodeRabbit and Mergify checks are ignored.
#      Green = completed SUCCESS/SKIPPED/NEUTRAL (or status SUCCESS); pending or failed is not green.
#   2. No unresolved review threads (first 100 inspected). CodeRabbit findings on the head are
#      review threads, so open findings block here and nowhere else.
#   3. Mergeable: GitHub reports no merge conflict (CONFLICTING and still-computing UNKNOWN block).
# CodeRabbit state is informational only: `notes` says reviewed / rate-limited / requested / not
# requested, and is never a blocker. `reasons` holds only blockers.
# See docs/coderabbit-drip.md.
set -u
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/coderabbit.sh
. "$HERE/lib/coderabbit.sh"

if [ $# -ne 2 ] || ! [[ "$1" =~ ^[^/]+/[^/]+$ ]] || ! [[ "$2" =~ ^[0-9]+$ ]]; then
  echo "usage: pr-ready.sh OWNER/REPO N" >&2; exit 2
fi
# Container app token is file-backed; gh shim intentionally denies GraphQL.
# Node backend also avoids jq, which the pinned image does not install.
# Explicit backend selection supports isolated tests without mounting secrets.
if [ "${SDLC_PR_READY_BACKEND:-}" = app ] || [ -r /run/sdlc/token ]; then
  exec node "$HERE/lib/pr-ready-app.mjs" "$1" "$2"
fi
st=$(cr_state "$1" "$2") || { echo "pr-ready: cannot read $1#$2" >&2; exit 2; }

out=$(jq -c '
  . as $s
  | {ready: false,
     reasons: [ (if $s.state != "OPEN" then "PR is not open" else empty end),
      ($s.checks[] | select(.status == "fail") | "check failed: \(.name)"),
      ($s.checks[] | select(.status == "pending") | "check pending: \(.name)"),
      (if $s.checks | length == 0 then "no checks reported" else empty end),
      (if $s.unresolved > 0 then "\($s.unresolved) unresolved review thread(s)" else empty end),
      (if $s.mergeable == "CONFLICTING" then "merge conflict"
       elif $s.mergeable != "MERGEABLE" then "mergeability not known yet (\($s.mergeable))" else empty end) ],
     notes: [ (if $s.reviewedHead then
                 (if $s.changesRequested then "CodeRabbit reviewed head and requested changes" else "CodeRabbit reviewed current head" end)
               elif $s.rateLimited then "CodeRabbit rate-limited; not waiting"
               elif $s.lastRequest != null then "CodeRabbit review requested, not reviewed head; not waiting"
               else "CodeRabbit not requested on head; not waiting" end) ]}
  | .ready = (.reasons | length == 0)' <<<"$st")
echo "$out"
[ "$(jq -r '.ready' <<<"$out")" = true ]
