#!/bin/sh
# merge-pr.sh <OWNER/REPO> <PR> [--timeout SEC] [--interval SEC]   (JAM-358, item 73)
# Human merger only (Patricia/James), uses the caller's own gh login. Never bypasses.
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
exec node "$root/bin/merge-pr.mjs" "$@"
