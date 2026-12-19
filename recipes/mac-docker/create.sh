#!/usr/bin/env bash
set -euo pipefail
exec node "$(dirname "$0")/../../bin/sdlc" recipe create mac-docker
