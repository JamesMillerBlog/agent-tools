# keith-computer runbook (JAM-358, Keith item 90)

Operator steps for the Mac. Nothing here is run by CI or by a worker. The design and the
requirement text live in `docs/keith-computer-design.md`; the executable contract is
`test/keith-computer-spec.test.js`.

## Inputs (environment, never committed)

| variable                           | meaning                                                      |
| ---------------------------------- | ------------------------------------------------------------ |
| `SDLC_KEITH_BOT_HOME`              | absolute host path of Keith's bot home (the one writable bind) |
| `SDLC_KEITH_VAULT_ROOT`            | absolute host path of the vault root (only `Projects/agentic-sdlc` is mounted, read-only) |
| `SDLC_KEITH_RELAY_HOST`            | **optional**; leave unset (or `none`) and no relay host is allowed. Any other value must be a bare hostname and is added to the egress allowlist |
| `SDLC_KEITH_SLACK_CONNECTED`       | `1` only when Slack is connected (adds `slack.com`)          |
| `SDLC_KEITH_MAC_BOT_RESTORE_ARGV`  | JSON argv that restarts the original Mac bot (rollback only) |

`--bot-home PATH` and `--vault-root PATH` on `create` override the first two.

Why the relay host is optional: the Mac pairs to the container computer as the client over
loopback (a published port), so Orca traffic is inbound and the container needs no Orca egress.
`relay.onorca.dev` is the Mac's own relay: never pass `relay.onorca.dev` (the plan and probe
refuse it, along with wildcards, IPs and `host.docker.internal`). Leave the variable unset.

## Create and prove

```sh
# 1. Pure plan: identity, ports, paths, mounts, egress. No I/O. Refuses on collision.
node bin/container-computer.mjs plan --name keith-computer

# 2. Create the container, install the runtime, pair. Scans bot home for credentials first
#    and refuses to mount it if the scan fails. sdlc-computer is not touched.
node bin/container-computer.mjs create --name keith-computer

# 3. Inject the Claude credential: STDIN ONLY, into tmpfs /run/sdlc/claude/oauth-token
#    (dir 0700, file 0400, uid 1001). Put YOUR credential command on the left of the pipe.
#    The script never reads the Keychain, an env var or a file itself, and prints nothing
#    about the value.
<your command that prints the credential to stdout> | node bin/keith-inject-credential.mjs
#    tmpfs is cleared by a container restart: re-run this step after any restart.

# 4. Credential, mount and egress probe (REQ-KEITH-02/03). Exit 0 = PASS.
node bin/container-computer.mjs probe --name keith-computer

# 5. Machine-run checks, one record per requirement (REQ-KEITH-04). Exit 0 = every PASS.
node bin/container-computer.mjs checks --name keith-computer

# 6. Rollback dry run on the Mac (REQ-KEITH-05). Executes nothing, deletes nothing.
node bin/container-computer.mjs rollback --name keith-computer --host-confirmed --dry-run
```

## Orca account sign-in (memory-only, JAM-349)

`keith-computer`'s reviewed egress allowlist adds exactly `login.onorca.dev` and
`www.onorca.dev` (TCP 443 only; no wildcard, no relay/push/share hosts) so a human
can sign in. `sdlc-computer` and `authtest-computer` are unchanged.

```sh
# After a human signs in, move account-session.json.enc to /run/sdlc/auth/credential
# (dir 0700, file 0600, verified tmpfs via stat -f) and replace it with a symlink.
# Prints names/modes only, never contents. Idempotent.
docker exec --user agent orca-mac-docker-keith-computer node /opt/sdlc-orca/keith-auth-tmpfs.mjs

# After a container restart (tmpfs is cleared), recreate /run/sdlc/auth (0700) without
# creating any credential so orcad has a writable symlink target.
docker exec --user agent orca-mac-docker-keith-computer node /opt/sdlc-orca/keith-auth-tmpfs.mjs --ensure

# Scan Orca profile and userData files (raw bytes, including SQLite).
# Prints only file path, match kind and count; exit 1 if anything matches outside
# /run/sdlc/auth/credential.
docker exec --user agent orca-mac-docker-keith-computer node /opt/sdlc-orca/keith-profile-scan.mjs --root /home/agent/.config/orca
```

Each command prints JSON and sets its exit code (0 pass, 1 refused or failed, 2 usage).
`keith-computer` is proven with `probe` and `checks`; the GLM `prove` operation is for
`sdlc-computer` only and refuses `--name keith-computer`.

### Auth tmpfs guard (automatic on `keith-computer`, JAM-349)

When `keith-computer` is installed or restarted via `bin/container-computer.mjs`,
it copies `keith-auth-guard.mjs`, `keith-auth-tmpfs.mjs`, and the updated
`computer-supervisor.mjs` into `/opt/sdlc-orca/` and writes the flag file
`/opt/sdlc-orca/auth-guard`. `sdlc-computer` and `authtest-computer` do not get
the flag or guard modules.

