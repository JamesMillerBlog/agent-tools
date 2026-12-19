#!/bin/sh
# Registry-only verification; credentials come from host/runner Docker login.
# Never runs an image, receives a token argument, or changes registry settings.
set -eu
if [ "$#" -ne 3 ]; then
  printf '%s\n' 'usage: verify-published.sh <repository:tag> <expected-index-digest> <new-output-dir>' >&2
  exit 2
fi
reference=$1
expected=$2
out=$3
repository=${reference%:*}
printf '%s\n' "$expected" | grep -Eq '^sha256:[a-f0-9]{64}$'
# Refuse reuse so old success artifacts cannot survive a failed verification.
mkdir "$out"

verify() {
  tag_ok=0
  digest_ok=0
  docker buildx imagetools inspect "$reference" --raw > "$out/tag-index.json" 2>> "$out/errors.log" && tag_ok=1
  docker buildx imagetools inspect "$repository@$expected" --raw > "$out/index.json" 2>> "$out/errors.log" && digest_ok=1
  [ "$tag_ok" -eq 1 ] && [ "$digest_ok" -eq 1 ] || return 1
  observed="sha256:$(shasum -a 256 "$out/tag-index.json" | awk '{print $1}')"
  [ "$observed" = "$expected" ] || return 1
  actual="sha256:$(shasum -a 256 "$out/index.json" | awk '{print $1}')"
  [ "$actual" = "$expected" ] || return 1
  jq -e '
    .schemaVersion == 2 and
    (.mediaType == "application/vnd.oci.image.index.v1+json" or
     .mediaType == "application/vnd.docker.distribution.manifest.list.v2+json") and
    ([.manifests[] | select(.platform.os == "linux" and .platform.architecture == "amd64")] | length >= 1) and
    ([.manifests[] | select(.platform.os == "linux" and .platform.architecture == "arm64")] | length >= 1)
  ' "$out/index.json" >> "$out/validation.log" 2>> "$out/errors.log" || return 1
  for arch in amd64 arm64; do
    child=$(jq -r --arg arch "$arch" '.manifests[] | select(.platform.os == "linux" and .platform.architecture == $arch) | .digest' "$out/index.json" | head -n 1)
    printf '%s\n' "$child" | grep -Eq '^sha256:[a-f0-9]{64}$' || return 1
    docker buildx imagetools inspect "$repository@$child" --raw > "$out/$arch.json" 2>> "$out/errors.log" || return 1
    actual="sha256:$(shasum -a 256 "$out/$arch.json" | awk '{print $1}')"
    [ "$actual" = "$child" ] || return 1
    jq -e '.schemaVersion == 2 and (.layers | type == "array")' "$out/$arch.json" >> "$out/validation.log" 2>> "$out/errors.log" || return 1
  done
}

# GHCR can briefly return not found immediately after accepting an index push.
# Retry tag AND digest reads, fail closed after 110 seconds of total backoff.
for delay in 0 2 4 8 16 32 48; do
  sleep "$delay"
  if verify; then
    printf 'digest: %s\n' "$observed" > "$out/image.lock"
    printf 'Verified registry index: %s@%s\n' "$repository" "$observed"
    jq -r '.manifests[] | select(.platform.os == "linux") | .platform.architecture' "$out/index.json"
    exit 0
  fi
  printf 'Registry verification not ready after backoff %ss: %s\n' "$delay" "$reference" >&2
  printf 'Tag observed: %s; expected: %s\n' "${observed:-unavailable}" "$expected" >&2
  tail -n 4 "$out/errors.log" >&2
 done
printf '%s\n' 'Registry tag/digest/platform verification failed; no lock written' >&2
exit 1
