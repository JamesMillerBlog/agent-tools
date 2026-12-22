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
`image/install-gitleaks.mjs` pattern: one pinned upstream artifact (npm
tarball or release archive — exact channel under
[Open questions](#open-questions)), one pinned version, one sha256 checksum
hard-coded in the script, and a hard failure (nonzero exit, nothing installed)
if the download is missing or the digest differs. The pinned version and
checksum are written into this plan's build ticket before work starts; the
ticket's contract check verifies `antigravity --version` prints exactly the
pinned version inside the built image, so a silent version bump cannot pass.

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
  writer modeled on `CLAUDE_WRITE`** (`src/lib/recipe.js` /
  `bin/lib/keith-host.mjs`), not by `SECRET_WRITE`: `SECRET_WRITE` only
  writes flat `/run/sdlc/<name>` files at mode `0600`, so on a fresh
  container it would fail at `mv` into the missing
  `/run/sdlc/antigravity` directory, and even with the directory created it
  would fail the `0400` check. Like `CLAUDE_WRITE`, the new writer pipes the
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
  Antigravity branch: on its interval it re-reads the Keychain and re-runs
  the same stdin injection, so rotating is `security add-generic-password`
  on the Mac plus one refresh — no container rebuild, no image change, no
  repo change.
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

The provider/model configuration handed to the contained CLI is
credential-free like Pi's
[bin/lib/computer-provider.mjs](../bin/lib/computer-provider.mjs) config: the
model entry (`gemini-helium`, `gemini-neon`) is explicit, and the credential
is resolved by command at request time (Pi uses
`!cat /run/sdlc/opencode-api-key`; Antigravity's equivalent reads
`/run/sdlc/antigravity/credential`), never an env var, never a file under
`/home/agent`, never a repo file.

## Egress

Contained Antigravity may reach only its own API endpoints, resolved at
container start by the existing fail-closed iptables policy in
[recipes/mac-docker/entrypoint.sh](../recipes/mac-docker/entrypoint.sh):
everything outbound is dropped except TCP 443 to resolved allowlist addresses,
a DNS resolver entry that resolves nothing is a startup failure, and a
10-second refresher only adds addresses (never removes, never opens a gap).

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
| `storage.googleapis.com` | CLI telemetry/log upload only (candidate to deny if the CLI tolerates it) |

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
      "model": "gemini-helium",
      "role": "planner",
      "placement": "container"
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
  approved list, not the regex, is what fails closed.
- `role` must be exactly one of `planner`, `builder`, `reviewer`, `watcher`,
  `fix-planner`, `fix-builder`; unknown roles fail closed (no fallback role).
- `placement` must be exactly `host` or `container`; anything else fails
  closed naming the field.
- Cross-rules keep today's hard rules: `opencode/*` and any `glm` model stay
  container-only, `opencode-go` is refused everywhere, and the
  caller-override ban in [bin/lib/start-agent.mjs](../bin/lib/start-agent.mjs)
  (`--model`/`--agent`/`--effort` flags refused) is untouched.

Failing-first tests: the config slice lands with
`test/agents-config.test.js` (new) written red first: unknown harness,
unknown model, unknown role, unknown placement each fail with the
field-naming error, plus green cases for one valid Antigravity
planner/watcher/fix entry at `placement=container`; the same assertions cover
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
3. **No credential file on disk after exit.** After the run, the destroyed
   container has no filesystem left; the check asserts, in the live container
   before exit, that `/run/sdlc/antigravity/credential` is on tmpfs
   (`stat -f -c %T` reports `tmpfs`) and that no credential file exists under
   `/home/agent`, `/work`, or the image layers. The `scanBotHome`
   credential scan from [bin/lib/keith-host.mjs](../bin/lib/keith-host.mjs)
   is the base, but it must be extended first (Slice E): today its
   `CREDENTIAL_NAME` matches `credentials*` filenames, not the singular
   `credential`, and its `CREDENTIAL_SHAPE` covers Claude, GitHub and
   private-key shapes, not an Antigravity token — so a copied credential
   would pass. Slice E adds the exact `credential` filename and the
   confirmed Antigravity token shape to both patterns, still reporting only
   existence, never content.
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
B → D → E; D and E need the image from A only for their live legs, their unit
fail-closed legs do not.

**Slice A — image install (build ticket A).**

| File | Change |
| --- | --- |
| `image/Dockerfile` | add the pinned `install-antigravity.mjs` COPY/RUN step |
| `image/install-antigravity.mjs` (new) | pinned version + sha256, fail closed on mismatch |
| `image/test-image.sh` | assert `antigravity --version` exit 0 with the pinned version |
| `.github/workflows/image.yml` | **admin, Patricia lands**: publish after tests pass |
| `image.lock` | **admin, Patricia lands**: digest bump after publish (locked path) |

Proposed contract: REQ-IMG-1 `docker run --rm --user agent <image> antigravity --version`
exits 0 printing the pinned version; REQ-IMG-2 tampering the checksum in the
install script makes the build fail (exit nonzero, no CLI installed).

**Slice B — credential injection (build ticket B).**

| File | Change |
| --- | --- |
| `src/commands/recipe.js` | `credentialPlan` gains the Antigravity branch; Keychain read `sdlc-antigravity-credential`; dedicated `CLAUDE_WRITE`-style tmpfs writer to `/run/sdlc/antigravity/credential` (dir `0700`, file `0400`, uid 1001) at create and in the refresh watcher |
| `bin/lib/computer-provider.mjs` (or new `bin/lib/antigravity-provider.mjs`) | credential-free Antigravity provider/model config resolving the tmpfs path at request time |
| `bin/keith-inject-credential.mjs` style operator script (new) | stdin-only setup-token injector, never a lifecycle path |

Proposed contract: REQ-CRED-1 inject into a fresh container then assert
the file is tmpfs `0400` uid 1001 at that path with its directory `0700`
(live `docker exec` check, exercising the fresh-container path); REQ-CRED-2
the extended `scanBotHome` scan (Slice E) finds no credential file anywhere
in `/home/agent` or `/work`; REQ-CRED-3 an OAuth JSON blob piped to the
injector is refused (exit nonzero, nothing written); REQ-CRED-4 after 5
consecutive failed refreshes the watcher reports `{stopped: "failures"}`
and a manual `sdlc recipe refresh-token` run re-injects and restores
service (the stop condition is observable, not silent).

**Slice C — egress scope (build ticket C).**

| File | Change |
| --- | --- |
| `src/commands/recipe.js` | `dockerRunArgs` passes `-e SDLC_EGRESS_BASE=/etc/sdlc/egress-allow-antigravity` and `-e SDLC_EGRESS_ALLOW_HOSTS=<confirmed hosts>` only for Antigravity-placed containers |
| `recipes/mac-docker/entrypoint.sh` | read the base allowlist file from `SDLC_EGRESS_BASE` (default `/etc/sdlc/egress-allow` — Pi/GLM containers unchanged) before the existing `SDLC_EGRESS_ALLOW_HOSTS` merge |
| `image/egress-allow-antigravity` (new) | the shared baseline minus `opencode.ai`, plus the confirmed Antigravity hosts |
| `recipes/mac-docker/containment-test.sh` | negative probes both ways: an Antigravity container cannot reach `opencode.ai` or any dropped host; a Pi/GLM container cannot reach the Antigravity hosts |

Proposed contract: REQ-EG-1 from inside an Antigravity container each
allowlisted host's TCP 443 connects, while `opencode.ai` and one
non-allowlisted public host are dropped; REQ-EG-2 the same probe from a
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

Proposed contract: REQ-CFG-1 each of unknown harness, model, role, placement
refuses worker start with the field-naming error (exit nonzero, exit-zero
wrapper asserting the refusals); REQ-CFG-2 a valid antigravity/gemini-helium
planner/watcher/fix entry at `placement=container` resolves to the container
placement command.

**Slice E — smoke test (build ticket E).**

| File | Change |
| --- | --- |
| `image/test-image.sh` | step 1 of [Smoke test](#smoke-test) |
| `recipes/mac-docker/containment-test.sh` | steps 2–4 (one-prompt answer, no on-disk credential, Keychain timestamps unchanged) |
| `bin/lib/keith-host.mjs` | extend `CREDENTIAL_NAME`/`CREDENTIAL_SHAPE` (see [Smoke test](#smoke-test) step 3) with the exact `credential` filename and the confirmed Antigravity token shape — existence-only reporting, never content |
| `docs/computer.md` | runbook section for contained Antigravity roles |

Proposed contract: REQ-SMOKE-1 the full smoke sequence exits 0 end to end with
all four assertions (version, one answered prompt, no on-disk credential file,
Keychain item untouched); a failing leg exits nonzero naming the leg.

## Open questions

1. **Antigravity CLI distribution channel, package name and pinned version.**
   I could not verify from inside this container how the Antigravity CLI is
   distributed (npm package name, release archive URL, or the Mac's existing
   install path) — the container's own egress allowlist blocks Google
   properties and Linear is not connected here. James should confirm the
   channel and the exact pinned version + sha256 for Slice A before the build
   ticket's contract is approved.
2. **Confirmed endpoint list.** The hosts in the
   [Egress allowlist](#egress-allowlist) are candidates from Gemini-family
   CLI behavior, not verified observations of this CLI. James (or the build
   ticket's live probe) must confirm which are actually contacted, and
   whether the telemetry host can be dropped.
3. **Where the agents config file lives.** `.sdlc/**` is a locked path
   ([docs/protected-paths.md](protected-paths.md)), so a worker contract
   cannot touch `.sdlc/agents.json`. Either James approves an admin-landed
   `.sdlc/agents.json`, or the entry joins the existing local
   `${XDG_CONFIG_HOME:-~/.config}/sdlc/config.json`
   ([docs/config.md](config.md)), which is outside the repo and already
   validated. This plan's Config slice is written to work with either
   decision; the decision is needed before Slice D's contract is approved.
4. **Container model allowlist.** `gemini-helium` is the confirmed host
   default; is `gemini-neon` (or other `gemini-*` models) approved for
   *container* placement, and at which efforts?
5. **Role mapping.** Do watcher, fix-planner and fix-builder run as separate
   config entries per harness (one row each), or does one entry per harness
   serve all roles with the role chosen by the dispatch? This plan assumes
   one entry per harness, with `role` validated against the six-role list;
   confirm before Slice D.
6. **Keychain item name.** Proposed `sdlc-antigravity-credential`; confirm so
   the injector and the runbook agree from day one.
