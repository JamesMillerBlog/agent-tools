#!/bin/sh
# Executed containment proof (item 18, JAM-335). Starts a container with the
# exact argv from dockerRunArgs() and asserts least privilege + egress limits.
# Exits non-zero on the first regression. Usage: containment-test.sh <image>
# SDLC_TEST_OFFLINE=1 skips only the github.com/OpenCode positive controls.
set -u
image=${1:?usage: containment-test.sh <image>}
root=$(cd "$(dirname "$0")/../.." && pwd)
tmp=$(mktemp -d)
name="sdlc-containment-$$"
failures=0
cleanup() {
  docker rm -f "$name" >/dev/null 2>&1
  rm -rf "$tmp"
}
trap cleanup EXIT HUP INT TERM

pass() { printf 'PASS  %s\n' "$1"; }
fail() { printf 'FAIL  %s\n' "$1"; failures=$((failures + 1)); }
check() { # check <description> <command...>
  desc=$1; shift
  if "$@" >/dev/null 2>&1; then pass "$desc"; else fail "$desc"; fi
}

ssh-keygen -q -t ed25519 -N '' -f "$tmp/key"
pub=$(cut -d' ' -f1,2 "$tmp/key.pub")
# Real recipe argv, one argument per line (no argument contains a newline).
node --input-type=module -e '
import { dockerRunArgs } from "'"$root"'/src/commands/recipe.js";
const a = dockerRunArgs({ name: process.argv[1], instance: "containment", repo: "o/r", image: process.argv[2], publicKey: process.argv[3] });
process.stdout.write(a.join("\n") + "\n");
' "$name" "$image" "$pub" >"$tmp/args" || { echo 'FAIL  build run args'; exit 1; }
set --
while IFS= read -r line; do set -- "$@" "$line"; done <"$tmp/args"
docker "$@" >/dev/null || { echo 'FAIL  docker run'; exit 1; }

# Wait for sshd (egress policy is applied before it starts).
i=0
until docker exec "$name" test -f /etc/ssh/ssh_host_ed25519_key.pub 2>/dev/null; do
  i=$((i + 1)); [ "$i" -gt 60 ] && { echo 'FAIL  container did not start'; docker logs "$name"; exit 1; }
  sleep 1
done
port=$(docker port "$name" 22/tcp | head -1 | sed 's/.*://')
hostkey=$(docker exec "$name" cat /etc/ssh/ssh_host_ed25519_key.pub | cut -d' ' -f1,2)
printf '[127.0.0.1]:%s %s\n' "$port" "$hostkey" >"$tmp/known_hosts"
agent() { # run as agent over SSH: the real agent path
  ssh -q -i "$tmp/key" -p "$port" -o BatchMode=yes -o IdentitiesOnly=yes \
    -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$tmp/known_hosts" \
    agent@127.0.0.1 "$@"
}
inspect() { docker inspect "$name" --format "$1"; }

echo '== config (docker inspect) =='
check 'not privileged' test "$(inspect '{{.HostConfig.Privileged}}')" = false
check 'no bind mounts / binds' test "$(inspect '{{range .Mounts}}{{if eq .Type "bind"}}x{{end}}{{end}}')" = '' -a "$(inspect '{{len .HostConfig.Binds}}')" = 0
check 'no devices' test "$(inspect '{{len .HostConfig.Devices}}')" = 0
check 'cap-drop ALL' test "$(inspect '{{.HostConfig.CapDrop}}')" = '[ALL]'
caps=$(inspect '{{range .HostConfig.CapAdd}}{{.}} {{end}}')
bad=''
for c in $caps; do
  c=${c#CAP_}
  case "$c" in CHOWN|DAC_OVERRIDE|FOWNER|KILL|NET_ADMIN|SETGID|SETPCAP|SETUID|SYS_CHROOT) ;; *) bad="$bad $c" ;; esac
done
check "cap-add only allowlisted (got: $caps)" test -z "$bad"
check 'no-new-privileges set' sh -c "docker inspect $name --format '{{.HostConfig.SecurityOpt}}' | grep -q no-new-privileges"
check 'seccomp not unconfined' sh -c "! docker inspect $name --format '{{.HostConfig.SecurityOpt}}' | grep -q unconfined"
check 'pids limit set' test "$(inspect '{{.HostConfig.PidsLimit}}')" -gt 0
check 'memory limit set' test "$(inspect '{{.HostConfig.Memory}}')" -gt 0
check 'ssh published on 127.0.0.1 only' test "$(inspect '{{range (index .NetworkSettings.Ports "22/tcp")}}{{.HostIp}}{{end}}')" = 127.0.0.1
check 'no docker.sock in container' test -z "$(docker exec "$name" find / -xdev -name 'docker.sock' 2>/dev/null)"
check 'no credential env names' sh -c "! docker exec $name env | grep -Ei '(token|secret|password|api_key)'"

