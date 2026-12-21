# Mac Docker recipe (S0-T8)

Covers REQ-CONT-01, REQ-CONT-02 and the Mac/no-bind-mount part of REQ-CONT-04.
Windows support remains S1. Nothing here changes GitHub repository settings.

## Requirements and use

Mac Docker Desktop, Node 22, installed `sdlc`, and the shared SDLC image are required.
Run `open -a Docker`, then wait for `docker info` to succeed before provisioning.
The default image is the GHCR index digest in `image.lock`; no mutable-tag fallback.
Until publication, explicitly set `SDLC_IMAGE=sdlc-local` for local proof only.

Configure the worker App with `sdlc token configure` as described in
[worker-token.md](worker-token.md). Install the App on the selected repository.
The host mints a repository-scoped token using `mintInstallationToken` from
`src/commands/token.js`. No host `gh` token is read or sent into Docker.
The OpenCode key comes from Keychain service `sdlc-opencode-api-key`.

```sh
ORCA_VM_INSTANCE_ID=example SDLC_REPO=JamesMillerBlog/blog sdlc recipe create mac-docker
sdlc recipe refresh-token orca-mac-docker-example --json
ORCA_VM_INSTANCE_ID=example sdlc recipe destroy mac-docker --json
```

`create` emits one schema-version-1 SSH result on stdout, progress on stderr.
`--json` instead emits one CLI envelope. `destroy` is idempotent; an existing
instance must be destroyed before its name can be reused. Recipe labels and
saved container ID prevent accidentally destroying a replacement container.
No suspend/resume hooks are needed for these disposable instances.

`SDLC_REPO` accepts `owner/repo` or a credential-free GitHub HTTPS URL.
It defaults to `ORCA_REPO_URL`, then `JamesMillerBlog/agent-tools`.
`SDLC_REPO_REF` overrides `ORCA_REPO_REF`; omitted ref clones the default branch.
The clone happens as `agent` inside Docker at `/work/<repo>`.
The clone is ordinary, not a host linked worktree. Orca's schema-1 contract
imports this primary clone and creates its own linked worktree there.

## Isolation and credentials

- No `-v`, `--volume` or `--mount`. No host directories, agent homes, Docker
  socket, git configuration or GitHub credentials are mounted/copied.
- Publish SSH only on `127.0.0.1` using Docker's random host port.
- Reuse a per-machine identity under `~/.config/sdlc/ssh/id_ed25519`, outside
  every repository; respect `XDG_CONFIG_HOME` when set. Private key mode 0600.
- Read each container's fresh SSH host public key through trusted `docker exec`,
  then record its endpoint in `~/.ssh/known_hosts`. Preserve unrelated entries.
  SSH uses batch mode, explicit identity and strict host-key checking.
  Recipe writers serialize known-hosts read/modify/write with an exclusive
  directory lock and atomic replacement. The lock times out after five seconds;
  after a killed process, verify no recipe writer remains before manually
  removing a stale `known_hosts.sdlc-lock` directory. No live lock is stolen.
- Host private-terms denylist is required for authenticated create (default
  `~/.config/sdlc/private-terms`, override `SDLC_PRIVATE_TERMS`). It must be a
  nonempty valid list, regular file, mode 0600. Validation precedes token mint.
  It travels via `docker exec -i` stdin, never a bind mount or command argument,
  into `/run/sdlc/private-terms` (0600). Container privacy checks and `sdlc pr open`
  read this tmpfs file via container `SDLC_PRIVATE_TERMS` (a path, not contents);
  absent/unreadable list fails closed. Tests
  use synthetic terms, never the real list. Never print its contents.
- Token and OpenCode key travel only through `docker exec -i` stdin, never
  Docker argv, Docker environment, inspection output or host files. Atomic
  mode-0600 writes land in `/run/sdlc` tmpfs, owned by `agent` (directory 0700).
  No secret appears in state files or recipe JSON. Remove container to discard.
- Temporary askpass reads tmpfs; remove it after clone. Persistent git helper
  reads tmpfs on demand and serves only the selected GitHub HTTPS repository.
  `refresh-token` re-mints for that same repository and atomically replaces
  the token; failed mint leaves the old token intact.
