# Antigravity contained as planner, watcher and fix roles (JAM-381)

Ticket: [JAM-381](https://linear.app/james-miller-home-lab/issue/JAM-381)

This is a plan document only. It changes no code, no image and no configuration;
the later build ticket(s) listed under [Files to change](#files-to-change) do the
work. The goal is that the Antigravity CLI (models `gemini-helium` and
`gemini-neon`) can run **contained** in the sdlc container as planner, watcher
and fix roles, exactly the way Pi+GLM already does per
[docs/computer.md](computer.md), instead of being host-placement-only as today
(`src/lib/sdlc-config.js` allows `antigravity` only for `host` placement).

Everything below follows the existing containment patterns that are already
live for Pi+GLM and Keith:

- image build and publication: `image/Dockerfile`, [image/README.md](../image/README.md),
  and the admin `image.lock` pin step ([JAM-373](https://linear.app/james-miller-home-lab/issue/JAM-373),
  [PR #122](https://github.com/JamesMillerBlog/agent-tools/pull/122));
- tmpfs credential injection: `SECRET_WRITE` / `CLAUDE_WRITE` in
  [src/commands/recipe.js](../src/commands/recipe.js) and
  [bin/keith-inject-credential.mjs](../bin/keith-inject-credential.mjs)
  ([JAM-349](https://linear.app/james-miller-home-lab/issue/JAM-349),
  [PR #114](https://github.com/JamesMillerBlog/agent-tools/pull/114));
- fail-closed egress: [recipes/mac-docker/entrypoint.sh](../recipes/mac-docker/entrypoint.sh)
  with [image/egress-allow](../image/egress-allow);
- fail-closed placement config: [src/lib/sdlc-config.js](../src/lib/sdlc-config.js)
  and [docs/config.md](config.md) ([PR #99](https://github.com/JamesMillerBlog/agent-tools/pull/99)).

What I could not verify from inside this container (egress allowlist blocks
Google hosts; Linear is not connected here) is marked honestly under
[Open questions](#open-questions) and must be confirmed before the image slice
lands.

## Image

The Antigravity CLI must be installed in the sdlc image itself, next to the
already-contained Pi CLI, so container workers can run it without any host
mount or post-hoc bootstrap.

Install step, added to `image/Dockerfile` (the only image file the build
ticket touches):

```dockerfile
# Pinned, checksum-verified Antigravity CLI for contained planner/watcher/fix
# roles. Fail closed if absent or the checksum mismatches.
COPY image/install-antigravity.mjs /tmp/install-antigravity.mjs
RUN node /tmp/install-antigravity.mjs /usr/local/bin && rm /tmp/install-antigravity.mjs
```

`image/install-antigravity.mjs` (new) mirrors the existing
`image/install-gitleaks.mjs` pattern, including its **per-architecture
pinning**: [.github/workflows/image.yml](../.github/workflows/image.yml)
builds, tests and publishes **both amd64 and arm64**, so a single
artifact/checksum cannot work — the build ticket must not pin "one
artifact, one sha256". The script hard-codes one `SHA256` record per
architecture — the official linux `amd64` and linux `arm64` artifacts of
the same version, each with its own sha256 — and exits nonzero with
nothing installed on an unsupported architecture, a missing download, or
a digest mismatch, exactly like the gitleaks record. The download happens
**only at image build time, never at run time**: the CLI is fully installed
in the image layer, with no runtime platform fetch. If the npm channel is
chosen instead of the release archive, the install must run with
`--ignore-scripts` and a lockfile-pinned integrity covering every platform
package, so npm cannot fetch or execute anything at run time either. The
pinned version and the per-arch checksums are written into this plan's
build ticket before work starts; the ticket's contract check verifies
`antigravity --version` prints exactly the pinned version inside the built
image **on both architectures**, so a silent version bump or a one-arch pin
cannot pass.

Trade-off, stated explicitly: baking the CLI into the shared pinned image
ships it to **every** recipe container (keith, authtest, containment),
where its egress is dropped anyway, as unused attack surface and image
weight. The alternative — installing at container start via the bootstrap
route [docs/computer.md](computer.md) uses for host CLIs — was not chosen
because contained workers must run with no host mounts and no post-hoc
network fetch. This cost is accepted for one reproducible pinned image
everywhere; James can reject it when approving the image slice.

The base image stays `node:22.19.0-slim@sha256:4a4884e8a...` as already pinned
in `image/Dockerfile`; no other `RUN` layer changes. No host config,
credentials or working tree ever enter the build context (existing
`image/Dockerfile` comment stays true).

Rebuild path (admin step, Patricia lands): the build ticket's PR only edits
`image/Dockerfile` plus the new `image/install-antigravity.mjs` and extends
`image/test-image.sh`. Publication then follows the existing flow in
[image/README.md](../image/README.md): `.github/workflows/image.yml` tests
both architectures and publishes one multi-arch index to
`ghcr.io/jamesmillerblog/agent-tools/sdlc:sha-<sha>`; after a successful
publish the index digest is copied into `image.lock`. `image.lock`,
`.github/workflows/**` are locked paths
([docs/protected-paths.md](protected-paths.md)), so the pin bump and any
workflow change are landed by Patricia through her authorized image-release
path, never by the worker PR — the same rule
[docs/computer.md](computer.md) already states for JAM-351 ("Patricia must
rebuild all supported architectures and update image.lock and gate.yml
together"). Until the pin is bumped, the change is inert: CI keeps running
from the old image.

## Credential

The Antigravity credential is **tmpfs-only inside the container**, re-injected
from the macOS Keychain by the host injector at container start, and never
baked into the image, a volume, a repo, or a `docker run` argument.

- **tmpfs-only in the container.** The recipe already mounts
  `--tmpfs /run/sdlc:rw,noexec,nosuid,size=1m,mode=0700`
  (`dockerRunArgs` in [src/commands/recipe.js](../src/commands/recipe.js)).
  The Antigravity credential lands at `/run/sdlc/antigravity/credential`
  (dir `0700`, file `0400`, uid 1001), written by a **dedicated tmpfs-checked
  writer modeled on `CLAUDE_WRITE`** (which lives in
  [bin/lib/keith-host.mjs](../bin/lib/keith-host.mjs); the mount args live
  in [src/commands/recipe.js](../src/commands/recipe.js)), not by
  `SECRET_WRITE`: `SECRET_WRITE` only writes flat `/run/sdlc/<name>` files
  at mode `0600`, so on a fresh container it would fail at `mv` into the
  missing `/run/sdlc/antigravity` directory — and `SECRET_WRITE` has no
  `0400` check of its own, so the second failure would be the proof
  contract's own `0400` assertion catching the wrong mode. Like `CLAUDE_WRITE`, the new writer pipes the
  value over `docker exec -i` stdin, verifies `stat -f -c %T` reports `tmpfs`
  on both `/run/sdlc` and the target directory, creates the `0700` dir
  owned `1001:1001` with `install -d` first, then does the atomic
  `mktemp` + `chmod 0400` + `chown 1001:1001` + `mv`, and leaves a
  mode-`0444` delivery marker. `noexec,nosuid` and the 1m size stay. When
  the container exits, the tmpfs is destroyed with it: no credential file
  exists on any disk.
- **Re-injected by the host injector.** At `recipe create` and at every
  `refresh`, the host reads the credential from the macOS Keychain with
  `/usr/bin/security find-generic-password -s sdlc-antigravity-credential -w`
  — the exact existing pattern for `sdlc-opencode-api-key` — and writes it
  into tmpfs over `docker exec` stdin. The Keychain item name, the tmpfs
  path, and the provider config are Antigravity's **own**: each harness has
  its own credential, never shared with Pi/GLM's
  `sdlc-opencode-api-key` → `/run/sdlc/opencode-api-key`, so revoking one
  never affects the other and no config file can accidentally point
  Antigravity at the OpenCode key (the reverse of how
  `credentialPlan(instance)` already denies Keith the OpenCode key).
- **Setup-token flow.** First-entry follows the JAM-349/JAM-358 setup-token
  design in [bin/keith-inject-credential.mjs](../bin/keith-inject-credential.mjs):
  operator-run only (never called from create/restart/refresh or any
  lifecycle path), reads a fresh setup-token from stdin — an OAuth JSON blob
  piped on stdin is refused — writes it to the tmpfs path, prints nothing
  about it, and nothing is logged or committed. The injector script never
  reads the Keychain itself; the Keychain item is created by James in
  Keychain Access from that same setup token.
- **Rotation.** The existing `sdlc recipe refresh-token --watch` detached
  watcher pattern (re-mint on host, replace the tmpfs file until the
  container is gone, timestamps-and-outcomes-only log) is extended with one
  Antigravity branch: on a fixed 60-second interval (the same retry interval
  the existing watcher already uses; the value is fixed in the build ticket,
  not tuned live) it re-reads the Keychain and re-runs
  the same stdin injection, so rotating is `security add-generic-password`
  on the Mac plus one refresh — no container rebuild, no image change, no
  repo change. Scope, stated plainly: unlike today's scoped one-hour App
token or repo-scoped keys, this credential is a long-lived James
Google-account grant; per [docs/computer.md](computer.md) container auth
never substitutes broader host authentication, and revocation is the
Google account's app revoke plus deleting the Keychain item. The build
ticket must prefer the narrowest auth route that serves these models —
the API-key route on `generativelanguage.googleapis.com` over the full
OAuth account route that also drags in `accounts.google.com` and
`oauth2.googleapis.com` — and record which route it chose.
- **On expiry.** Nothing falls back and nothing is written to disk: the
  contained Antigravity CLI simply fails its next request with its auth
  error (fail closed) and each failed refresh is visible at the transport
  `/status` endpoint and in the timestamps-and-outcomes-only `.refresh.log`
  exactly like the App-token refresh failures in
  [docs/computer.md](computer.md). While the watcher is running, its next
  successful re-injection restores service; but the existing `watchToken`
  loop ([src/lib/refresh-watch.js](../src/lib/refresh-watch.js)) retries
  every 60 seconds and **stops permanently after 5 consecutive failures**
  (`{stopped: "failures"}`), so after a stop the recovery is manual: fix or
  rotate the Keychain item, then run `sdlc recipe refresh-token <container>`
  which re-injects immediately and restarts the detached watcher. The build
  ticket decides whether Keychain-read failures get their own non-stopping
  retry policy or keep this stop condition; either way a dead credential
  never degrades into an unauthenticated host run.

What is verified versus unverified here:

- **Verified** (this repo, today): the tmpfs mount and the dedicated writer
  above; the host injector reading the Keychain and piping over
  `docker exec` stdin; and that no lifecycle path ever passes a credential
  as an env var or a `docker run` argument.
- **Unverified** (cannot be checked from this container): whether the
  Antigravity CLI actually supports request-time file auth the way Pi uses
  `!cat /run/sdlc/opencode-api-key` — the plan targets an equivalent that
  reads `/run/sdlc/antigravity/credential`, but that mechanism must be
  confirmed by the build ticket's live probe before Slice B's contract is
  approved. If the CLI only supports env-var auth, that is a fail-closed
  blocker to redesign (env vars are visible to every process and to
  `docker inspect`), not a fallback to accept.
- **The CLI's own persistence — open risk until probed.** Gemini-family
  CLIs typically persist OAuth credentials under `$HOME` on first auth
  (gemini-cli writes `~/.gemini/oauth_creds.json`), and the setup-token flow
  implies an OAuth route; the container filesystem — including
  `/home/agent` — persists across restarts
  ([docs/computer.md](computer.md)), so any auth state the CLI writes under
  its default `HOME` would break the tmpfs-only guarantee. Countermeasure
  (required by Slice B): the launcher runs the contained CLI with `HOME`
  and `XDG_CONFIG_HOME`/`XDG_DATA_HOME`/`XDG_CACHE_HOME` pointed at paths
  under `/run/sdlc/antigravity/` (tmpfs), so any auth-state file the CLI
  writes lands on tmpfs and dies with the container; the live probe audits
  every filesystem write (a `HOME` snapshot diff before/after one prompt
  plus a `docker diff` review of the exited container), documents the
  actual auth config mechanism, and derives the extended
  `CREDENTIAL_NAME`/`CREDENTIAL_SHAPE` from what is actually observed —
  never from an assumed token shape. If the probe shows the CLI persisting
  state somewhere the env redirect cannot cover, Slice B is redesigned
  (state dir redirected to tmpfs, or the mount made read-only) before the
  smoke assertions are approved.

The provider/model configuration handed to the contained CLI stays
credential-free like Pi's
[bin/lib/computer-provider.mjs](../bin/lib/computer-provider.mjs) config:
the model entry (`gemini-helium`, `gemini-neon`) is explicit, the
credential is resolved by command at request time from the tmpfs path —
never an env var, never a repo file, and never a file under `/home/agent`
**once the HOME/XDG redirect above is in place**.

## Container topology

One recipe instance per harness placement. Contained Antigravity roles do
**not** share the existing Pi/GLM `sdlc-computer` container: egress scope
is fixed per container at `docker run` (one env, one allowlist — the
existing computer's single env cannot carry both scopes), the credential
plan is keyed by exact instance name
([src/commands/recipe.js](../src/commands/recipe.js)), and
[bin/provision-proof-context.mjs](../bin/provision-proof-context.mjs)
refuses a second proof context in one container, so each placement needs
its own instance. Concretely:

- a new recipe instance named `antigravity`, created/adopted/refreshed/
  destroyed through the same `sdlc recipe` commands under that instance
  name, with `dockerRunArgs` carrying only its own
  `SDLC_EGRESS_BASE`/`SDLC_EGRESS_ALLOW_HOSTS` pair and its own
  `credentialPlan` branch;
- [bin/container-computer.mjs](../bin/container-computer.mjs) today
  refuses any env containing `SDLC_EGRESS_ALLOW_HOSTS` when adopting a
  computer; Slice C extends that refusal fail-closed — only the
  `antigravity` instance may carry those env keys, every other instance
  keeps the refusal as-is;
- the `antigravity` instance provisions its own proof-context receipt
  (`/run/sdlc/proof-context.json`, one per computer), so two harnesses
  never contend for one container's context;
- the Pi/GLM `sdlc-computer` and its `container.workers` row are untouched.

What each slice needs from this topology: Slice B's credential branch is
keyed to the `antigravity` instance name; Slice C's env pair is passed only
for that instance and the computer-adoption refusal is updated in the same
ticket; Slice D's rows place the three roles onto that instance; Slice E's
smoke runs against it.

## Egress

Contained Antigravity may reach only its own API endpoints, resolved at
container start by the existing fail-closed iptables policy in
[recipes/mac-docker/entrypoint.sh](../recipes/mac-docker/entrypoint.sh):
everything outbound is dropped except TCP 443 to resolved allowlist
addresses, and a 10-second refresher only adds addresses (never removes,
never opens a gap). One accuracy note for the build ticket: the entrypoint
fails startup only when **no** host resolves at all — a single
unresolvable host is silently skipped and fails later at request time, so
the live probe must record per-host resolution outcomes (metadata only),
not just a pass/fail for the whole list.

### Egress allowlist

The Antigravity entry is added **with its own scope, not shared with
Pi/GLM**, and this requires more than the per-container env var: the
entrypoint always resolves hosts from the shared
[image/egress-allow](../image/egress-allow) **and then** merges
`SDLC_EGRESS_ALLOW_HOSTS`, and that shared file already contains
`opencode.ai` — so env-only extension cannot remove OpenCode from an
Antigravity container. Slice C therefore adds an instance-keyed base
selection: `dockerRunArgs` passes
`-e SDLC_EGRESS_BASE=/etc/sdlc/egress-allow-antigravity` only for containers
placed with the Antigravity harness, and
[recipes/mac-docker/entrypoint.sh](../recipes/mac-docker/entrypoint.sh)
reads its base file from `SDLC_EGRESS_BASE` (default
`/etc/sdlc/egress-allow`, so Pi/GLM containers are unchanged) before merging
`SDLC_EGRESS_ALLOW_HOSTS` as today. The new `image/egress-allow-antigravity`
file keeps the shared baseline minus `opencode.ai` plus the Antigravity
hosts below. Both separation directions are behaviourally tested (Slice C):
an Antigravity container cannot reach `opencode.ai`, and a Pi/GLM container
cannot reach the Antigravity hosts.

Candidate hosts (to be confirmed before landing — see
[Open questions](#open-questions), I could not verify these from inside this
container because the egress allowlist already blocks Google endpoints):

| Host | Purpose |
| --- | --- |
| `cloudcode-pa.googleapis.com` | Gemini API inference endpoint (OAuth/Code Assist route used by Gemini-family CLIs) |
| `generativelanguage.googleapis.com` | Gemini API inference endpoint (API-key route, fallback auth path) |
| `accounts.google.com` | Google account login/setup-token exchange |
| `oauth2.googleapis.com` | Token refresh for the setup-token flow |
| `storage.googleapis.com` | **Unverified purpose, default-deny.** A generic storage host is also a generic exfil channel (any GCS bucket's content is reachable through it), so it is not allowed by default. Keeping it requires a sustained probe (a long session plus CLI exit, since telemetry can be batched, periodic or on-exit) and an explicit risk acceptance recorded in the build ticket; per the pending proposal in [Open questions](#open-questions) it is dropped if the CLI works without it. |

No wildcard hosts exist in the current or proposed lists, and the build
ticket must keep it that way.

Verification rule for the build ticket: each host is added only after a live
probe from a candidate container shows the CLI answering one prompt with it
allowed and failing closed with it dropped; a host the CLI never contacts is
not added. The smoke test below includes the negative direction (non-allowlisted
host unreachable) so the egress slice's proof contract is behavioural, not a
grep of a config file.

## Config

Placement stays fail-closed and config-driven, extending the existing
validated local config ([docs/config.md](config.md),
[PR #99](https://github.com/JamesMillerBlog/agent-tools/pull/99)) with a
`.sdlc/agents.json` style entry. Proposed entry shape (illustrative JSON; the
build ticket fixes the exact file location — see
[Open questions](#open-questions), because `.sdlc/**` is currently a locked
path under [docs/protected-paths.md](protected-paths.md)):

```json
{
  "v": 1,
  "agents": [
    {
      "harness": "antigravity",
      "model": "gemini-neon",
      "role": "planner",
      "placement": "container",
      "effort": "medium"
    }
  ]
}
```

Validation rules (exact, fail closed — an unknown anything refuses the worker
start with an error naming the field, never a silent default):

- `harness` must be one of the frozen allowlist `antigravity`, `pi`,
  `claude` (the existing `ALLOWED_AGENTS` in
  [src/lib/sdlc-config.js](../src/lib/sdlc-config.js)); an unknown harness
  exits nonzero with `harness must be one of antigravity, pi, claude`.
- `model` must be an exact member of a frozen approved-model list (an
  explicit enumeration in code, starting with `gemini-helium` and adding
  `gemini-neon` only after Open question 4 confirms it); an unknown model
  fails closed naming the field. The existing
  `/^gemini-[a-z0-9._-]+$/` shape regex stays only as a first-stage shape
  check — by itself it would admit `gemini-unknown`, so membership in the
  approved list, not the regex, is what fails closed. If the pending
  role→model proposal in Open question 4 is confirmed, Slice D ships both
  models in the approved list from the start, and the role→model assignment
  (proposal: `gemini-neon` for planner and fix-planner, `gemini-helium` for
  watcher and fix-builder, both at `medium`) is recorded per row — one row
  per role — as the config owner's decision, never inferred from the role.
- `role` must be exactly one of `planner`, `builder`, `reviewer`, `watcher`,
  `fix-planner`, `fix-builder`; unknown roles fail closed (no fallback role).
- `effort` is required on every row and must be exactly one of the existing
  allowed efforts (`low`, `medium`, `high` — the same set the launcher
  already validates); unknown or missing effort refuses the worker start.
- The dispatch supplies the role explicitly; a missing or unknown role
  refuses the worker start (no fallback row, no last-wins). Row selection is
  an exact `(harness, role)` match: a config with duplicate `(harness, role)`
  rows refuses to start, and an agents file that exists but has no row for
  the dispatched `(harness, role)` also refuses rather than silently falling
  back to the `container.workers` pi default — that misplacement is exactly
  the fail-open this slice exists to prevent.
- An **existing but invalid** agents file (unparseable JSON) refuses the
  worker start; it must not copy `loadSdlcConfig`'s silent
  fall-back-to-defaults behavior, which would let a mid-flight JSON typo
  silently disable Antigravity placement.
- `v` validates exactly like `config.json`'s `version` field today.
- Precedence, stated once: when the agents file exists, its
  `(harness, role)` rows are authoritative for that dispatch; the
  `config.json` `container.workers` row continues to serve only harnesses
  with no agents-file row, and the refusal rule above is what keeps that
  boundary fail-closed.
- `placement` must be exactly `host` or `container`; anything else fails
  closed naming the field.
- Cross-rules keep today's hard rules: `opencode/*` and any `glm` model stay
  container-only, `opencode-go` is refused everywhere, and the
  caller-override ban in [bin/lib/start-agent.mjs](../bin/lib/start-agent.mjs)
  (`--model`/`--agent`/`--effort` flags refused) is untouched.

Failing-first tests: the config slice lands with
`test/agents-config.test.js` (new) written red first: unknown harness,
unknown model, unknown role, unknown placement, unknown or missing effort,
duplicate `(harness, role)` rows, an existing-but-invalid (unparseable)
file, and a dispatch whose `(harness, role)` has no matching row each fail
with the field-naming error, plus green cases for valid Antigravity
planner/watcher/fix entries at `placement=container` — including one
`gemini-neon` row once Open question 4's proposal is confirmed; the same
assertions cover
`bin/lib/start-agent.mjs` refusing an out-of-allowlist placement exactly like
the existing refusal tests in `test/start-agent.test.js`.

## Smoke test

Behavioural, run from a built candidate image before any pin bump:

1. **CLI starts in the container.**
   `docker run --rm --user agent <candidate-image> antigravity --version`
   exits 0 and prints the pinned version from the Image slice.
2. **Answers one prompt.** With the tmpfs credential injected by the host
   injector, one scripted one-shot prompt (for example "Reply with the single
   word: ready") through the contained CLI exits 0 and the answer is observed
   in the CLI's output. This runs the real egress path: it only works with
   the [Egress allowlist](#egress-allowlist) entries active.
3. **No credential or auth state on any persistent path.** In the live
   container before exit: `/run/sdlc/antigravity/credential` is on tmpfs
   (`stat -f -c %T` reports `tmpfs`), the CLI's `HOME`/XDG redirect (see
   [Credential](#credential)) is in effect, and a before/after snapshot diff
   of the container's persistent paths shows no credential or CLI auth state
   written under `/home/agent`, `/work` or anywhere outside `/run/sdlc`.
   Image layers and the writable layer are indistinguishable from inside a
   live container, so the enforceable outside-the-container legs are the
   build-time assertions plus a `docker diff` review of the exited
   container. The `scanBotHome` credential scan from
   [bin/lib/keith-host.mjs](../bin/lib/keith-host.mjs) is the base, but it
   must be extended first (Slice E): today its `CREDENTIAL_NAME` matches
   `credentials*` filenames, not the singular `credential`, and its
   `CREDENTIAL_SHAPE` covers Claude, GitHub and private-key shapes, not an
   Antigravity token. Slice E adds the exact `credential` filename and the
   **probe-observed** Antigravity token shape (derived from the live
   probe's findings, never an assumed shape) to both patterns, still
   reporting only existence, never content.
4. **Host Keychain untouched.** The injector only ever reads the Keychain
   (`find-generic-password`); the smoke test verifies the
   `sdlc-antigravity-credential` item's modification timestamp is unchanged
   across a full create → prompt → exit → re-inject cycle, and that no new
   Keychain item appears.

The smoke test slices into `image/test-image.sh` (steps 1) and
`recipes/mac-docker/containment-test.sh`-style host-driven checks (steps 2–4),
with sanitized exit-code proof recorded like the existing
[proofs/](../proofs/README.md) records.

## Files to change

Ticket-sized slices for the later build ticket(s), each with a proposed proof
contract of behavioural checks (no grep-only checks). Order matters: A → C →
B → D → E; **C, D and E need a rebuilt candidate image for their live
legs** (the entrypoint, the allowlist files and the CLI are baked into the
image by `COPY` — the recipe asserts zero host bind mounts, so there is no
mount route); their unit fail-closed legs do not.

**Slice A — image install (build ticket A).**

| File | Change |
| --- | --- |
| `image/Dockerfile` | add the pinned `install-antigravity.mjs` COPY/RUN step |
| `image/install-antigravity.mjs` (new) | per-arch `SHA256` records (official linux `amd64` and `arm64` of the same version, each with its own sha256), fail closed on unsupported arch, missing download or digest mismatch; npm channel (if chosen) requires `--ignore-scripts` and lockfile-pinned integrity covering all platform packages |
| `image/test-image.sh` | assert `antigravity --version` exit 0 with the pinned version |
| `.github/workflows/image.yml` | **admin, Patricia lands**: publish after tests pass |
| `image.lock` | **admin, Patricia lands**: digest bump after publish (locked path) |

Proposed contract: REQ-IMG-1 `docker run --rm --user agent <image> antigravity --version`
exits 0 printing the pinned version **on both amd64 and arm64**; REQ-IMG-2
tampering the checksum in the install script makes the build fail (exit
nonzero, no CLI installed); REQ-IMG-3 an unsupported architecture exits
nonzero with nothing installed.

**Slice B — credential injection (build ticket B).**

| File | Change |
| --- | --- |
| `src/commands/recipe.js` | `credentialPlan` gains the Antigravity branch; Keychain read `sdlc-antigravity-credential`; dedicated `CLAUDE_WRITE`-style tmpfs writer to `/run/sdlc/antigravity/credential` (dir `0700`, file `0400`, uid 1001) at create and in the refresh watcher |
| `bin/lib/computer-provider.mjs` (or new `bin/lib/antigravity-provider.mjs`) | credential-free Antigravity provider/model config resolving the tmpfs path at request time, plus the launcher's `HOME`/`XDG_*` redirect of the CLI's state dirs under `/run/sdlc/antigravity` (see [Credential](#credential)) |
| `bin/keith-inject-credential.mjs` style operator script (new) | stdin-only setup-token injector, never a lifecycle path |
| live probe (Slice B's first step, no separate file) | audit the CLI's filesystem writes (HOME snapshot diff before/after one prompt, `docker diff` of the exited container), document the actual auth mechanism, derive the scan patterns from what is observed |

Proposed contract: REQ-CRED-1 inject into a fresh container then assert
the file is tmpfs `0400` uid 1001 at that path with its directory `0700`
(live `docker exec` check, exercising the fresh-container path); REQ-CRED-2
the extended `scanBotHome` scan (Slice E) finds no credential file anywhere
in `/home/agent` or `/work`; REQ-CRED-3 an OAuth JSON blob piped to the
injector is refused (exit nonzero, nothing written); REQ-CRED-4 after 5
consecutive failed refreshes the watcher reports `{stopped: "failures"}`
and a manual `sdlc recipe refresh-token` run re-injects and restores
service (the stop condition is observable, not silent); REQ-CRED-5 after
one answered prompt the HOME snapshot diff and the exited container's
`docker diff` show no credential or auth state written anywhere outside
`/run/sdlc` (the HOME/XDG redirect is observable, not assumed).

**Slice C — egress scope (build ticket C).**

| File | Change |
| --- | --- |
| `src/commands/recipe.js` | `dockerRunArgs` passes `-e SDLC_EGRESS_BASE=/etc/sdlc/egress-allow-antigravity` and `-e SDLC_EGRESS_ALLOW_HOSTS=<confirmed hosts>` only for Antigravity-placed containers |
| `recipes/mac-docker/entrypoint.sh` | read the base allowlist file from `SDLC_EGRESS_BASE` (default `/etc/sdlc/egress-allow` — Pi/GLM containers unchanged) before the existing `SDLC_EGRESS_ALLOW_HOSTS` merge |
| `image/Dockerfile` | `COPY image/egress-allow-antigravity /etc/sdlc/egress-allow-antigravity`, and the rebuilt `COPY recipes/mac-docker/entrypoint.sh` step — the entrypoint runs from inside the image, so without this row every existing image silently ignores `SDLC_EGRESS_BASE` (the exact fail-open this slice exists to prevent) and REQ-EG-1/2 have no candidate image to run against |
| `image/egress-allow-antigravity` (new) | the shared baseline minus `opencode.ai`, plus the confirmed Antigravity hosts |
| `bin/container-computer.mjs` | extend the adopted-computer env refusal fail-closed: only the `antigravity` instance may carry `SDLC_EGRESS_BASE`/`SDLC_EGRESS_ALLOW_HOSTS` (see [Container topology](#container-topology)) |
| `recipes/mac-docker/containment-test.sh` | negative probes both ways: an Antigravity container cannot reach `opencode.ai` or any dropped host; a Pi/GLM container cannot reach the Antigravity hosts |

Proposed contract (live legs run against the rebuilt candidate image,
not an old one): REQ-EG-1 from inside an Antigravity container each
allowlisted host's TCP 443 connects, while `opencode.ai` and one
non-allowlisted public host are dropped, and each host's resolution outcome
is recorded (metadata only); REQ-EG-2 the same probe from a
Pi/GLM container shows the Antigravity hosts dropped (scope separation is
real, not configured-by-convention).

**Slice D — fail-closed config and launcher (build ticket D).**

| File | Change |
| --- | --- |
| `src/lib/sdlc-config.js` | role/placement/harness validation rules from [Config](#config) |
| `bin/lib/start-agent.mjs` | role-aware contained placement for planner/watcher/fix roles |
| `test/agents-config.test.js` (new) | failing-first unknown-harness/model/role/placement cases |
| `test/start-agent.test.js` | refusal assertions for out-of-allowlist placement |
| `docs/config.md` | schema and hard rules for the agents entries |
| `docs/computer.md` | container placement documented next to the Pi+GLM default |

Proposed contract: REQ-CFG-1 each of unknown harness, model, role,
placement, unknown or missing effort, duplicate `(harness, role)` rows, an
existing-but-invalid (unparseable) agents file, and a dispatched
`(harness, role)` with no matching row refuses the worker start with the
field-naming error (exit nonzero, exit-zero wrapper asserting the
refusals); REQ-CFG-2 a valid antigravity `gemini-helium`
planner/watcher/fix entry at `placement=container` resolves to the
container placement command, plus one `gemini-neon` row once Open question
4's proposal is confirmed.

**Slice E — smoke test (build ticket E).**

| File | Change |
| --- | --- |
| `image/test-image.sh` | step 1 of [Smoke test](#smoke-test) |
| `recipes/mac-docker/containment-test.sh` | steps 2–4 (one-prompt answer, no on-disk credential, Keychain timestamps unchanged) |
| `bin/lib/keith-host.mjs` | extend `CREDENTIAL_NAME`/`CREDENTIAL_SHAPE` (see [Smoke test](#smoke-test) step 3) with the exact `credential` filename and the confirmed Antigravity token shape — existence-only reporting, never content |
| `docs/computer.md` | runbook section for contained Antigravity roles |

Proposed contract: REQ-SMOKE-1 the full smoke sequence exits 0 end to end with
all four assertions (version, one answered prompt, no credential or auth
state on any persistent path, Keychain item untouched); a failing leg exits
nonzero naming the leg.

## Open questions

1. **Antigravity CLI distribution channel, package name and pinned
   version.** I could not verify from inside this container how the
   Antigravity CLI is distributed — the container's own egress allowlist
   blocks Google properties and Linear is not connected here. Proposal
   (Patricia, **pending James's confirmation, not a fact**): the Mac has a
   standalone `agy` 1.6.1 at `~/.local/bin/agy` (Mach-O arm64, not an npm
   package); the build ticket finds the official linux `amd64` and `arm64`
   releases of the same version and pins their per-arch sha256 values
   (per [Image](#image), one record per architecture). James must still
   confirm the channel and the exact version before Slice A's contract is
   approved.
2. **Confirmed endpoint list.** The hosts in the
   [Egress allowlist](#egress-allowlist) are candidates from Gemini-family
   CLI behavior, not verified observations of this CLI. Proposal (Patricia,
   **pending confirmation**): the endpoint list is confirmed by the build
   ticket's live probe, and `storage.googleapis.com` telemetry is dropped
   if the CLI works without it. Keeping any storage host requires the
   sustained probe and explicit risk acceptance stated in its table row.
3. **Where the agents config file lives.** `.sdlc/**` is a locked path
   ([docs/protected-paths.md](protected-paths.md)), so a worker contract
   cannot touch `.sdlc/agents.json`. Proposal (Patricia, **pending
   confirmation**): the config lives in `.sdlc/agents.json`, admin-landed
   by Patricia — the locked path is precisely why that file needs an admin
   landing. The alternative (joining the existing local
   `${XDG_CONFIG_HOME:-~/.config}/sdlc/config.json`, outside the repo and
   already validated) stays open; the decision is needed before Slice D's
   contract is approved.
4. **Container model allowlist and per-role models.** `gemini-helium` is the
   confirmed host default. Proposal (Patricia, **pending confirmation**):
   `gemini-neon` at effort `medium` for planner and fix-planner, and
   `gemini-helium` at effort `medium` for watcher and fix-builder. If
   confirmed, Slice D ships both models in the approved list from the
   start and the role→model assignment is recorded per row (one row per
   role), never inferred from the role (see [Config](#config)).
5. **Role mapping and row shape.** Proposal (Patricia, **pending
   confirmation**): one config row per role; the dispatch supplies the role
   and selection is an exact `(harness, role)` match with no fallback (see
   [Config](#config)). This plan's earlier draft assumed one entry per
   harness with a scalar `role` field; that assumption is withdrawn — a
   scalar `role` cannot serve six roles without exactly the silent-match
   fail-open the review flagged.
6. **Keychain item name.** Proposal (Patricia, **pending confirmation**):
   `sdlc-antigravity-credential` — already used throughout this plan so
   the injector and the runbook agree from day one.
7. **Antigravity auth mechanism and auth-state persistence (new).**
   Unverified from this container: whether the CLI supports request-time
   file auth at all, and where it persists OAuth/auth state on first auth.
   Slice B's `HOME`/XDG redirect and the extended scan patterns are
   designed against gemini-cli's `~/.gemini/oauth_creds.json` behavior as
   the worst case, but the actual mechanism, file set and auth route
   (API-key vs OAuth — see [Credential](#credential)) must come from the
   build ticket's live probe before Slice B's contract is approved.
