# Antigravity contained as planner, watcher and fix roles (JAM-381)

Ticket: [JAM-381](https://linear.app/james-miller-home-lab/issue/JAM-381)

This is a plan document only. It changes no code, no image, and no configuration;
the later build tickets listed under [Files to change](#files-to-change) do the
work. The goal is that the Antigravity CLI (`agy` `1.6.1`, models `gemini-neon`
and `gemini-helium`) runs **contained** in a dedicated paired container computer
(`antigravity-computer`) as `planner`, `fix-planner`, `watcher`, and
`fix-builder` roles, following the same containment architecture that Pi+GLM
uses in `sdlc-computer` ([docs/computer.md](computer.md)) instead of being
host-placement-only as today (`src/lib/sdlc-config.js` currently allows
`antigravity` only for `host` placement).

Everything below aligns with the existing containment mechanisms in this repo:

- image build, multi-arch publication, and admin `image.lock` + `gate.yml`
  pinning: `image/Dockerfile`, `image/install-gitleaks.mjs`,
  [image/README.md](../image/README.md), and [docs/computer.md](computer.md);
- tmpfs-only credential injection: `CLAUDE_WRITE` in
  [bin/lib/keith-host.mjs](../bin/lib/keith-host.mjs) and `SECRET_WRITE` /
  `credentialPlan` in [src/commands/recipe.js](../src/commands/recipe.js);
- paired container computer profiles and lifecycle:
  [bin/container-computer.mjs](../bin/container-computer.mjs) and `profileFor`
  in [bin/lib/keith-computer.mjs](../bin/lib/keith-computer.mjs);
- fail-closed egress:
  [recipes/mac-docker/entrypoint.sh](../recipes/mac-docker/entrypoint.sh) and
  [image/egress-allow](../image/egress-allow);
- fail-closed placement config:
  [src/lib/sdlc-config.js](../src/lib/sdlc-config.js),
  [bin/lib/start-agent.mjs](../bin/lib/start-agent.mjs),
  [docs/config.md](config.md), and
  [docs/protected-paths.md](protected-paths.md).

## Fixed inputs (James, 2026-12-22)

The six design decisions below are fixed inputs approved by James; build tickets
must implement them directly rather than re-opening them:

1. **CLI and version:** standalone `agy` `1.6.1` (not npm; the Mac has a
   standalone Mach-O arm64 binary at `~/.local/bin/agy`). Slice A locates the
   official Linux `amd64` and `arm64` releases of `agy` `1.6.1` and pins each
   architecture's SHA-256 digest.
2. **Egress endpoints:** confirmed by the live probe; drop
   `storage.googleapis.com` / telemetry if `agy` works without it.
3. **Config location:** `.sdlc/agents.json` in the repository, admin-landed by
   Patricia (`.sdlc/**` is a locked path under
   [docs/protected-paths.md](protected-paths.md)).
4. **Role-to-model assignment (container placement):** `gemini-neon` at effort
   `medium` for `planner` and `fix-planner`; `gemini-helium` at effort `medium`
   for `watcher` and `fix-builder`. Both models are approved for `container`
   placement.
5. **Row shape:** one config row per role, unique by `role`.
6. **Keychain item:** `sdlc-antigravity-credential`.

Only the genuinely unverified CLI runtime details (official Linux release
URLs/digests, exact auth mechanism, filesystem write paths, and confirmed
endpoint set) remain under [Open questions](#open-questions) to be resolved by
the pre-build live probe.

## Image

The standalone `agy` `1.6.1` binary is installed directly into the sdlc image
next to Pi so contained workers run with zero host mounts and zero runtime
downloads.

Install step added to `image/Dockerfile`:

```dockerfile
# Pinned, checksum-verified agy 1.6.1 for contained planner/watcher/fix roles.
# Fail closed on unsupported architecture, download error, or sha256 mismatch.
COPY image/install-antigravity.mjs /tmp/install-antigravity.mjs
RUN node /tmp/install-antigravity.mjs /usr/local/bin && rm /tmp/install-antigravity.mjs
```

`image/install-antigravity.mjs` (new) follows the exact pattern of
`image/install-gitleaks.mjs`, including **per-architecture pinning**:
`.github/workflows/image.yml` builds, tests, and publishes both `amd64` (`x64`)
and `arm64`, so the script hard-codes `VERSION = '1.6.1'` and separate `SHA256`
records for Linux `x64` and Linux `arm64` official release artifacts (standalone
binary/archive, never npm). The installer:

- accepts HTTPS URLs only;
- verifies the SHA-256 digest of the downloaded bytes **before** any extraction
  or installation;
- installs `/usr/local/bin/agy` at mode `0755` owned `0:0` (read-only for
  `agent`);
- exits nonzero with nothing installed on an unsupported architecture, download
  failure, or digest mismatch.

The download runs **only at image build time, never at container runtime**.
`image/test-image.sh` verifies `agy --version` exits 0 printing `1.6.1` on both
architectures under `--network=none` and confirms `/usr/local/bin/agy` is owned
by root and not writable by `agent`.

Trade-off: baking `agy` into the shared pinned image includes the binary in all
containers derived from that image (where Antigravity egress is dropped anyway).
This is accepted in exchange for one reproducible, mount-free, no-runtime-fetch
image. The base image `node:22.19.0-slim@sha256:4a4884e8a...` stays unchanged,
and no host config, credentials, or working tree ever enter the build context.

Rebuild path (admin step, Patricia lands): Slice A's PR edits only
`image/Dockerfile`, `image/install-antigravity.mjs`, and `image/test-image.sh`.
Once `.github/workflows/image.yml` passes on both `amd64` and `arm64` and
publishes the multi-arch index to
`ghcr.io/jamesmillerblog/agent-tools/sdlc:sha-<sha>`, Patricia updates
`image.lock` and `.github/workflows/gate.yml` together through her authorized
image-release path (per [docs/computer.md](computer.md) and
[docs/protected-paths.md](protected-paths.md)). Until that pin bump lands, the
change is inert in CI.

## Credential

The Antigravity credential is **tmpfs-only inside the container**, re-injected
from the macOS Keychain by the host injector, and never baked into the image, a
volume, a repository, a `docker run` argument, or a container environment
variable.

- **Dedicated tmpfs mount and permissions.** `/run/sdlc` remains
  `rw,noexec,nosuid,size=1m,mode=0700` for core recipe secrets (`token`, `repo`,
  `private-terms`, attestation). Because redirecting CLI state/caches onto a
  1 MiB tmpfs would exhaust space (`ENOSPC`), `antigravity-computer` mounts a
  dedicated `/run/sdlc/antigravity` tmpfs (`rw,noexec,nosuid,size=64m,mode=0700`,
  matching the 64 MiB cap in `keith-computer.mjs`). The credential lands at
  `/run/sdlc/antigravity/credential` (dir `0700`, file `0400`, uid `1001`, gid
  `1001`), written by a **dedicated `CLAUDE_WRITE`-style tmpfs-checked writer**
  (not `SECRET_WRITE`, which writes flat `/run/sdlc/<name>` at mode `0600`).
  The writer pipes the value over `docker exec -i` stdin, verifies
  `stat -f -c %T` reports `tmpfs` on both `/run/sdlc` and
  `/run/sdlc/antigravity`, creates the `0700` dir owned `1001:1001`, performs
  atomic `mktemp` + `chmod 0400` + `chown 1001:1001` + `mv`, and writes a
  mode-`0444` delivery marker. When the container exits, the tmpfs is destroyed.
- **Two-step Keychain bootstrap vs lifecycle host injector.**
  1. *One-time operator bootstrap (manual, never a lifecycle path):* James
     stores the Antigravity credential in macOS Keychain item
     `sdlc-antigravity-credential` (via a stdin-only helper or
     `security add-generic-password`; never passed on argv, never logged,
     refusing malformed blobs if a setup-token format is confirmed by the
     probe).
  2. *Lifecycle host injector (`recipe create`, `refresh-token`,
     `container-computer refresh`):* the host reads
     `/usr/bin/security find-generic-password -s sdlc-antigravity-credential -w`
     and pipes it over `docker exec -i` stdin into
     `/run/sdlc/antigravity/credential`. Each computer gets only its own
     provider credential: `credentialPlan(instance)` denies
     `antigravity-computer` the OpenCode key (`sdlc-opencode-api-key`) and
     denies `sdlc-computer` / `keith-computer` / `authtest-computer` the
     Antigravity credential.
- **Rotation and refresh cadence.** Re-injection runs on the existing
  `watchToken` cadence in [src/lib/refresh-watch.js](../src/lib/refresh-watch.js):
  every ~40–45 minutes alongside the GitHub App installation token (plus
  immediately on container restart or manual `sdlc recipe refresh-token`).
  `retryMs = 60_000` is the **failure retry** interval only, stopping after 5
  consecutive failures (`{stopped: "failures"}`). Rotating the credential is
  updating the Keychain item on the Mac plus running
  `sdlc recipe refresh-token` — no image rebuild or container recreation.
- **Scope and expiry.** Unlike the 1-hour repo-scoped GitHub App token, this
  credential may be a longer-lived Google account or API grant; the build
  ticket must prefer the narrowest auth route that serves `gemini-neon` and
  `gemini-helium` (API-key route on `generativelanguage.googleapis.com` over a
  broader OAuth account route if `agy` supports it) and record the chosen route.
  On expiry or missing credential, `agy` fails closed with its auth error,
  failed refreshes surface on transport `/status` and `.refresh.log`
  (timestamps and outcomes only), and nothing degrades into an unauthenticated
  or host-side run.
- **Process-scoped XDG/state redirect (never global `HOME`).** Per
  [docs/computer.md](computer.md), `orcad` requires `HOME=/home/agent` and
  persists workspaces under `/home/agent/orca/workspaces`. Changing the
  container's global `HOME` would break `orcad` and `git`. Instead, a thin
  root-owned wrapper around `agy` sets `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, and
  `XDG_CACHE_HOME` under `/run/sdlc/antigravity/` (and scopes `HOME` only to
  the `agy` subprocess if the live probe shows `agy` ignores XDG variables),
  keeping all CLI auth/session state on tmpfs.
- **Fail-closed probe gate (unverified until Slice B probe).** If the live
  probe shows `agy` `1.6.1` only accepts credentials via environment variables
  (which expose secrets to `/proc/*/environ` and `docker inspect`) or persists
  auth state outside redirectable directories, Slice B stops as a fail-closed
  redesign blocker before approval.

## Container topology

One paired container computer per harness placement. Contained Antigravity
roles run in a dedicated computer named `antigravity-computer`, separate from
`sdlc-computer` (Pi+GLM), `keith-computer`, and `authtest-computer`:

- **Profile registration:** add `antigravity-computer` to `profileFor` in
  [bin/lib/keith-computer.mjs](../bin/lib/keith-computer.mjs) (or a shared
  computer-profiles helper) with dedicated identity and non-colliding ports:
  - `name`: `antigravity-computer`
  - `kind`: `antigravity`
  - `container`: `orca-mac-docker-antigravity-computer`
  - `instance`: `antigravity-computer`
  - `transportPort`: `17708`, `controlPort`: `17709`
  - dedicated `stateDir`, `statePath`, `proofPath`, and `receiptPath` under
    `${XDG_CONFIG_HOME:-~/.config}/sdlc/computers/antigravity-computer`
- **Lifecycle:** managed through `node bin/container-computer.mjs --name antigravity-computer create|status|restart|refresh|prove|destroy`, using the same manifest-verified `orcad` runtime, loopback transport, single proof context (`/run/sdlc/proof-context.json`), and zero host bind mounts as `sdlc-computer`.
- **Isolation:** `sdlc-computer` (Pi+GLM) and `keith-computer` remain untouched.

## Egress

Contained Antigravity may reach only its own API endpoints on TCP 443, enforced
by the fail-closed iptables policy in
[recipes/mac-docker/entrypoint.sh](../recipes/mac-docker/entrypoint.sh) (all
other outbound IPv4 and all IPv6 dropped; 10-second refresher adds rotated CDN
IPs only, never removes). Because `entrypoint.sh` only fails startup when zero
hosts resolve, the live probe records per-host DNS resolution outcomes
(metadata only).

### Egress allowlist

Keep `validateComputer`'s strict ban on `SDLC_EGRESS_ALLOW_HOSTS` in
[bin/container-computer.mjs](../bin/container-computer.mjs) intact — do **not**
allow arbitrary host lists in container env. Instead:

- `dockerRunArgs` in [src/commands/recipe.js](../src/commands/recipe.js) passes
  `-e SDLC_EGRESS_BASE=/etc/sdlc/egress-allow-antigravity` **only** for the
  `antigravity-computer` instance (and `validateComputer` verifies that only
  `antigravity-computer` may carry `SDLC_EGRESS_BASE=/etc/sdlc/egress-allow-antigravity`,
  while all instances still refuse `SDLC_EGRESS_ALLOW_HOSTS`).
- [recipes/mac-docker/entrypoint.sh](../recipes/mac-docker/entrypoint.sh)
  validates `SDLC_EGRESS_BASE` against a **closed whitelist of root-owned image
  files** and fails closed on any other value:
  ```sh
  case "${SDLC_EGRESS_BASE:-/etc/sdlc/egress-allow}" in
    /etc/sdlc/egress-allow|/etc/sdlc/egress-allow-antigravity)
      EGRESS_BASE="${SDLC_EGRESS_BASE:-/etc/sdlc/egress-allow}"
      ;;
    *)
      printf '%s\n' 'egress: unsupported SDLC_EGRESS_BASE' >&2
      exit 1
      ;;
  esac
  ```
- `image/egress-allow-antigravity` (new, baked into `/etc/sdlc/egress-allow-antigravity`
  by `image/Dockerfile`) contains the shared GitHub/npm baseline **minus
  `opencode.ai`**, plus only the live-probe-confirmed Antigravity hosts.

Candidate Antigravity hosts (to be narrowed by the Slice B live probe before
Slice C lands; no wildcards):

| Host | Purpose |
| --- | --- |
| `cloudcode-pa.googleapis.com` | Gemini/Antigravity API inference endpoint (OAuth / Code Assist route) |
| `generativelanguage.googleapis.com` | Gemini API inference endpoint (API-key route, preferred if `agy` supports it) |
| `accounts.google.com` | Google account login / token exchange (only if OAuth route is required) |
| `oauth2.googleapis.com` | OAuth token refresh (only if OAuth route is required) |
| `storage.googleapis.com` | **Default-deny.** Generic GCS storage host is an exfil channel; dropped per Fixed Input #2 if `agy` works without it. Keeping it requires a sustained probe and explicit risk acceptance. |

Verification rule: each candidate host is included in
`image/egress-allow-antigravity` only after the live probe shows `agy`
answering a prompt with it allowed and failing closed with it dropped. Both
separation directions are behaviourally tested in Slice C: `antigravity-computer`
cannot reach `opencode.ai`, and `sdlc-computer` cannot reach Antigravity hosts.

## Config

Role-based placement lives in `.sdlc/agents.json` in the repository,
admin-landed by Patricia (Fixed Input #3; `.sdlc/**` is locked in
`.sdlc/protected-paths` so worker PRs cannot alter it). `bin/start-agent` reads
`.sdlc/agents.json` from the **trusted host checkout** (never from an untrusted
PR worktree) and gains `--role <role>`.

Approved initial `.sdlc/agents.json` (Fixed Inputs #4 and #5):

```json
{
  "v": 1,
  "agents": [
    {
      "role": "planner",
      "harness": "antigravity",
      "model": "gemini-neon",
      "effort": "medium",
      "placement": "container"
    },
    {
      "role": "fix-planner",
      "harness": "antigravity",
      "model": "gemini-neon",
      "effort": "medium",
      "placement": "container"
    },
    {
      "role": "watcher",
      "harness": "antigravity",
      "model": "gemini-helium",
      "effort": "medium",
      "placement": "container"
    },
    {
      "role": "fix-builder",
      "harness": "antigravity",
      "model": "gemini-helium",
      "effort": "medium",
      "placement": "container"
    },
    {
      "role": "builder",
      "harness": "pi",
      "model": "opencode/glm-5.3",
      "effort": "medium",
      "placement": "container"
    }
  ]
}
```

Validation rules (exact, **fail closed** — any invalid or missing value refuses
worker start with an error naming the offending field, never a silent default):

- `v` must be integer `1`.
- `role` must be one of `planner`, `builder`, `reviewer`, `watcher`,
  `fix-planner`, `fix-builder` and **unique across `agents`** (duplicate `role`
  rows fail closed).
- Lookup is by **`role` alone** (one row per role). Callers remain strictly
  forbidden from passing `--agent`, `--model`, or `--effort`
  ([bin/lib/start-agent.mjs](../bin/lib/start-agent.mjs)); the row determines
  `harness`, `model`, `effort`, and `placement`.
- `harness` must be in `ALLOWED_AGENTS` (`antigravity`, `pi`, `claude`).
- `model` must be an exact member of a frozen per-`(harness, placement)`
  allowlist in `src/lib/sdlc-config.js` — for `(antigravity, container)`,
  exactly `['gemini-helium', 'gemini-neon']` (exact membership, not regex-only,
  so `gemini-unknown` fails closed).
- `effort` is required on every row and must be in `ALLOWED_EFFORTS`
  (`['off', 'minimal', 'low', 'medium', 'high', 'xhigh']`, matching
  `src/lib/sdlc-config.js`; `claude` remains restricted to `medium`).
- `placement` must be `host` or `container`. A `--target` that conflicts with
  the row's `placement` or harness (e.g. `--target host` for a `container` role,
  or `--target sdlc-computer` for an `antigravity` role, or
  `--target antigravity-computer` for a `pi` role) fails closed.
- An **existing-but-invalid** `.sdlc/agents.json` (unparseable JSON or wrong
  root type) fails closed — it must not copy `loadSdlcConfig`'s fallback to
  defaults.
- When `--role` is supplied and `.sdlc/agents.json` has no row for that role,
  worker start fails closed (no silent fallback to `config.json`). When
  `--role` is omitted, legacy `config.json` behaviour continues unchanged for
  backward compatibility until callers migrate.
- Existing hard rules remain untouched: `opencode/*` and `glm` models stay
  container-only, `opencode-go` is refused everywhere, and `--agent`/`--model`/
  `--effort` caller overrides are refused everywhere.

Failing-first tests: Slice D lands `test/agents-config.test.js` (new) written
red first covering unknown harness, unknown model (`gemini-unknown`), unknown
role, unknown placement, missing/unknown effort, duplicate `role` rows,
unparseable `.sdlc/agents.json`, missing row for a dispatched `--role`,
`--target` conflicting with `placement`/harness, and caller override flags
combined with `--role`, plus green cases for all 4 Antigravity container rows
and the Pi `builder` row.

## Smoke test

Behavioural, run against a built candidate image before any pin bump:

1. **CLI starts in the container (offline).**
   `docker run --rm --network=none --user agent <candidate-image> agy --version`
   exits 0 printing `1.6.1`, and `stat -c '%u:%g %a' /usr/local/bin/agy` shows
   root-owned `0:0 755` (not writable by `agent`).
2. **Answers one prompt over real egress.** With the tmpfs credential injected
   from macOS Keychain `sdlc-antigravity-credential` by the host injector into
   `antigravity-computer`, one scripted one-shot prompt ("Reply with the single
   word: ready") through `agy` exits 0 and returns `ready`.
3. **No credential or auth state on any persistent path or env.** In the live
   container before exit: `/run/sdlc/antigravity/credential` is on `tmpfs` at
   mode `0400` uid `1001`, `docker inspect` / `docker logs` / `/proc/*/environ`
   contain no credential value, the extended `scanBotHome` scan (with exact
   `credential` filename and probe-observed Antigravity token shape,
   existence-only reporting) is clean across `/home/agent` and `/work`, and a
   `docker diff` review of the exited container shows no credential or CLI auth
   state written outside `/run/sdlc/antigravity`.
4. **Host Keychain untouched.** The host injector only calls
   `find-generic-password`; the smoke test verifies `sdlc-antigravity-credential`
   modification metadata is unchanged across a full create → prompt → exit →
   re-inject cycle and no new Keychain item is created (never printing the
   value).

## Files to change

Ticket-sized slices with behavioural proof contracts (no grep-only checks).
Order matters: **A → B → C → D → E** (no circular dependencies; Slice B's live
probe runs first against Slice A's candidate image to confirm the auth
mechanism, filesystem writes, and egress hosts before Slice C bakes the
confirmed allowlist).

**Slice A — image install (`agy` `1.6.1`).**

| File | Change |
| --- | --- |
| `image/Dockerfile` | add pinned `install-antigravity.mjs` COPY/RUN step |
| `image/install-antigravity.mjs` (new) | HTTPS-only, per-arch `SHA256` records for Linux `x64` and `arm64` of `agy` `1.6.1`, pre-extract digest verification, installs `/usr/local/bin/agy` `0755` owned `0:0`, fail closed on unsupported arch/download/mismatch |
| `image/test-image.sh` | assert `agy --version` exits 0 with `1.6.1` under `--network=none` and root-owned `0755` |
| `.github/workflows/image.yml` | **admin, Patricia lands**: multi-arch build/test/publish |
| `image.lock` & `.github/workflows/gate.yml` | **admin, Patricia lands together**: digest bump after publish |

Proposed contract: `REQ-IMG-1` `docker run --rm --network=none --user agent <image> agy --version` exits 0 with `1.6.1` on both `amd64` and `arm64` and `/usr/local/bin/agy` is `0:0 755`; `REQ-IMG-2` tampering either per-arch sha256 fails the build with nothing installed; `REQ-IMG-3` unsupported arch exits nonzero with nothing installed.

**Slice B — live probe, credential injection, and scan extension.**

| File | Change |
| --- | --- |
| live probe (first step of Slice B) | run against Slice A's candidate image: confirm `agy` `1.6.1` auth mechanism, filesystem writes (`HOME`/XDG diff + `docker diff`), confirmed endpoint list (dropping `storage.googleapis.com` if unneeded), and `sdlc-build` skill discovery |
| `src/commands/recipe.js` | add `/run/sdlc/antigravity` (`size=64m`) tmpfs mount and `credentialPlan` branch for `antigravity-computer`; read Keychain `sdlc-antigravity-credential`; dedicated `CLAUDE_WRITE`-style stdin writer to `/run/sdlc/antigravity/credential` (`0400`, uid `1001`) at create and on `watchToken` refresh cadence |
| `bin/lib/antigravity-provider.mjs` (new) | credential-free provider config + root-owned `agy` wrapper setting `XDG_*` (and process-scoped `HOME` if probe requires) under `/run/sdlc/antigravity/` |
| `bin/lib/keith-host.mjs` | extend `CREDENTIAL_NAME` / `CREDENTIAL_SHAPE` in `scanBotHome` with exact `credential` filename and probe-observed token shape (existence-only, never content) |

Proposed contract: `REQ-CRED-1` fresh-container injection produces `tmpfs` `/run/sdlc/antigravity/credential` at `0400` uid `1001` inside `0700` dir; `REQ-CRED-2` extended `scanBotHome` + `docker diff` + `inspect`/`logs`/`environ` scans find zero credential or auth state outside `/run/sdlc/antigravity` after one answered prompt; `REQ-CRED-3` `agy` fails closed when `/run/sdlc/antigravity/credential` is absent; `REQ-CRED-4` after 5 consecutive refresh failures `watchToken` stops with `{stopped: "failures"}` and manual `sdlc recipe refresh-token` restores service.

**Slice C — `antigravity-computer` profile and egress scope.**

| File | Change |
| --- | --- |
| `bin/lib/keith-computer.mjs` | register `antigravity-computer` in `profileFor` (ports `17708`/`17709`, container `orca-mac-docker-antigravity-computer`, dedicated state/proof/receipt paths) |
| `bin/container-computer.mjs` | support `--name antigravity-computer` lifecycle (`create`/`status`/`restart`/`refresh`/`prove`/`destroy`); keep `SDLC_EGRESS_ALLOW_HOSTS` refused for all instances; allow `SDLC_EGRESS_BASE=/etc/sdlc/egress-allow-antigravity` only for `antigravity-computer` |
| `src/commands/recipe.js` | pass `-e SDLC_EGRESS_BASE=/etc/sdlc/egress-allow-antigravity` in `dockerRunArgs` only for `antigravity-computer` |
| `recipes/mac-docker/entrypoint.sh` | closed whitelist for `SDLC_EGRESS_BASE` (`/etc/sdlc/egress-allow` or `/etc/sdlc/egress-allow-antigravity`; anything else exits 1) |
| `image/egress-allow-antigravity` (new) | shared baseline minus `opencode.ai`, plus Slice B probe-confirmed Antigravity hosts |
| `image/Dockerfile` | `COPY image/egress-allow-antigravity /etc/sdlc/egress-allow-antigravity` (plus rebuilt entrypoint layer) |
| `recipes/mac-docker/containment-test.sh` | two-way egress isolation probes + invalid `SDLC_EGRESS_BASE` refusal test |

Proposed contract (against rebuilt candidate image): `REQ-EG-1` from `antigravity-computer`, every allowlisted host connects on TCP 443 while `opencode.ai` and a non-allowlisted public host are dropped (per-host resolution outcomes recorded, metadata only); `REQ-EG-2` from `sdlc-computer`, Antigravity hosts are dropped; `REQ-EG-3` starting the image with `SDLC_EGRESS_BASE=/tmp/evil` exits nonzero at entrypoint startup.

**Slice D — fail-closed `.sdlc/agents.json` and role-aware launcher.**

| File | Change |
| --- | --- |
| `.sdlc/agents.json` (new) | **admin, Patricia lands** (locked path): initial 5-row role map (4 Antigravity roles + Pi `builder`) |
| `src/lib/sdlc-config.js` | fail-closed `.sdlc/agents.json` loader/validator (unique `role`, frozen `(harness, placement)` model allowlist including `gemini-helium`/`gemini-neon`, `ALLOWED_EFFORTS`, no silent fallback on invalid JSON) |
| `bin/lib/start-agent.mjs` | add `--role <role>`, read `.sdlc/agents.json` from trusted checkout, enforce `placement`/target/harness agreement, keep `--agent`/`--model`/`--effort` caller overrides refused |
| `test/agents-config.test.js` (new) & `test/start-agent.test.js` | failing-first refusal cases + valid Antigravity container resolution |
| `docs/config.md` & `docs/computer.md` | document `.sdlc/agents.json`, `--role`, and `antigravity-computer` next to `sdlc-computer` |

Proposed contract: `REQ-CFG-1` every invalid field, duplicate `role`, unparseable `.sdlc/agents.json`, missing role row, conflicting `--target`, and caller override flag exits nonzero naming the offending field; `REQ-CFG-2` valid `--role planner|fix-planner|watcher|fix-builder` dispatches resolve to `antigravity` with the exact Fixed Input #4 model/effort on `antigravity-computer`.

**Slice E — end-to-end smoke test and runbook.**

| File | Change |
| --- | --- |
| `image/test-image.sh` | step 1 of [Smoke test](#smoke-test) |
| `recipes/mac-docker/containment-test.sh` | steps 2–4 (one-prompt answer, zero persistent credential/auth state, Keychain metadata untouched) |
| `docs/computer.md` | operator runbook for `antigravity-computer` |

Proposed contract: `REQ-SMOKE-1` full 4-step smoke sequence exits 0 end to end; a failing leg exits nonzero naming the leg.

## Open questions

Only genuinely unverified pre-build items remain (all six prior policy
questions are resolved under [Fixed inputs](#fixed-inputs-james-2026-12-22)):

1. **Official Linux `amd64` and `arm64` release URLs and SHA-256 digests for
   `agy` `1.6.1`.** Must be verified on the Mac host and written into Slice A's
   proof contract before Slice A build starts.
2. **Live-probe runtime findings for `agy` `1.6.1` (Slice B first step):**
   - Exact auth mechanism: confirm `agy` supports request-time file auth from
     `/run/sdlc/antigravity/credential` (and whether the narrower API-key route
     works for `gemini-neon`/`gemini-helium`). If `agy` only supports env-var
     auth, stop and redesign before Slice B proceeds.
   - Exact filesystem writes: confirm whether `XDG_*` redirection under
     `/run/sdlc/antigravity/` captures all auth/session files or whether the
     `agy` wrapper must also set a process-scoped `HOME`.
   - Exact required endpoint list: confirm which candidate hosts are contacted
     and verify `storage.googleapis.com` can be dropped.
   - Skill discovery path: confirm whether `agy` needs
     `skills/worker/sdlc-build/SKILL.md` installed at a specific path in the
     image.