- Pi resolves the OpenCode key from the tmpfs file at call time through a
  command-resolved provider (`!cat /run/sdlc/opencode-api-key`). The key is
  never exported as an environment variable; persistent configuration contains
  only the path, not the key.
- **Long runs (JAM-355):** `create` starts a detached host watcher (`sdlc recipe refresh-token <container> --watch`).
  It re-mints about 10 minutes before expiry (about every 50 minutes) and writes the new token to
  `/run/sdlc/token` through the same stdin path. The App PEM stays on the host; the container never mints.
  Every in-container consumer (git credential helper, askpass, `sdlc pr`, gh shim) reads the file on each call, so a
  rotated file takes effect at once. The watcher stops when the container's state file is gone or after 5 failed
  refreshes in a row (old token then lapses at its 1 hour mark). Its log is
  `<state>.refresh.log` with timestamps and outcomes only. Weakest point: the watcher is a host process, so a host
  reboot ends it; re-run the `--watch` command by hand for a still-running container.
- **Attestation renewal (JAM-355):** `refresh-token` also renews the container attestation cert (see
  `docs/attestation.md`, 12 hour lifetime). The container key never leaves `/run/sdlc`; the host reads only
  `attest.pub`, signs a new cert with the Keychain CA through the same code as `create`, and writes
  `attest.cert` with the atomic stdin path (tmp + rename, mode 0600). An explicit `refresh-token` always renews;
  the `--watch` loop renews only when under 4 hours remain (or the cert is missing/expired/for another
  container). If a restart cleared tmpfs the key is missing, so a new key is made in the container first.
  Renewal failure never undoes the token refresh: the command exits 1 with `Token refreshed; attestation not renewed`
  (the watcher logs `attestation renewal failed` and keeps refreshing the token). The container computer
  (`bin/container-computer.mjs`) calls `refresh-token` on create/start, `restart`, `refresh` and `prove`, so
  its cert is renewed there; it restores runtime secrets before reporting a renewal failure.
- Failed create removes its own container, state and host-key entry. An
  interrupted create can be recovered with destroy using its instance ID.
  Docker subprocess errors are deliberately sanitized because they may contain
  secrets. Inspect container state separately when investigating failures.

`/run/sdlc` therefore holds the app token, OpenCode key, repository-scoped git
credential helper, repository selector and private-terms denylist. All disappear
with the container. No host credentials or denylist contents enter git bundles.

## Publish a local branch from a disposable container (JAM-351)

```sh
bin/push-from-container.sh feature/JAM-351-change --title 'feat: change (JAM-351)'
# Explicit local lock override, useful while bootstrapping an image.lock bump:
bin/push-from-container.sh feature/JAM-351-change --image-lock /tmp/image.lock
```

Run from this repository with Node 22, Docker and configured app/Keychain access.
The branch or its latest commit must name exactly one JAM ticket. Only committed
branch history is transferred: git bundle -> docker exec stdin, no host mounts.
The helper uses the checkout-local `sdlc recipe create`, checks out the bundled
branch, then runs checkout-local `node bin/sdlc pr open` inside the container.
That command privacy-scans before pushing with the app-token credential helper.
It prints the PR URL after destroying the container; errors (including cleanup
failure) exit nonzero. This opens PRs, never merges or changes settings. Review
and shepherd the resulting PR separately; helper success is not merge-readiness.

Bootstrap first PR only: missing template on main requires an explicitly
authorized operator to create it using `/usr/local/lib/gh/gh` inside the recipe
container, with the app token and marker-prefixed body containing ticket/REQs.
After template lands on main, all later PRs use `sdlc pr open`/this helper.

CP1 leaves both `image.lock` and `.github/workflows/gate.yml` at their existing
matching digest. Workflow paths are worker-protected and the app lacks workflow
permission. James must bump both pins together in a separate change. Until then,
use a local (uncommitted) lock override containing:

```yaml
digest: sha256:008629d8b2f1bd9a12625ff3bff8305746f7b706de3c0c487ab06218fbf1044c
```