- **What it does:** at supervisor boot (before `orcad` spawns), it runs
  `ensureAuthDir` to create `/run/sdlc/auth` (`0700`, verified `tmpfs`). It then
  polls every 1 s: if `orcad` replaced the symlink with a non-empty regular file,
  it migrates the file back to `/run/sdlc/auth/credential` (`0600`) and restores
  the symlink (preferring the newer `mtimeMs` if both exist, zero-overwriting and
  unlinking the older disk copy). It also removes stray backup/temp siblings of
  `account-session.json.enc` owned by `agent` and created after the guard started.
- **Disk window:** there is an accepted seconds-long window (about 1–2 s) after
  an `orcad` rewrite where the encrypted file exists on container disk before the
  guard restores the symlink.
- **Deploying requires a container restart:** running
  `node bin/container-computer.mjs restart --name keith-computer` deploys the
  guard and restarts the container, which wipes all of `/run/sdlc` (tmpfs).
  Because both the Orca sign-in (`/run/sdlc/auth/credential`) and the Claude
  setup-token (`/run/sdlc/claude/oauth-token`) live on `tmpfs`, **every
  container restart requires a new James Orca sign-in and Claude token
  re-injection:**
  1. Restart the container (if not already restarted):
     `node bin/container-computer.mjs restart --name keith-computer`
  2. Have James complete a fresh Orca account sign-in in the container (if the
     auth guard is disabled, also run
     `docker exec --user agent orca-mac-docker-keith-computer node /opt/sdlc-orca/keith-auth-tmpfs.mjs`).
  3. Re-inject the Claude setup-token via stdin (step 3 above):
     `<your command that prints the token> | node bin/keith-inject-credential.mjs`
  4. Re-run `node bin/container-computer.mjs probe --name keith-computer` (exit 0 = PASS).
     Before step 3 is run, the probe still passes with `claudeCredential: "absent"`
     as long as `/run/sdlc/claude` contains only allowlisted Orca/CLI runtime files.
- **Reading the log:** guard lines go to `/var/log/sdlc-computer/server.stderr`
  (timestamp, action, `fsType`, and modes only — never contents or byte sizes):
  ```sh
  docker exec orca-mac-docker-keith-computer grep auth-guard /var/log/sdlc-computer/server.stderr
  ```
  If `/run/sdlc/auth` is not on `tmpfs`, the guard logs `tmpfs missing` and does
  not fall back to disk.
- **Disabling the guard:** remove `/opt/sdlc-orca/auth-guard` and restart the
  container (remember a container restart wipes `/run/sdlc`):
  ```sh
  docker exec orca-mac-docker-keith-computer rm -f /opt/sdlc-orca/auth-guard
  ```
  Note: the next `installKeith` or `restart --name keith-computer` writes the
  flag file again.

### `/run/sdlc/claude` (`CLAUDE_CONFIG_DIR`) probe allowlist (JAM-349)

`probe` validates `/run/sdlc/claude` by `lstat` metadata only (name, type, full
mode bits `mode & 0o7777`, uid, gid, nlink, size — never file contents):

- Directory `/run/sdlc/claude`: `tmpfs`, exact mode `0700` (no setuid/setgid/sticky
  bits), uid `1001`, gid `1001`, `nlink >= 2`, not a symlink.
- Optional token file: `oauth-token` (regular file, not symlink, exact mode
  `0400`, uid `1001`, gid `1001`, `nlink === 1`, size `<= 1 MiB`). When absent,
  `probe` reports `claudeCredential: "absent"` (not a `CREDENTIAL_BOUNDARY` failure).
- Allowlisted regular files (not symlink, exact mode `0600`, uid `1001`, gid `1001`,
  `nlink === 1`, size `<= 1 MiB`):
  - Orca-written at startup: `keybindings.json`, `orca-agent-view.json`, `settings.json`
  - Claude CLI runtime files: `settings.local.json`, `.claude.json`, `history.jsonl`
- Allowlisted subdirectories (not symlink, exact mode `0700`, uid `1001`, gid `1001`,
  `nlink >= 2`): `projects`, `sessions`, `session-env`, `todos`, `plans`, `cache`,
  `statsig`, `shell-snapshots`, `debug`, `file-history`, `telemetry`, `plugins`,
  `ide`, `backups`.
- Total size / walk bound: a bounded `lstat`-only walk (never follows symlinks,
  never reads file contents) fails closed if total size exceeds `64 MiB` or if
  more than `10,000` entries are encountered.
- Residual risk (documented, not recursed): contents of the allowlisted
  subdirectories are **unvalidated**. Because the entire `/run/sdlc/claude`
  directory lives on `tmpfs` and is owned by `agent` (uid `1001`), which can
  already read the token, recursive content validation would add cost without
  creating a real security boundary.
- Top-level deviations fail closed with `CREDENTIAL_BOUNDARY` (unknown names,
  symlinks, hard links on regular files, setuid/setgid/sticky or wrong mode bits,
  wrong uid/gid, oversized files `> 1 MiB`, total dir size `> 64 MiB` or walk
  bound exceeded, `.credentials.json`, `*.pem`, `*key*` other than
  `keybindings.json`, `sk-ant*`, and `*oauth*` other than `oauth-token`).

### Probe process context and workspace

