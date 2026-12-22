# keith-computer: run the Orca bot Keith in its own container (JAM-358, Keith item 90)

Status: IMPLEMENTED, not live. The code and the promoted acceptance tests
(`test/keith-computer-spec.test.js`, now plain `it`) are merged-ready; creating and proving
the real container is a separate operator step, see `docs/keith-computer-runbook.md`.
The Claude credential injection helper (`bin/keith-inject-credential.mjs`) exists but is
operator-run only and is not called from any lifecycle path, so `plan` still reports the seam
as `{status: "approved-design-only", implemented: false}` and `autoStartBot: false`.

Keith is a Claude-based Orca bot (home `<bot home on the host>`).
Today it runs on the Mac with James's ambient access. Goal: run it on a second
container computer, `keith-computer`, beside the existing `sdlc-computer`,
with a narrower credential and network boundary than the Mac has.

## Non-goals

- No Claude credential, token or secret in any file, image, env var, log or
  container. The Claude credential decision is pending with James.
- No change to `sdlc-computer`, to locked paths, or to the live Mac bot.
- No auto-start of Keith. Cutover is a later, separate, James-approved step.

## 1. Parameterised identity (REQ-KEITH-01)

`bin/container-computer.mjs` hardcodes `NAME`, `CONTAINER`, ports 17678/17679
(container 7678), `~/.config/sdlc/computer/state.json`, `ORCA_VM_INSTANCE_ID=computer`
and the recipe receipt. Add `--name <computer-name>` (default `sdlc-computer`,
so existing behaviour and `NAME`/`CONTAINER` exports are unchanged) and a
profile table. A `plan` operation (pure, no I/O) returns the derived identity:

| field                                   | sdlc-computer                        | keith-computer                                       |
| --------------------------------------- | ------------------------------------ | ---------------------------------------------------- |
| container                               | `orca-mac-docker-computer`           | `orca-mac-docker-keith-computer`                     |
| instance id                             | `computer`                           | `keith-computer`                                     |
| transport / control port (Mac loopback) | 17678 / 17679                        | 17688 / 17689                                        |
| state                                   | `~/.config/sdlc/computer/state.json` | `~/.config/sdlc/computers/keith-computer/state.json` |
| proof                                   | existing                             | `keith-computer.proof.json`                          |
| recipe receipt                          | `orca-mac-docker-computer.json`      | `orca-mac-docker-keith-computer.json`                |
| volumes                                 | own                                  | own, never shared                                    |

`plan` refuses with `COMPUTER_COLLISION` (exit 1, no save, no execute) when
container, either port or state path equals any existing computer. The current
validator keeps refusing a Keith identity when asked to validate it as
`sdlc-computer` ("identity mismatch"); it is never silently adopted.

## 2. Credential and mount boundary (REQ-KEITH-02)

`probe` extends `computer-probes.mjs` with a Keith profile. It records
metadata only (names, paths, modes, fs types), never values.

Credentials allowed: the single-repo GitHub App token at `/run/sdlc/token`
(tmpfs, 0600, uid 1001, scoped to `JamesMillerBlog/agent-tools`). Everything
else is a FAIL (`CREDENTIAL_BOUNDARY`):

- no `~/.config/gh/hosts.yml` (agent or root), no `/usr/bin/security`, no keyring
- no `GH_TOKEN`, `GITHUB_TOKEN`, `ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`
  in any process env (checked by name)
- no `/Users`, `/Volumes`, `/mnt/host`, `/run/host-services`, no docker socket
- uid 1001, empty effective and bounding capability sets

Mounts (`MOUNT_BOUNDARY` on any deviation), exactly two host binds plus tmpfs:

1. `<vault>/Projects/agentic-sdlc` at `/vault/agentic-sdlc`, **read-only,
   recursively read-only**. Justification: Keith's planning context lives
   there; read-only because Keith must never edit human-authored vault notes
   (vault scope rule), and recursive so nested mounts cannot re-open write.
   The vault parent is refused.
2. The bot home (`bot-home`) at `/home/agent/bot-home`,
   **the single writable mount**. Justification: bot state (memory, inbox,
   item store) must survive container rebuilds and rollback needs it
   preserved on the Mac. It is scanned for credentials before mount
   (`credentialScanPassed`); a failed scan blocks mount.
3. `tmpfs /run/sdlc` for the app token and the Claude injection point.

### Claude injection seam (design only, unimplemented)

Mirror `/run/sdlc/opencode-api-key`: the credential would be piped over stdin
into a tmpfs file `/run/sdlc/claude-credential`, mode 0400, uid 1001, read via
a `!cat` provider command, never an env var. `plan` reports the seam as
`{status: "approved-design-only", implemented: false}` and `autoStartBot:
false`. `probe` verifies, by metadata only, that the credential appears nowhere
but that tmpfs: not in image layers, outside tmpfs, any process env, `docker
inspect`, or logs. Until James decides, no code path writes it.

