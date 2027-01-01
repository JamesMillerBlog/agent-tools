# Container computer (JAM-351)

## Retirement of sdlc-computer

`sdlc-computer` (the legacy shared persistent container) is retired and replaced
by the per-workspace launcher: `node bin/workspace-agent.mjs --ticket <JAM-n> --repo <owner/repo> --harness <pi|antigravity> --spec-file <path>` (`claude` is unsupported until JAM-432; `bin/start-agent.mjs --target workspace` is currently unavailable because `WORKSPACE_RECIPE_ARGS` is `null`).
- `bin/computer-bridge-supervise.mjs` no longer supervises `sdlc-computer` (it keeps `keith-computer`).
- `bin/lib/start-agent.mjs` (`main` and `planWorkerStart`) refuses `--target sdlc-computer` before reading the proof marker or inspecting containers, with an error pointing to `node bin/workspace-agent.mjs --ticket <JAM-n> --repo <owner/repo> --harness <pi|antigravity>` with `--spec-file <path>` (or `--spec-stdin`) and noting that `--target workspace` is unavailable while `WORKSPACE_RECIPE_ARGS` is `null`.
- `keith-computer`, `authtest-computer`, and the contained publish route (`src/commands/push-from-container.js`) remain intact.
- Stopping the retired container (`docker stop orca-mac-docker-computer || true`) depends on [JAM-438](https://linear.app/james-miller-home-lab/issue/JAM-438) for Keith's contained-worker check.

Host workers build this route; `opencode/glm-5.3` workers execute inside the
paired computer. This is an explicit placement default, not a restriction on
other Mac workers. No live bots, projects, or existing setups are changed.

## Lifecycle

From a retained agent-tools checkout on the Mac:

```sh
node bin/container-computer.mjs create
node bin/container-computer.mjs status
node bin/container-computer.mjs restart
node bin/container-computer.mjs refresh
node bin/container-computer.mjs destroy
```

`create` adopts only the assigned `orca-mac-docker-computer` recipe receipt,
otherwise calls the normal authenticated recipe create. Repeated create uses
the saved computer identity. It installs a manifest-verified copy of the
installed Orca Linux distribution, with the exact Node binary hash from that
distribution. The Node archive downloads on the Mac, not through a sandbox
egress exception. For an already available pinned Linux binary:
`create --node-binary /path/to/node`. `--resources` selects an explicit Orca
Resources directory. Missing or mismatched shipped files fail closed.

No image build, image.lock change, workflow change, or admin patch is needed:
bootstrap installs software into this container's writable filesystem. It does
not commit the container as an image. Destroying it discards that filesystem.
If later baking this payload into an image, Patricia must rebuild all supported
architectures and update image.lock and gate.yml together through her authorized
image-release path; do not have a worker edit either pin.

The server profile, pairing identity, repo clones and worktrees persist in the
container filesystem. Docker restart policy is `unless-stopped`. Startup wraps
(rather than weakens) the existing recipe entrypoint and waits for enforced
egress before launching Orca as `agent`, with an empty capability bounding set.
The original entrypoint still configures firewall and sshd. The server binds
container loopback only, refuses public clients, and grants no desktop control.
Its stdout is consumed privately; pairing readiness goes to mode-0600 tmpfs,
never a log. Only sanitized startup-error titles reach the root-owned 0600
`server.stderr` log under the root-only container `var/log/sdlc-computer`
directory. Pairing offers, sensitive titles and arbitrary provider stderr are
withheld. The agent inherits a write-only log descriptor, not directory access.

Bootstrap writes `.version` as Orca's artifact version (`0.1.0+` followed by
12 hexadecimal characters), not the desktop app version. Its digest uses the
shipped artifact byte order; for the tested distribution it matches the spike's
`0.1.0+913a6411c676`. Every installed common/target file, the canonical pinned
Node binary, and `.version` are checksum-verified inside the container before
restart. A short isolated, no-pairing startup probe captures sanitized stderr
in a root-owned 0600 log and reports its first error title on failure.

A Mac-side loopback transport on port 17678 forwards each stream through
`docker exec -i --user agent` to container loopback port 7678. No extra Docker
port is published, no host mount or Docker socket enters the container. Port
17679 is a loopback-only service health/control endpoint. The transport is
started automatically and detached from the invoking shell. Retain the checkout
while it runs; a host reboot requires rerunning `create` (stored pairing is
reused), whereas a **container restart does not**. This is not a host boot service.
`status` performs a remote repo read using stored pairing, not a fresh offer.
Every `create`, including one with saved paired state, registers both required
repo paths and reads the registry back before reporting success. An `ok: true`
empty or partial list is not sufficient: create fails with the missing paths.
Rerun `create` to reconcile a recreated or migrated remote registry; this does
not restart an already running current computer.

`restart` restarts the owned container and restores volatile recipe inputs.
The transport also detects Docker restart and refreshes credentials without
user interaction, and refreshes the one-hour App token every 45 minutes. Failed
refresh remains visible at the service `/status` endpoint; it never substitutes
host GitHub authentication. Keychain access uses the existing recipe service,
and all inputs travel only through Docker exec stdin into tmpfs. The long-lived
computer still needs the Mac transport for pairing connectivity.

## Credentials and repos

Pi gets a credential-free provider configuration:

```json
{"providers":{"opencode":{"baseUrl":"https://opencode.ai/zen/go/v1","api":"openai-completions","apiKey":"!cat /run/sdlc/opencode-api-key","models":[{"id":"glm-5.3","reasoning":true,"input":["text"],"contextWindow":128000,"maxTokens":16384}]}}}
```

