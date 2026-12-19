#!/bin/sh
set -eu

# Explicit commands are used by CI and smoke checks. No shell interpolation.
if [ "${1-}" != 'sshd' ]; then
  exec "$@"
fi
if [ "$#" -ne 1 ]; then
  printf '%s\n' 'sshd mode takes no arguments' >&2
  exit 2
fi
if [ "$(id -u)" -ne 0 ]; then
  printf '%s\n' 'sshd mode requires root; SSH sessions run as agent' >&2
  exit 1
fi
if [ -z "${ORCA_SSH_PUBLIC_KEY:-}" ]; then
  printf '%s\n' 'ORCA_SSH_PUBLIC_KEY required for key-only SSH' >&2
  exit 1
fi

umask 077
mkdir -p /run/sshd /home/agent/.ssh
printf '%s\n' "$ORCA_SSH_PUBLIC_KEY" >/home/agent/.ssh/authorized_keys
if [ "$(wc -l </home/agent/.ssh/authorized_keys)" -ne 1 ] ||
  ! ssh-keygen -l -f /home/agent/.ssh/authorized_keys >/dev/null 2>&1; then
  rm -f /home/agent/.ssh/authorized_keys
  printf '%s\n' 'ORCA_SSH_PUBLIC_KEY must contain one valid public key' >&2
  exit 1
fi
chmod 700 /home/agent/.ssh
chmod 600 /home/agent/.ssh/authorized_keys
chown -R agent:agent /home/agent/.ssh
# Host keys belong to this container, never an image layer or host mount.
if [ ! -f /etc/ssh/ssh_host_ed25519_key ]; then
  ssh-keygen -q -t ed25519 -N '' -f /etc/ssh/ssh_host_ed25519_key
fi
unset ORCA_SSH_PUBLIC_KEY
exec /usr/sbin/sshd -D -e