Pass its path via `--image-lock`. For direct recipe create, set `SDLC_IMAGE` to
`ghcr.io/jamesmillerblog/agent-tools/sdlc@` followed by that digest. The checked-in
old digest lacks enforced egress, so direct create without override fails closed.

## Least privilege and egress (item 18, JAM-335)

`dockerRunArgs` (`src/commands/recipe.js`) starts the container with:
`--cap-drop ALL` plus only CHOWN, DAC_OVERRIDE, FOWNER, KILL, SETGID, SETUID,
SYS_CHROOT (root entrypoint/sshd), SETPCAP and NET_ADMIN (startup firewall);
`no-new-privileges`; Docker's default seccomp profile vendored as
`recipes/mac-docker/seccomp-default.json` and passed explicitly (Docker Desktop
reports `seccomp=unconfined` otherwise); `--pids-limit 1024`; `--memory 4g`
with equal swap. `create` fails closed if inspect shows any of these missing.

Egress is deny-by-default. The entrypoint (`SDLC_EGRESS=enforce`) resolves the
hosts in `image/egress-allow` (GitHub, npm registry, opencode.ai; add more via
`SDLC_EGRESS_ALLOW_HOSTS`), allows TCP 443 to those addresses, DNS to the
container's resolvers, loopback and established replies, and drops the rest,
including the Docker host (`host.docker.internal` TCP 22/2375), RFC1918 and
arbitrary public addresses such as `1.1.1.1:443`. IPv6 is dropped. A root
refresher re-resolves every 10s and only adds addresses (CDN IPs rotate), so a
fresh address can fail for up to 10s. NET_ADMIN and SETPCAP are removed from
the bounding set before sshd starts, so the agent path (SSH as `agent`) has
CapEff=0, no new privileges, and cannot change the firewall. `create` fails if
`/run/sdlc-egress-enforced` is absent, so `image.lock` must point at an image
built with this entrypoint.

Known limits: `docker exec` as root (recipe provisioning only) keeps the
container's capability set including NET_ADMIN; DNS to the resolver is an open
covert channel; the allowlist is address-based, not an SNI proxy.

Executed proof, fails if any item regresses (needs Docker, node, ssh):

```sh
sh recipes/mac-docker/containment-test.sh <image>   # SDLC_TEST_OFFLINE=1 skips github positive control
```

## Orca open questions

Tested installed Orca **1.4.313**, using its bundled `orca-per-workspace-env`
`references/ssh-host.md` and `references/docker-ssh.md`.

### 1. Can hooks be PATH commands?

PATH commands are not warning-free doctor inputs on this version. Testing
`create: sdlc recipe create mac-docker` and the corresponding destroy command
returned `ok: true` **but two warnings**:

```text
recipe.create warn Command is not a repo-relative path: sdlc
recipe.destroy warn Command is not a repo-relative path: sdlc
remediation: Use a repo-relative script such as ./scripts/orca-vm/start.sh.
```

Do not treat `ok: true` alone as proof. This checkout uses executable
`./recipes/mac-docker/create.sh` and `destroy.sh`; both invoke this checkout's
`bin/sdlc` with Node, avoiding a stale globally installed handler.
For blog adoption, two small repo-relative wrappers invoking installed `sdlc`
are needed. That widens the plan's five-file adoption list; T5/T10 must not
silently claim the five-file criterion while adding wrappers. PATH command
execution itself was not claimed impossible; doctor rejects its clean-gate proof.

### 2. Does SSH import use the container clone and its git credentials?

The installed SSH contract explicitly says Orca connects over its relay,
starts git/filesystem providers, and imports `connection.projectRoot`.
Schema 1 with omitted `checkoutMode` means Orca creates a linked worktree in
that clone. No Orca server or pairing code is emitted. Git credentials belong
on the SSH host; no desktop token forwarding is needed by that contract.

Important proof boundary: bundled docs say `doctor --provision` executes
create, validates result JSON, then destroys. It does **not** prove an actual
picker-created workspace/relay import. Direct strict SSH plus in-container git
proofs validate the emitted endpoint/clone, not that final Orca UI integration.
Public read-only clone also cannot prove authenticated fetch/push or a private
repository import. Keep these live proofs pending rather than infer success.

