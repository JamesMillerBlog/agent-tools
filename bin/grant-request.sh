#!/bin/sh
# grant-request.sh <repo>#<pr>[@sha] ... [--exp-hours N] [--no-open]  (S3.4, JAM-358)
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
exec node "$root/bin/grant-request.mjs" "$@"
