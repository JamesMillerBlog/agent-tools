#!/bin/sh
# Host-side smoke test. Generates a disposable SSH test identity, never mounts
# host paths, never passes a GitHub token. Usage: sh image/test-image.sh sdlc-local
set -eu
image=${1:-sdlc-local}
container=''
tmp=$(mktemp -d)
cleanup() {
  if [ -n "$container" ]; then docker rm -f "$container" >/dev/null; fi
  rm -f "$tmp/key" "$tmp/key.pub" "$tmp/known_hosts" "$tmp/refusal" "$tmp/no-key"
  rmdir "$tmp"
}
trap cleanup EXIT HUP INT TERM

docker run --rm --user agent "$image" sh -ec '
  test "$(id -un)" = agent
  command -v sdlc && command -v pi && command -v sshd
  sdlc --help >/dev/null
  command -v gitleaks && gitleaks version
  for c in shepherd privacy ci recipe setup-repo token; do sdlc --help 2>&1 | grep -q "$c"; done
  test -f /home/agent/.pi/agent/skills/sdlc-build/SKILL.md
  sdlc status --json
  node --version && pnpm --version && pi --version && git --version && gh --version
  test "$(node --version)" = v22.19.0
  test "$(pnpm --version)" = 10.33.2
  test "$(pi --version 2>&1)" = 0.78.0
  gh --version | grep -q "gh version 2.23.0 "
  printf "node arch: "; node -p process.arch
  printf "Debian arch: "; dpkg --print-architecture
  test ! -e /run/sdlc/token
  test ! -e /home/agent/.ssh/authorized_keys
  test ! -e /home/agent/.config/gh/hosts.yml
  test ! -e /etc/ssh/ssh_host_ed25519_key
'

if [ -n "${EXPECTED_ARCH:-}" ]; then
  test "$(docker run --rm "$image" dpkg --print-architecture)" = "$EXPECTED_ARCH"
fi

for command in 'pr create --title x' 'pr merge 1' '--repo owner/repo pr create' \
  'repo create x' 'api /user -X POST' 'api /user --method POST' \
  'api /user -XGET -f x=y' 'api graphql'; do
  # Deliberate splitting of fixed test vectors, never external input.
  set +e
  # shellcheck disable=SC2086
  docker run --rm "$image" gh $command >"$tmp/refusal" 2>&1
  code=$?
  set -e
  test "$code" -eq 2
  grep -q 'use sdlc pr' "$tmp/refusal"
done
printf '%s\n' 'PASS: gh writes refused with exit 2; read version passed'
if docker run --rm "$image" >"$tmp/no-key" 2>&1; then
  printf '%s\n' 'FAIL: sshd accepted startup without public key' >&2
  exit 1
fi
grep -q 'ORCA_SSH_PUBLIC_KEY required' "$tmp/no-key"
for invalid_key in '' 'not-a-public-key'; do
  if docker run --rm -e "ORCA_SSH_PUBLIC_KEY=$invalid_key" "$image" >"$tmp/no-key" 2>&1; then
    printf '%s\n' 'FAIL: sshd accepted invalid key' >&2
    exit 1
  fi
  grep -Eq 'ORCA_SSH_PUBLIC_KEY (required|must contain)' "$tmp/no-key"
done
# Intentional shell-looking literal: ensure entrypoint never evaluates argv.
# shellcheck disable=SC2016
test "$(docker run --rm "$image" printf '%s' '$(false); literal')" = '$(false); literal'
printf '%s\n' 'PASS: missing, empty and malformed keys rejected; argv stays literal'

ssh-keygen -q -t ed25519 -N '' -f "$tmp/key"
public_key=$(ssh-keygen -y -f "$tmp/key")
container=$(docker run -d -p 127.0.0.1::22 -e "ORCA_SSH_PUBLIC_KEY=$public_key" "$image")
attempt=0
until docker exec "$container" test -f /etc/ssh/ssh_host_ed25519_key.pub; do
  attempt=$((attempt + 1))
  test "$attempt" -lt 20
  sleep 1
done
port=$(docker port "$container" 22/tcp | head -1)
port=${port##*:}
test -n "$port"
host_key=$(docker exec "$container" ssh-keygen -y -f /etc/ssh/ssh_host_ed25519_key)
printf '[127.0.0.1]:%s %s\n' "$port" "$host_key" >"$tmp/known_hosts"
ssh -F /dev/null -o BatchMode=yes -o ConnectTimeout=10 -o IdentitiesOnly=yes \
  -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=$tmp/known_hosts" \
  -i "$tmp/key" -p "$port" agent@127.0.0.1 \
  'test "$(id -un)" = agent && command -v sdlc && test -w /work && test -f /.dockerenv'
docker exec "$container" /usr/sbin/sshd -T | grep -E '^(passwordauthentication|permitrootlogin|authenticationmethods) '
docker inspect "$container" --format '{{json .Mounts}}'
test "$(docker inspect "$container" --format '{{len .Mounts}}')" -eq 0
printf '%s\n' 'PASS: key-only SSH runs as agent; /work writable; mounts=[]'

docker run --rm --network=none --user agent "$image" sh -ec '
  test -x /usr/local/bin/agy
  out=$(/usr/local/libexec/agy --version 2>&1)
  printf "%s\n" "$out" | grep -q "1.6.4"
'
printf '%s\n' 'PASS: agy --version reported 1.6.4 offline'
