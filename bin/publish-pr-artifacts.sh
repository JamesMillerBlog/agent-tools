#!/usr/bin/env bash
# publish-pr-artifacts.sh PR_URL HEAD_SHA PROOF_DIR   (JAM-355, REQ-CI-04)
#
# Publishes the proofs `sdlc pr open --proof` uploaded (sdlc-proofs/<N>/) as ONE GitHub pull request
# artifact bound to the PR head commit: gh pr-artifact publish --commit <head>. Runs in CI (see
# patches/cp5/pr-artifacts.yml.txt), never in a container: the container cannot reach the Actions token.
#
# Untrusted input: file names and contents are PR author data. Names are checked against a strict
# pattern, nothing is executed or interpolated into a shell. HTML is never published; SVG/media are
# supported attachments only, never embedded HTML. Unsupported files (including signed JSON) stay
# referenced by the summary, not attached or dumped. Failures echo no file content.
# Exit: 0 published or nothing to publish, 1 publish failed, 2 usage/validation.
set -euo pipefail

if [ $# -ne 3 ]; then echo "usage: publish-pr-artifacts.sh PR_URL HEAD_SHA PROOF_DIR" >&2; exit 2; fi
url=$1; head=$2; dir=$3
[[ "$url" =~ ^https://github\.com/[A-Za-z0-9][A-Za-z0-9-]*/[A-Za-z0-9_.-]+/pull/[1-9][0-9]*$ ]] || { echo "invalid PR URL" >&2; exit 2; }
[[ "$head" =~ ^[0-9a-f]{40}([0-9a-f]{24})?$ ]] || { echo "HEAD_SHA must be a full commit id" >&2; exit 2; }
[ -d "$dir" ] || { echo "no proofs for this PR; nothing to publish"; exit 0; }

max_bytes=$((20 * 1024 * 1024))
report=$(mktemp)
intro=$(mktemp)
summaries=$(mktemp)
final=$(mktemp)
trap 'rm -f "$report" "$intro" "$summaries" "$final"' EXIT
attach=()
count=0
{
  printf '# SDLC proofs\n\nPublished from CI for commit `%s`.\n\n' "${head:0:12}"
} >"$intro"

summary_is_safe() {
  awk 'BEGIN { fenced = 0; bad = 0 }
    /^````/ { fenced = !fenced; next }
    fenced { next }
    /!\[/ { bad = 1 }
    /</ && $0 !~ /^<details>$/ && $0 !~ /^<\/details>$/ && $0 !~ /^<summary>[^<>]*<\/summary>$/ { bad = 1 }
    END { exit (bad || fenced) }' "$1"
}
# Fenced inlining for any text proof: the fence is longer than any run in normal files.
fence_text() { printf '## %s\n\n````text\n' "$1" >>"$report"; cat "$2" >>"$report"; printf '\n````\n\n' >>"$report"; }

shopt -s nullglob
for file in "$dir"/*; do
  [ -f "$file" ] && [ ! -L "$file" ] || continue
  name=$(basename "$file")
  [[ "$name" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || { echo "skipping unsafe proof name" >&2; continue; }
  size=$(wc -c <"$file")
  [ "$size" -gt 0 ] && [ "$size" -le "$max_bytes" ] || { echo "skipping proof outside 1 byte..20 MiB" >&2; continue; }
  count=$((count + 1))
  case "$(printf "%s" "$name" | tr A-Z a-z)" in
    summary-*.md)
      # Renderer-made summary: real Markdown at the top of the report. Outside fenced blocks only the
      # <details>, </details> and <summary>text</summary> lines are allowed; any other HTML, any
      # image, or an unclosed fence makes the file fenced like any other text proof.
      if summary_is_safe "$file"; then cat "$file" >>"$summaries"; printf '\n' >>"$summaries"
      else fence_text "$name" "$file"; fi ;;
    *.md|*.txt)
      fence_text "$name" "$file" ;;
    *.png|*.jpg|*.jpeg|*.gif|*.webp|*.svg)
      attach+=(--attach "$file")
      printf '## %s\n\n![%s](./%s)\n\n' "$name" "$name" "$name" >>"$report" ;;
    *.mp4|*.mov|*.webm)
      attach+=(--attach "$file")
      printf '## %s\n\n[%s](./%s)\n\n' "$name" "$name" "$name" >>"$report" ;;
    *.html|*.htm)
      echo "skipping active content (HTML is never published)" >&2; count=$((count - 1)) ;;
    *)
      echo "skipping unsupported attachment type; record references remain in summary" >&2
      count=$((count - 1)) ;;
  esac
done

if [ "$count" -eq 0 ]; then echo "no publishable proofs; nothing to publish"; exit 0; fi
cat "$intro" "$summaries" "$report" >"$final"
gh pr-artifact publish "$url" --name "sdlc-proofs" --body-file "$final" --commit "$head" "${attach[@]+"${attach[@]}"}" >/dev/null || { echo "gh pr-artifact publish failed" >&2; exit 1; }
echo "published $count proof(s) for ${head:0:12}"