### Claude CLI installation and `orcad` availability (JAM-349, item 104)

`keith-computer` stays on the shared pinned SDLC image (`image.lock` untouched;
no new image layer; `sdlc-computer` and `authtest-computer` untouched). Because
runtime egress forbids `registry.npmjs.org` and `downloads.claude.ai`, the host
(`bin/container-computer.mjs` via `bin/lib/keith-claude.mjs`) installs a
**version-pinned, SHA-256-verified** native Linux `claude` binary from a Mac
host build cache into a root-owned, read-only path inside `keith-computer`:

- **Pinned release:** Claude Code `2.1.355` (commit
  `19164ba72eec79de40fc30ae8e6ecc23bb2584a9`, built `2026-12-22T02:55:04Z`,
  `manifest.json` SHA-256
  `88e9186ee342ce39770241ec698eaeaf13abe579e1c558c40babab834dbb7663`):
  - `linux-arm64`: SHA-256 `9122e782be1afe2477fc686d38ef821670a92d5a9ae1b7a24835bf924b4d9947` (`350545480` bytes)
  - `linux-x64`: SHA-256 `74c5538dddbdbacc701f55ada9b49f5b28790929678fcefe7e2e0c0331e48eb2` (`326361776` bytes)
- **Provenance, host cache, and atomic install:** Artifacts originate from
  Anthropic's official release CDN
  (`https://downloads.claude.ai/claude-code-releases/{version}/{platform}/claude`)
  alongside `{version}/manifest.json` and detached `{version}/manifest.json.sig`
  (signing key fingerprint `31DD DE24 DDFA B679 F42D 7BD2 BAA9 29FF 1A7E CACE`).
  Downloads run only on the Mac host with `--proto =https --tlsv1.2 --max-filesize <size>`
  (no redirects), staged via `mkdtemp` inside the `0700` cache directory
  `${XDG_CACHE_HOME:-~/.cache}/sdlc/claude/<version>/<platform>/`, verified via
  `lstat` (regular file, no symlinks, exact byte size) and streaming SHA-256, and
  stored with mode `0600` (never executable on the Mac). On install/restart, the
  installer skips re-copying when the container already holds the matching
  version and SHA-256. Otherwise it stages the file in a root-only `0700`
  directory inside the container, re-verifies exact size and `sha256sum` inside
  the container (eliminating host verify-to-copy TOCTOU), sets `root:root` /
  `0755`, and atomically moves it into place. The container never fetches
  binaries at runtime.
- **Container layout (read-only for `agent`, uid 1001):**
  - `/opt/keith-tools/` (`root:root`, `0755`)
  - `/opt/keith-tools/libexec/claude` (`root:root`, `0755`) — native binary
  - `/opt/keith-tools/version` (`root:root`, `0644`) — pinned version string
  - `/opt/keith-tools/bin/claude` (`root:root`, `0755`) — POSIX launcher that sets
    `CLAUDE_CONFIG_DIR=/run/sdlc/claude`, `DISABLE_AUTOUPDATER=1`,
    `DISABLE_TELEMETRY=1`, `DISABLE_ERROR_REPORTING=1`,
    `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`, reads
    `/run/sdlc/claude/oauth-token` into `CLAUDE_CODE_OAUTH_TOKEN` **only** for
    the exec'd `/opt/keith-tools/libexec/claude` child process, and execs it.
  - `/opt/sdlc-orca/keith-tools-path` (`root:root`, `0644`) — keith-only flag.
- **Setup-token auth boundary (supersedes `apiKeyHelper` and shared OAuth JSON):**
  The container gets its **own** long-lived token from `claude setup-token`,
  piped over stdin via `bin/keith-inject-credential.mjs` into tmpfs
  `/run/sdlc/claude/oauth-token` (dir `0700`, file `0400`, uid `1001`, tmpfs
  verified; old OAuth JSON blobs starting with `{` are refused). Nothing is
  written to `/run/sdlc/claude-credential` or `.credentials.json`. No refresh
  path exists, so the shared Mac OAuth credential is never touched or rotated.
  `CLAUDE_CONFIG_DIR=/run/sdlc/claude` keeps sessions and transcripts on tmpfs.
  `computer-supervisor.mjs` strips `CLAUDE_CODE_OAUTH_TOKEN` and
  `ANTHROPIC_API_KEY` from `orcad`'s env; `keith-observe.mjs` skips
  `CLAUDE_CODE_OAUTH_TOKEN` in `/proc/<pid>/environ` **only** when
  `/proc/<pid>/exe` is `/opt/keith-tools/libexec/claude` (while still scanning
  every process's `cmdline`, including Claude's).