## Reproduce local public-only proof

This restricted proof mode permits only `JamesMillerBlog/blog`, does not mint
or read any credentials, and never pushes. Do not export James's token.

```sh
export SDLC_IMAGE=sdlc-local
export SDLC_PUBLIC_CLONE=1
export SDLC_REPO=JamesMillerBlog/blog
orca vm recipe doctor mac-docker --repo-path "$PWD" --json
orca vm recipe doctor mac-docker --repo-path "$PWD" --provision --json
ORCA_VM_INSTANCE_ID=t8-proof node bin/sdlc recipe create mac-docker
C=orca-mac-docker-t8-proof
docker inspect "$C" --format '{{json .Mounts}}'
docker exec "$C" test -f /.dockerenv
docker exec --user agent "$C" git -C /work/blog remote -v
docker exec --user agent "$C" git -C /work/blog rev-parse --git-common-dir
docker exec --user agent "$C" git -C /work/blog rev-parse --absolute-git-dir
ORCA_VM_INSTANCE_ID=t8-proof node bin/sdlc recipe destroy mac-docker --json
```

## Recorded validation

- Focused tests: 25 passed, including concurrent known-hosts preservation/removal.
  Final committed-archive suite in the local image: Node v22.19.0, four test
  files, 149 tests passed; `npm ci --ignore-scripts` reported zero vulnerabilities.
  No host mounts or host credentials were used. Earlier host suite passed 147
  before the final router/concurrency cases were added.
- `bash -n` on both wrappers and `git diff --check` passed. ShellCheck was not
  installed, so no ShellCheck result is claimed. Primary LSP checks of all six
  T8 files found zero errors; session diagnostics reported no blocking issues.
- Static doctor: `true` for `.ok and ([.checks[]|select(.status!="pass")]|length==0)`.
- Provisioning doctor: `ok: true`, all seven checks pass, including
  `recipe.provision`, `recipe.result.project_root` (`/work/blog`) and
  `recipe.destroy.run`. Provision and destroy both exit 0; removed one container.
- Public create returned schema 1, `/work/blog`, localhost SSH target. Create's
  strict SSH check verified `.git` and Pi availability before emitting success.
- Docker inspection: `.Mounts=[]`, `HostConfig.Tmpfs={"/run/sdlc":"rw,noexec,nosuid,size=1m,mode=0700"}`;
  runtime `stat` returned `tmpfs`, `/.dockerenv` existed, no credential files.
- In-container git as `agent`: origin fetch/push URLs both
  `https://github.com/JamesMillerBlog/blog.git`; common dir `.git`, absolute
  git dir `/work/blog/.git`. No push was performed.
- Destroy returned `removed: 1`, then `removed: 0` on repeat; final
  `docker ps -aq --filter name=orca-mac-docker-t8-proof` was empty.
  Container and instance-state file were gone.
- First doctor attempt used a stale global `sdlc`; fixed checkout-local wrappers.
  Next attempt exposed Docker's tmpfs representation; fixed and fixture updated.
- Plan's bare `docker exec ... git` runs as root and hits Git's dubious-ownership
  protection. Use `--user agent`, matching actual SSH sessions; no `safe.directory`
  override or permissions weakening.
- Separate explicit SSH command and host known-hosts inspection were blocked by
  safety rules `secret.basename.id-ed25519` and `secret.home.ssh`. No bypass/retry.
  Create's built-in strict SSH check passed; host-key preservation/removal also
  has unit coverage. No separate manual host-file inspection is claimed.

Live App credentials are unavailable tonight:
J1 App creation/installation, J2 OpenCode key, authenticated private clone,
live refresh, model invocation, and authenticated relay import are not proven.
GHCR publication/digest parity belongs to T6/T12; a local-tag proof is not parity.
The picker uses the primary checkout's `orca.yaml`, so branch-only doctor
success is not the post-merge picker proof (S0-DEMO part B).