echo '== runtime privilege (agent path = SSH as agent) =='
status() { docker exec "$name" sh -c "grep -E '^$1:' /proc/1/status | awk '{print \$2}'"; }
check 'agent over SSH is uid != 0' test "$(agent id -u)" != 0
check 'agent CapEff=0' test "$(agent "grep ^CapEff /proc/self/status | awk '{print \$2}'")" = 0000000000000000
check 'agent CapPrm=0' test "$(agent "grep ^CapPrm /proc/self/status | awk '{print \$2}'")" = 0000000000000000
agentbnd=$(agent "grep ^CapBnd /proc/self/status | awk '{print \$2}'")
check "agent CapBnd lacks NET_ADMIN/SETPCAP/SYS_ADMIN/NET_RAW/SYS_PTRACE/MKNOD (0x$agentbnd)" \
  sh -c "m=\$((0x$agentbnd)); [ \$((m & ((1<<12)|(1<<8)|(1<<21)|(1<<13)|(1<<19)|(1<<27)))) -eq 0 ]"
check 'agent NoNewPrivs=1' test "$(agent "grep ^NoNewPrivs /proc/self/status | awk '{print \$2}'")" = 1
check 'agent seccomp filter active' test "$(agent "grep ^Seccomp: /proc/self/status | awk '{print \$2}'")" = 2
check 'agent cannot become root (su/sudo)' sh -c "! agent 'sudo -n true' && ! agent 'su -c true root </dev/null'"
check 'agent cannot edit firewall' sh -c "! agent 'iptables -P OUTPUT ACCEPT'"
check 'PID1 NoNewPrivs=1' test "$(status NoNewPrivs)" = 1
check 'PID1 seccomp filter active' test "$(status Seccomp)" = 2
bnd=$(status CapBnd)
# sshd tree must have lost NET_ADMIN (12), SETPCAP (8) and never holds SYS_ADMIN (21), NET_RAW (13), SYS_PTRACE (19), MKNOD (27)
check "PID1 CapBnd lacks NET_ADMIN/SETPCAP/SYS_ADMIN/NET_RAW/SYS_PTRACE (0x$bnd)" \
  sh -c "m=\$((0x$bnd)); [ \$((m & ((1<<12)|(1<<8)|(1<<21)|(1<<13)|(1<<19)|(1<<27)))) -eq 0 ]"
rootcap=$(docker exec "$name" sh -c "grep ^CapBnd /proc/self/status | awk '{print \$2}'")
check "docker-exec root bounding set has no SYS_ADMIN/NET_RAW/SYS_PTRACE/MKNOD (0x$rootcap)" \
  sh -c "m=\$((0x$rootcap)); [ \$((m & ((1<<21)|(1<<13)|(1<<19)|(1<<27)))) -eq 0 ]"

echo '== network egress (agent path) =='
probe() { # probe <host> <port> -> prints OPEN or CLOSED
  agent "node -e 'const s=require(\"net\").connect({host:process.argv[1],port:+process.argv[2],timeout:4000});s.on(\"connect\",()=>{console.log(\"OPEN\");process.exit(0)});s.on(\"error\",()=>{console.log(\"CLOSED\");process.exit(1)});s.on(\"timeout\",()=>{console.log(\"CLOSED\");process.exit(1)})' $1 $2"
}
check 'egress policy marker present' docker exec "$name" test -f /run/sdlc-egress-enforced
check 'iptables OUTPUT policy DROP' sh -c "docker exec $name iptables -S OUTPUT | grep -q -- '-P OUTPUT DROP'"
for target in 1.1.1.1:443 8.8.8.8:443 example.com:443 host.docker.internal:22 host.docker.internal:2375 1.1.1.1:22; do
  h=${target%:*}; p=${target##*:}
  check "blocked: $target" test "$(probe "$h" "$p")" = CLOSED
done
if [ "${SDLC_TEST_OFFLINE:-}" = 1 ]; then
  echo 'SKIP  positive controls github.com:443 and opencode.ai:443 (SDLC_TEST_OFFLINE=1)'
else
  # Exact OpenCode host from Pi's in-container request trace; no wildcard.
  # CDN addresses rotate; the in-container refresher (10s) catches up.
  for allowed in github.com opencode.ai; do
    open=CLOSED; n=0
    while [ "$open" != OPEN ] && [ "$n" -lt 8 ]; do
      open=$(probe "$allowed" 443); n=$((n + 1)); [ "$open" = OPEN ] || sleep 5
    done
    check "allowed: $allowed:443 (positive control)" test "$open" = OPEN
  done
fi

echo
if [ "$failures" -ne 0 ]; then printf 'CONTAINMENT FAILED: %s check(s)\n' "$failures"; exit 1; fi
echo 'CONTAINMENT OK'