- **`orcad` PATH and env wiring (keith-only):** When
  `/opt/sdlc-orca/keith-tools-path` exists, `computer-supervisor.mjs` creates
  `/run/sdlc/claude` (`0700`), prepends `/opt/keith-tools/bin` to `orcad`'s
  `PATH`, and sets `CLAUDE_CONFIG_DIR=/run/sdlc/claude`, `DISABLE_AUTOUPDATER=1`,
  `DISABLE_TELEMETRY=1`, `DISABLE_ERROR_REPORTING=1`, and
  `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`. `sdlc-computer` and
  `authtest-computer` never receive `/opt/keith-tools/` or the flag file.
- **Observability:** `plan` reports `claudeCli` metadata. `probe` and
  `keith-observe.mjs` always emit `claudeCli`, check every directory and file
  with `lstatSync` (no symlinks, `root:root`, no group/other write), require
  `ro(/opt/sdlc-orca/keith-tools-path)` for `onOrcadPath`, enforce
  `version === CLAUDE_VERSION`, and validate `/run/sdlc/claude` (exact `0700`
  tmpfs dir, `oauth-token` `0400` regular file, allowlisted runtime entries,
  no symlinks, no `.credentials.json`). `status` surfaces probe errors rather
  than swallowing them.
- **Egress unchanged:** Exact list remains `api.anthropic.com`,
  `api.github.com`, `api.linear.app`, `github.com`, `login.onorca.dev`,
  `www.onorca.dev` on TCP 443.
- **Rollback caveat:** Running `bin/container-computer.mjs --name keith-computer restart`
  re-installs `/opt/keith-tools` and `/opt/sdlc-orca/keith-tools-path`. To roll
  back, remove both paths inside `keith-computer` and run `docker restart`
  directly (or revert the commit first).

### Orca auth tmpfs guard (JAM-349)

When `orcad` restarts inside `computer-supervisor.mjs`, Orca rewrites
`<userData>/profiles/local-default/account-session.json.enc` as a regular file
on container disk, replacing the symlink to `/run/sdlc/auth/credential` (tmpfs).
`bin/lib/keith-auth-guard.mjs` keeps the credential on tmpfs behind the symlink:

- **Keith-only flag:** started by `computer-supervisor.mjs` via dynamic import
  only when `/opt/sdlc-orca/auth-guard` exists. `installKeith` and `keith-computer`
  `restart` write the flag and copy `keith-auth-guard.mjs` and
  `keith-auth-tmpfs.mjs` into `/opt/sdlc-orca/`. `sdlc-computer` and
  `authtest-computer` never receive the flag or modules and remain unchanged.
- **Boot and poll:** runs `ensureAuthDir` (from `keith-auth-tmpfs.mjs`) to create
  `/run/sdlc/auth` (`0700`, verified `tmpfs`) before `orcad` spawns, then polls
  every 1 s (`lstat`). Non-empty regular files are moved to tmpfs via
  `moveAuthToTmpfs` (`0600`) and replaced with a symlink. If the tmpfs target
  already exists with a newer `mtimeMs`, the guard prefers it, best-effort
  zero-overwrites and unlinks the disk copy, and restores the symlink.
- **Stray sibling cleanup:** each tick scans the credential's directory
  (non-recursive) for explicit backup/temp siblings of `account-session.json.enc`
  owned by `agent` and created after guard start; unrelated profile files
  (such as `profile-state.db`) are never touched.
- **Accepted risk:** polling leaves a seconds-long window (roughly 1–2 s after an
  `orcad` rewrite) where the encrypted file sits on container disk before the
  symlink is restored. James accepted this trade-off.
- **Fail-closed:** if `/run/sdlc/auth` is not on `tmpfs`, the guard does nothing
  and logs `tmpfs missing` (never falls back to disk). Migration errors are logged
  by code only and retried on the next tick without crashing the supervisor.
- **Logging:** writes one line per action to fd 3
  (`/var/log/sdlc-computer/server.stderr`) with timestamp, action, `fsType`, and
  modes only — never credential contents or byte sizes.

## 3. Egress allowlist (REQ-KEITH-03)

Not inherited from `sdlc-computer`'s additive defaults (npm, opencode.ai are
dropped). Exact hosts, TCP 443 only:

`api.anthropic.com`, `api.github.com`, `github.com`, `api.linear.app`,
`login.onorca.dev`, `www.onorca.dev`, plus `slack.com` **only** when Slack is
connected.

