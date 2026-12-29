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

# Egress policy. Needs CAP_NET_ADMIN; the capability is then dropped from the
# bounding set so nothing that sshd starts (the agent path) can undo it.
EGRESS_MARKER=/run/sdlc-egress-enforced
EGRESS_IPS=/run/sdlc-egress-ips
# Allowlisted hosts -> IPv4 addresses, one per line. Unresolvable hosts skipped.
egress_ips() {
  case "${SDLC_EGRESS_BASE:-/etc/sdlc/egress-allow}" in
    /etc/sdlc/egress-allow|/etc/sdlc/egress-allow-antigravity)
      egress_base="${SDLC_EGRESS_BASE:-/etc/sdlc/egress-allow}"
      ;;
    *)
      printf '%s\n' "unsupported SDLC_EGRESS_BASE: ${SDLC_EGRESS_BASE:-}" >&2
      return 1
      ;;
  esac
  hosts=$(sed -e 's/#.*//' "$egress_base" | tr -s ' \t\n,' ' ')
  for host in $hosts ${SDLC_EGRESS_ALLOW_HOSTS:-}; do
    case "$host" in *[!A-Za-z0-9.-]*) continue ;; esac
    getent ahostsv4 "$host" | awk '{print $1}'
  done | sort -u
}
# Add missing addresses only (CDN IPs rotate); never removes, never opens a gap.
egress_sync() {
  while read -r ip; do
    iptables -C SDLC_ALLOW -d "$ip" -j ACCEPT 2>/dev/null ||
      iptables -A SDLC_ALLOW -d "$ip" -j ACCEPT
  done <"$EGRESS_IPS"
}
egress_enforce() {
  for tool in iptables setpriv getent; do
    command -v "$tool" >/dev/null 2>&1 || {
      printf '%s\n' "egress: $tool missing" >&2
      exit 1
    }
  done
  egress_ips >"$EGRESS_IPS"
  [ -s "$EGRESS_IPS" ] || { printf '%s\n' 'egress: no allowlist address resolved' >&2; exit 1; }
  resolvers=$(awk '$1=="nameserver" && $2 ~ /^[0-9.]+$/ {print $2}' /etc/resolv.conf)
  iptables -F OUTPUT
  iptables -N SDLC_ALLOW
  iptables -A OUTPUT -o lo -j ACCEPT
  # Replies on the published SSH port and other established flows only.
  iptables -A OUTPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
  for ns in $resolvers; do
    iptables -A OUTPUT -d "$ns" -p udp --dport 53 -j ACCEPT
    iptables -A OUTPUT -d "$ns" -p tcp --dport 53 -j ACCEPT
  done
  iptables -A OUTPUT -p tcp --dport 443 -j SDLC_ALLOW
  egress_sync
  iptables -P OUTPUT DROP
  # IPv6 has no allowlist: deny everything when the stack exists.
  if [ -e /proc/net/if_inet6 ]; then
    ip6tables -F OUTPUT
    ip6tables -A OUTPUT -o lo -j ACCEPT
    ip6tables -A OUTPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
    ip6tables -P OUTPUT DROP
  fi
  : >"$EGRESS_MARKER"
  # Refresher keeps NET_ADMIN (only the sshd tree below loses it); agent uid
  # cannot signal or trace it.
  (
    while sleep 10; do
      egress_ips >"$EGRESS_IPS.new" 2>/dev/null && mv -f "$EGRESS_IPS.new" "$EGRESS_IPS" && egress_sync
    done
  ) &
}
if [ "${SDLC_EGRESS:-}" = enforce ]; then egress_enforce; fi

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
if [ "${SDLC_EGRESS:-}" = enforce ]; then
  exec setpriv --bounding-set -net_admin,-setpcap /usr/sbin/sshd -D -e
fi
exec /usr/sbin/sshd -D -e
