#!/bin/sh
# Deploy sdlc-grant-relay (S3.7). Run LOCALLY as James or Patricia — never from CI.
# Full walkthrough: docs/relay-setup.md.
#
# Usage:
#   relay/deploy.sh                       deploy code + vars
#   relay/deploy.sh --app-key <path>      also set RELAY_APP_PRIVATE_KEY from a PEM file
#
# The Cloudflare API token is read from the macOS Keychain (service name below);
# it is never passed on the command line, printed, or committed.
# The GitHub App private key is piped from the file you name; never printed.
set -eu

KEYCHAIN_SERVICE='sdlc-grant-relay-cloudflare'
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

if ! command -v security >/dev/null 2>&1; then
  echo 'This script reads the Cloudflare token from the macOS Keychain (security(1)) and must run on macOS.' >&2
  exit 1
fi

TOKEN=$(security find-generic-password -s "$KEYCHAIN_SERVICE" -w 2>/dev/null) || {
  echo "No Keychain item for service '$KEYCHAIN_SERVICE'." >&2
  echo "Create it once with (James types the token when prompted; never paste it into chat):" >&2
  echo "  security add-generic-password -s '$KEYCHAIN_SERVICE' -a \$(whoami) -w" >&2
  exit 1
}
[ -n "$TOKEN" ] || { echo "Keychain item '$KEYCHAIN_SERVICE' is empty." >&2; exit 1; }

# Fail fast on placeholder config (public values only; safe to inspect here).
APP_ID=$(sed -n 's/^APP_ID = "\(.*\)"$/\1/p' relay/wrangler.toml | head -1)
case "$APP_ID" in
  ''|0|0.0) echo 'relay/wrangler.toml still has APP_ID = "0": set the real GitHub App id first (docs/relay-setup.md step a).' >&2; exit 1 ;;
esac
grep -q '"JamesMillerBlog/agent-tools":0' relay/wrangler.toml && {
  echo 'relay/wrangler.toml still has installation id 0: set the real ids first (docs/relay-setup.md step a).' >&2
  exit 1
}

run_wrangler() {
  CLOUDFLARE_API_TOKEN=$TOKEN npx wrangler "$@"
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

echo 'Done. The Worker answers at the URL wrangler printed above.'
echo 'Tell Patricia the relay URL so she sets relayUrl in the grant page config.'