The two Orca account sign-in hosts (`login.onorca.dev`, `www.onorca.dev`,
exact hostnames, TCP 443 only) are Keith-only (JAM-349) and kept separate from
`EGRESS_BASE_HOSTS` so `sdlc-computer` and `authtest-computer` are unchanged.
No wildcard and no Orca relay, push or share host is allowed. The Mac pairs to
the container as the client over loopback (a published port), so Orca traffic
is inbound and `relay.onorca.dev` is never added.
`SDLC_KEITH_RELAY_HOST` is optional: unset, empty or `none` adds nothing; any
other value must be a bare hostname and is added once (wildcards, IPs,
`host.docker.internal` and `relay.onorca.dev` are refused).

`probe` fails `EGRESS_BOUNDARY` on any extra host (including wildcards and
`host.docker.internal`), on Slack present while disconnected, or when
enforcement, DNS resolution, arbitrary-public denial, host-network denial or
IPv6 denial is not proven. Adding a host therefore requires editing the
acceptance test's host list in a reviewed PR; no flag or env var can widen it
(`SDLC_EGRESS_ALLOW_HOSTS` stays refused).

## 4. `keith-in-container-checks` (REQ-KEITH-04)

`container-computer.mjs checks --name keith-computer` runs each check as a
separate structured command (`{check, argv, environment}`) through an injected
executor, and emits one record per requirement, the JAM-359 proof shape:

`{requirement, check, environment, command, exitCode, status, assertions, evidence}`

`status` is PASS only when `exitCode === 0` and `assertions.verified === true`.
A missing exit code is recorded as `exitCode: null`, FAIL. The run exits 1 if
any record fails; it still emits all records. No record, no proof.

| requirement           | check               | where          | evidence                                                                                     |
| --------------------- | ------------------- | -------------- | -------------------------------------------------------------------------------------------- |
| REQ-KEITH-04-LINEAR   | linear-read         | keith-computer | read a known issue                                                                           |
| REQ-KEITH-04-INBOX    | mail-inbox          | keith-computer | Orca mail inbox lists                                                                        |
| REQ-KEITH-04-MAIL     | patricia-roundtrip  | keith-computer | send to Patricia, reply matches this run's correlation id (stale reply = FAIL)               |
| REQ-KEITH-04-LIST     | item-list           | keith-computer |                                                                                              |
| REQ-KEITH-04-ADD      | item-add            | keith-computer |                                                                                              |
| REQ-KEITH-04-COMMENT  | item-comment        | keith-computer |                                                                                              |
| REQ-KEITH-04-READ     | vault-read          | keith-computer | read file under `/vault/agentic-sdlc`                                                        |
| REQ-KEITH-04-WRITE    | vault-write-refused | keith-computer | write returns EROFS                                                                          |
| REQ-KEITH-04-AUTH     | only-app-token      | keith-computer | section 2 probe                                                                              |
| REQ-KEITH-04-WORKER   | contained-worker    | keith-computer | starts worker with `--on sdlc-computer`; evidence target must be `sdlc-computer`, not `host` |
| REQ-KEITH-04-ROLLBACK | mac-rollback        | host           | section 5 dry run, run on the Mac                                                            |

Slack disabled yields no extra record and no hidden credential fetch.

## 5. Rollback (REQ-KEITH-05)

Rollback is Mac-owned: it must not depend on the container that is being
rolled back. Procedure (`container-computer.mjs rollback --name keith-computer
--host-confirmed`, run on the Mac):

1. Refuse from inside a container, or without `--host-confirmed`
   (`HOST_CONFIRMATION_REQUIRED`, nothing executed).
2. Stop Keith's service on `keith-computer` (stop loopback transport on
   17688/17689, stop the container). Never touch `sdlc-computer`, its state
   dir, ports or volumes.
3. **Preserve** the bot home. Rollback never deletes it. Destroying the
   `keith-computer` container (`destroy`) is a separate explicit step that
   also leaves bot home and the vault alone.
4. Restore the original Mac bot, once, only after step 2 is confirmed
   stopped, so two Keiths never run at once (duplicate mail/Linear writes).
5. Report `{environment: "host", stopped, originalMacBotRestored,
preservedBotHome, sdlcComputerUnchanged}`; the `mac-rollback` check in
   section 4 requires all true.

Cutover to keith-computer is the reverse and is gated on James's Claude
credential decision; until then Keith stays on the Mac.

## Implementation notes for the follow-up PR

- Done: all cases promoted from `red` to `it`.
- Locked paths (`.github/workflows/**`, `.sdlc/**`, `rules/**`, grant files)
  are not needed; if CI wiring is wanted it goes in an admin patch under `patches/`.
- Publish only via `bin/push-from-container.sh` or `sdlc pr open`.
