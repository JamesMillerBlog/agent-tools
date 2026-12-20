#!/bin/sh
# Installed into the writable container layer, never into an auth-bearing image.
set -eu
if [ "${1-}" = sshd ]; then
  rm -f /run/sdlc-egress-enforced
  install -d -o agent -g agent -m 700 /run/sdlc
  install -d -o root -g root -m 700 /var/log/sdlc-computer
  umask 077
  touch /var/log/sdlc-computer/server.stderr
  chmod 600 /var/log/sdlc-computer/server.stderr
  (
    until test -f /run/sdlc-egress-enforced; do sleep 1; done
    exec env HOME=/home/agent USER=agent LOGNAME=agent setpriv --reuid=agent --regid=agent --init-groups --bounding-set=-all \
      /opt/sdlc-orca/bin/node /opt/sdlc-orca/computer-supervisor.mjs
  ) 3>>/var/log/sdlc-computer/server.stderr >/dev/null 2>&1 &
fi
exec /usr/local/bin/sdlc-entrypoint.base "$@"
