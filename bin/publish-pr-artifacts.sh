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

# Run gh pr-artifact publish and surface its own stdout/stderr on failure (never body content).
publish_artifact() {
  local label=$1; shift
  local out rc=0
  out=$(gh pr-artifact publish "$@" 2>&1) || rc=$?
  if [ "$rc" -ne 0 ]; then
    echo "gh pr-artifact publish failed for $label (exit $rc)" >&2
    if [ -n "$out" ]; then
      printf '%s\n' "$out" | head -c 4096 >&2
      printf '\n' >&2
    fi
    exit 1
  fi
}

# REQ-PROOF-8: machine records are rendered into ONE generated artifact per requirement by the
# trusted renderer (never from hand-written Markdown). Generation failure publishes nothing.
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
shopt -s nullglob
declared_media=" "
have_records=0
for rec in "$dir"/*.json; do [ -f "$rec" ] && [ ! -L "$rec" ] && have_records=1; done
if [ "$have_records" -eq 1 ]; then
  rendered=$(mktemp -d)
  trap 'rm -rf "$rendered"; rm -f "$report" "$intro" "$summaries" "$final"' EXIT
  repo=${url#https://github.com/}; repo=${repo%/pull/*}; number=${url##*/}
  node "$here/render-proof-artifacts.mjs" "$dir" "$rendered" "$repo" "$head" "$number" || exit 1
  while IFS=$'\t' read -r file name media; do
    [ -n "$file" ] || continue
    layout_attach=()
    IFS=, read -r -a names <<<"$media"
    for m in "${names[@]+"${names[@]}"}"; do layout_attach+=(--attach "$dir/$m"); declared_media="$declared_media$m "; done
    publish_artifact "$name" "$url" --name "$name" --body-file "$rendered/$file" --commit "$head" "${layout_attach[@]+"${layout_attach[@]}"}"
    layout_count=$((${layout_count:-0} + 1))
  done <"$rendered/manifest.tsv"
  if [ "${layout_count:-0}" -gt 0 ]; then
    # Stale: the old single combined artifact is replaced by the per-requirement ones (best effort).
    gh pr-artifact delete "$url" --name "sdlc-proofs" >/dev/null 2>&1 || echo "no stale sdlc-proofs artifact removed" >&2
  fi
fi
for file in "$dir"/*; do
  [ -f "$file" ] && [ ! -L "$file" ] || continue
  name=$(basename "$file")
  [[ "$name" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || { echo "skipping unsafe proof name" >&2; continue; }
  size=$(wc -c <"$file")
  [ "$size" -gt 0 ] && [ "$size" -le "$max_bytes" ] || { echo "skipping proof outside 1 byte..20 MiB" >&2; continue; }
  case "$declared_media" in *" $name "*) continue ;; esac
  # Hand-written summaries never stand in for the generated layout once records exist.
  if [ "${layout_count:-0}" -gt 0 ]; then case "$(printf "%s" "$name" | tr A-Z a-z)" in summary-*.md|*.json) continue ;; esac; fi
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
publish_artifact "sdlc-proofs" "$url" --name "sdlc-proofs" --body-file "$final" --commit "$head" "${attach[@]+"${attach[@]}"}"
echo "published $count proof(s) for ${head:0:12}"