`probe` must run the `observe` step as a child of Orca's supervised runtime. A fresh
`docker exec --user agent` inherits Docker's default capability bounding set, not the
empty bounding set enforced on the runtime; it is not a valid observer context.
The capability checks remain strict: both effective and bounding sets must be empty.

The host collector lists projects in the paired `keith-computer` environment. If bot
home is absent, it registers the existing mount as a **folder**, not a Git repository:

```sh
orca repo add --environment keith-computer --path /home/agent/bot-home --kind folder --json
```

This registration is retained and reused on later probes (no checkout or new bind).
The collector creates a temporary terminal with `--environment keith-computer` and
`--worktree path:/home/agent/bot-home`, runs the observer there, and retrieves only its
per-run JSON and exit files using fixed Docker `cat` argv. It polls at most 90 times
with 500 ms between unsuccessful reads; missing/nonzero exit or malformed output
fails closed. Terminal closure and metadata-file removal are attempted on success
and failure, including polling exhaustion. No terminal is focused or kept open.
The root-side `scan-fs` and stdin-only `scan-stdin` steps still use Docker exec as
root: those scan container-wide metadata, not the observer's capability context.

Operator acceptance remains required: run the probe against the paired live computer,
confirm `effectiveCaps` and `boundingCaps` are zero, and confirm repeated probes reuse
the folder workspace without leaving terminals behind. Unit tests use injected
runners and do not prove live pairing, folder registration or capability inheritance.

### Check execution context

By default, every container check runs as the supervised user in an Orca terminal
on paired `keith-computer`, with `--worktree path:/work/agent-tools`. That workspace
must already exist. The host creates the terminal with `--keep-open`, sends the runner
command with `terminal send --enter`, and closes that exact handle on success or failure.
No terminal is focused. `--keep-open` prevents worker teardown from interrupting the
check before explicit cleanup; it does not leave completed check terminals open.

Runner JSON and process exit code go to private `/tmp/sdlc-check-<correlation>-<uuid>`
files in the container. Only fixed Docker `cat`/`rm` argv retrieve and remove them.
Polling uses Node timers, up to 660 reads with 500 ms between unsuccessful reads;
each host subprocess has a 15-second bound. Missing/invalid exit files, malformed
JSON, terminal failures, and cleanup failures produce FAIL, never automatic fallback.
The runner's reported exit code remains authoritative when its wrapper exits zero;
an unconfigured check with `exitCode: null` therefore stays FAIL. Each record carries
the run correlation ID, separately from Patricia's reply correlation evidence.

Explicit diagnostic fallback preserves direct Docker execution (without Orca runtime
context, so Orca-dependent checks can fail):

```sh
node bin/container-computer.mjs checks --name keith-computer --docker-exec
```

Host rollback stays host-owned. Credential/mount probing and built-in vault checks
remain unchanged; container checks, including credential and vault checks, use the
same runner under supervised context by default.

### Check configuration

Checks that depend on Keith's own tooling read argv from `keith-checks.json` in bot home
(`/home/agent/bot-home/keith-checks.json` inside the container):

```json
{
  "linear-read": { "argv": ["orca", "linear", "issue", "JAM-358", "--json"], "expectStdout": "JAM-358" },
  "patricia-roundtrip": { "argv": ["<send to Patricia and wait for reply>", "{{correlationId}}"], "expectStdout": "{{correlationId}}" },
  "item-list": { "argv": ["<list items>"] },
  "item-add": { "argv": ["<add item>"] },
  "item-comment": { "argv": ["<comment on item>"] },
  "contained-worker": { "argv": ["orca", "orchestration", "worker-start", "--on", "{{on}}", "..."], "expectStdout": "\"target\"\\s*:\\s*\"sdlc-computer\"" }
}
```

An unconfigured check records `exitCode: null`, FAIL. `mail-inbox` defaults to
`orca orchestration inbox --limit 5 --json`; `vault-read`, `vault-write-refused` and
`only-app-token` are built in. The reply in `patricia-roundtrip` must carry this run's
correlation id; a stale reply is FAIL.

## Rollback (REQ-KEITH-05)

Mac-owned: it never depends on the container being rolled back.

```sh
node bin/container-computer.mjs rollback --name keith-computer --host-confirmed
```

1. Refused (`HOST_CONFIRMATION_REQUIRED`, nothing executed) from inside a container or without `--host-confirmed`.
2. Stops Keith only: the loopback transport on 17688/17689, then `docker stop` of
   `orca-mac-docker-keith-computer`, then confirms `Running=false`. `sdlc-computer`, its
   state directory, ports and volumes are never referenced.
3. Preserves the bot home. Rollback deletes nothing. `destroy --name keith-computer` is a
   separate explicit step and also leaves bot home and the vault alone.
4. Only after step 2 is confirmed, runs `SDLC_KEITH_MAC_BOT_RESTORE_ARGV` once to restore the
   original Mac bot, so two Keiths never run at once.
5. Reports `{environment: "host", stopped, originalMacBotRestored, preservedBotHome, sdlcComputerUnchanged}`.

If the stop is not confirmed, the Mac bot is **not** restarted and the run exits 1.
