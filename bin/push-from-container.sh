#!/bin/sh
# Host entry point. Remote publication happens only inside sdlc recipe containers.
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
exec node "$root/src/commands/push-from-container.js" "$@"
