#!/bin/sh
# Deploy sdlc-grant-relay (S3.7). Run LOCALLY as James or Patricia — never from CI.
# Full walkthrough: docs/relay-setup.md.
#
# Usage:
#   relay/deploy.sh                       deploy code + vars
#   relay/deploy.sh --app-key <path>      also set RELAY_APP_PRIVATE_KEY from a PEM file
#
# Auth is wrangler's own OAuth session: run `npx wrangler login` first and
# `npx wrangler logout` afterwards (docs/relay-setup.md). No token is read, stored or
# passed by this script. The GitHub App private key (PKCS#1 or PKCS#8 PEM) is piped
# from the file you name straight to wrangler's stdin; never printed or inspected.
set -eu

APP_KEY_PATH=''

while [ $# -gt 0 ]; do
  case "$1" in
    --app-key)
      [ $# -ge 2 ] || { echo 'usage: relay/deploy.sh [--app-key <path-to-app-private-key.pem>]' >&2; exit 2; }
      APP_KEY_PATH=$2
      shift 2
      ;;
    *)
      echo "unknown option: $1" >&2
      echo 'usage: relay/deploy.sh [--app-key <path-to-app-private-key.pem>]' >&2
      exit 2
      ;;
  esac
done

# Fail fast on placeholder config (public values only; safe to inspect here).
# Run from the repo root: `main` in relay/wrangler.toml is relative to that file.
[ -f relay/wrangler.toml ] || { echo 'Run relay/deploy.sh from the repo root.' >&2; exit 1; }
APP_ID=$(sed -n 's/^APP_ID = "\(.*\)"$/\1/p' relay/wrangler.toml | head -1)
case "$APP_ID" in
  ''|0|0.0) echo 'relay/wrangler.toml still has APP_ID = "0": set the real GitHub App id first (docs/relay-setup.md step a).' >&2; exit 1 ;;
esac
grep -q '"JamesMillerBlog/agent-tools":0' relay/wrangler.toml && {
  echo 'relay/wrangler.toml still has installation id 0: set the real ids first (docs/relay-setup.md step a).' >&2
  exit 1
}

run_wrangler() {
  npx wrangler "$@"
}

echo 'Deploying sdlc-grant-relay (code + public vars)...'
run_wrangler deploy --config relay/wrangler.toml

if [ -n "$APP_KEY_PATH" ]; then
  [ -f "$APP_KEY_PATH" ] || { echo "App key file not found: $APP_KEY_PATH" >&2; exit 1; }
  echo 'Setting RELAY_APP_PRIVATE_KEY secret from file (value never printed)...'
  run_wrangler secret put RELAY_APP_PRIVATE_KEY --config relay/wrangler.toml < "$APP_KEY_PATH"
else
  echo 'NOTE: RELAY_APP_PRIVATE_KEY not set in this run. Set it once with:'
  echo "  relay/deploy.sh --app-key <path-to-app-private-key.pem>"
fi

echo 'Done. The Worker answers at https://grant.jamesmiller.blog/grant.'