Pi resolves this command at request time, including chat launches that do not
inherit a login shell. Pi targets the OpenCode Go endpoint
(`https://opencode.ai/zen/go/v1`) with no Zen pay-as-you-go fallback configured
(OpenCode handles Go-to-balance fallback server-side). The pinned Pi rejects an
apiKey-only provider override
and its bundled catalog lacks glm-5.3, so both the base URL and model entry are
explicit. Context/output values are conservative local caps, not claims about
provider maximums or pricing; do not use unset Pi cost metadata as a billing
estimate. The provider installer upgrades only the known legacy configuration
or writes a fresh file; unrelated configuration is refused. No host Pi auth.json, OpenAI/ChatGPT credentials, user
extensions, GitHub login, or Keychain access is installed in the container.
The only App token is scoped to agent-tools, minted/refreshed by the existing
recipe path. `/work/blog` is a public clone registered alongside
`/work/agent-tools`; its helper cannot supply the agent-tools token to blog.
Authenticated blog publication requires its own repo-scoped recipe token path;
this bootstrap does not broaden the existing token to cover multiple repos.

## Default remote worker command

`sdlc-computer` is retired. The coordinator, not a dispatched worker, launches
ephemeral per-workspace containers with `bin/workspace-agent.mjs`, passing the
task via `--spec-file`:

```sh
node bin/workspace-agent.mjs \
  --ticket <JAM-n> --repo JamesMillerBlog/agent-tools \
  --harness <pi|antigravity> --spec-file /path/to/task.md
```

For host workers (defaulting to `antigravity gemini-helium medium`):

```sh
bin/start-agent --target host --repo JamesMillerBlog/agent-tools \
  --item 66 --spec-file /path/to/task.md   # defaults to antigravity gemini-helium medium
```

Targeting the retired `sdlc-computer` via `bin/start-agent` is refused, and
`--target workspace` is currently unavailable because `WORKSPACE_RECIPE_ARGS`
is `null`.

## Host model config and fallback

Host and container model preferences live in one local config file outside the
repo (`${XDG_CONFIG_HOME:-~/.config}/sdlc/config.json`, override with
`SDLC_CONFIG`). See [Local SDLC Model and Agent Config](config.md) for the full
schema, validation commands (`sdlc config show|validate|path`), and hard rules.

By default, a host target starts `antigravity gemini-helium --effort medium`.
When an agent is listed in `host.unavailable`, the launcher walks
`host.fallback` in order:

1. `pi openai-codex/gpt-6.1-sol --effort medium`
2. `claude --model claude-sonnet-5-5 --effort medium`

Missing, unreadable, or invalid JSON config falls back to those repository
defaults with a warning. Invalid field values are refused with an error naming
the field.

For one release, `START_AGENT_HOST_MODEL_STATE` and `--host-model-state PATH`
remain supported as a deprecated input **only when the config file is absent**
(with a deprecation warning). When the config file exists, the deprecated state
file is ignored.

Claude is allowed only with exactly `claude-sonnet-5-5` at `medium` effort.
Any other Claude model, any caller `--model`/`--agent`/`--effort` override,
`opencode-go`, GLM/opencode on a host target, and any non-`opencode/` model on a
computer target are refused. The computer target still requires the lifecycle
proof marker and ignores `host.unavailable` and the deprecated host state file.

`node bin/container-computer.mjs prove` restarts the computer, verifies the
installed payload, requires a real GLM-5.3 answer from container Pi, runs the
containment probes and only then writes the private marker. The launcher prints
the exact `worker-start` command (no secrets) and explicitly skips workspace
setup hooks to avoid nested recipe provisioning.

Use the remote repo ID, never the Mac repo ID or a Mac filesystem path.
The task file is read by the host CLI and delivered over pairing; its body must
be self-contained and end with the placement line required by Orca. Load skill
`sdlc-build.` Explicit `--setup skip` may be needed for an agent-tools checkout
whose inherited setup hooks would otherwise provision another recipe; it does
not alter computer selection or sandboxing.

The Run remains on the Mac. Address the worker by its returned Dispatch ID.
Dispatch-bound replies and `worker_done` omit `--on`; Orca routes them to the
original coordinator over the paired connection. Do not substitute an ordinary
`--environment` mail command. Live end-to-end delivery requires a coordinator
start and a matching worker reply; a successful repo read alone does not prove
this channel or model readiness.

## Computer placement notes

- Orca rejects `--item` with `--on`; `bin/start-agent` omits it for computer
  targets and prints a note. The caller comments results on the item itself.
  Host targets keep `--item`.
- The server runs as `agent` with `HOME=/home/agent`. Orca persists its
  workspace root at first start, so a profile first created under `/root` is
  moved aside (never deleted) by the supervisor and recreated; repos then need
  `node bin/container-computer.mjs create` to re-register (computer-local repo
  IDs change; `bin/start-agent` resolves them each time). Worktrees live under
  `/home/agent/orca/workspaces`.
- Restart re-syncs the supervisor and entrypoint scripts into the container.

## Publication and evidence boundaries

Build changes publish only through `bin/push-from-container.sh`, as the App.
That helper provisions a separate disposable publishing container and does not
make this computer's worker PR proof automatic. The real remote worker must
commit and run `sdlc pr open` inside its own computer workspace as the App.
Use a JAM-351 branch/commit, attach sanitized proof with real exit codes, never
merge. `sdlc / gate` must pass; `grant-valid` stays red until James grants.
No green merge-ready claim is valid while that human gate is red.

No filesystem or TCP probe proves absence of every side channel. Report exact
positive/negative controls, Docker inspect hardening, actual agent UID/caps,
model answer, restart pairing continuity and dispatch reply separately. Never
print pairing offers, credential values, environment dumps or privacy terms.
