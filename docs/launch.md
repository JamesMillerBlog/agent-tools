# Direct container worker launch (route D / JAM-353)

For Orca-supervised child workers on an explicitly paired container computer,
see [Container computer](computer.md). Route D below remains a separate direct
Pi execution path; it does not imply remote dispatch/mail acceptance.

Status: live **test-command mechanics proven** (container, stdin task, logs,
result, run journal and worker stop); Pi+OpenCode model answer remains
**not proven**. Initial free-model pinned-image probes all failed:

| Model | HTTP status | Outcome |
| --- | --- | --- |
| `opencode/big-pickle` (initial and final approved retry) | 429 | Free usage limit reached |
| `opencode/deepseek-v4-flash-free` | 400 | Model is unavailable |
| `opencode/mimo-v2.5-free` | 400 | Model is unavailable |
| `opencode/nemotron-3-super-free` | 400 | Model is unavailable |

Every invocation exited 1. The requested `deepseek-v4.1-flash-free` ID was
absent from that Pi catalog; the table uses the installed DeepSeek ID.
Additional probes were explicitly approved after the initial two failures;
no third round, paid-model substitution or auth change was made. Pi/SDK can
internally retry HTTP requests: the final single Big Pickle invocation traced
four requests to `opencode.ai:443` before its final 429.
Three subsequently approved low-cost, positive-priced catalog models also
failed: `opencode/qwen3.5-plus`, `opencode/gpt-5.4-nano` and
`opencode/minimax-m2.5` each returned HTTP 403, model access disabled in the
workspace. Each SDK probe used at most 64 output tokens, zero retries and the
existing container key; no workspace access settings or auth were changed.
These SDK probes are not Pi worker acceptance.
An available approved OpenCode model is required before live route D acceptance.
The real-Pi harmless-task acceptance run was **not run** because the required
trivial model answer never succeeded. The original model-probe container was
destroyed through the recipe and absence independently checked. A subsequent
explicitly test-only worker run passed: container hostname matched Docker ID,
user `agent`/UID 1001, dockerenv present, task SHA-256 matched stdin payload,
external IP TCP443 and Docker-host SSH blocked, OpenCode TCP443 reachable, and
empty-directory git status returned 128. Result and both journal lines were
saved outside Git. `worker stop` returned zero and independent Docker lookup
found no remaining container. This is mechanics evidence only, not model proof.

## OpenCode credential and model access (JAM-353 follow-up)

- Container key: Keychain `sdlc-opencode-api-key` (OpenCode Zen key), piped over
  `docker exec -i` stdin into `/run/sdlc/opencode-api-key` tmpfs by
  `sdlc worker start` / `sdlc recipe create`. It is never an env var in
  `docker inspect`, an image layer or a mounted file.
- Host Pi intentionally has no OpenCode provider. Do not restore it or route GLM
  through host Pi. `bin/start-agent` reads local model preferences from
  `${XDG_CONFIG_HOME:-~/.config}/sdlc/config.json` (override `SDLC_CONFIG`; see
  [config.md](config.md)), defaulting to host `antigravity` `gemini-helium`
  medium with fallback order `[pi openai-codex/gpt-6.1-sol medium, claude
  claude-sonnet-5-5 medium]`, or container Pi `opencode/glm-5.3` only with the
  lifecycle's private successful-proof marker. Deprecated host state file
  (`START_AGENT_HOST_MODEL_STATE` or `--host-model-state PATH`) is read only
  when the config file is absent, with a deprecation warning. Claude is allowed
  only as `claude-sonnet-5-5` medium. Caller model/agent/effort overrides, any
  other Claude model, GLM on host, and `opencode-go` are refused. Legacy
  opencode-go credentials are not used by either route.
- Orca's OpenCode agent holds no paid key: `~/.local/share/opencode/auth.json`
  contains only an Anthropic OAuth entry, and its sessions use free
  `opencode/big-pickle`. There is no hidden paid credential to reuse.
- HTTP 403 "model access disabled" is a per-model workspace access setting and does not mean the credential is invalid.
  `qwen3.5-plus`, `gpt-5.4-nano` and `minimax-m2.5` are disabled for this
  workspace, while `opencode/glm-5.3` answers with the same key.
  Enable models in the OpenCode console to use others.
- The pinned image Pi (0.78.0) rejects the `--` argv separator, so the task is
  fed to Pi on stdin, not argv.

Route D runs Pi directly through `docker exec`, not Orca worker placement.
No `orca`, OpenCode CLI, or Claude CLI is required in the image. No host-Pi
fallback exists. Mac Docker recipe requirements and hardening remain unchanged:
see [recipe.md](recipe.md) and [worker-token.md](worker-token.md).

```sh
sdlc worker start --repo JamesMillerBlog/blog --task-file /tmp/task.md \
  --model opencode/big-pickle --effort none --notify patricia
sdlc worker stop worker-<id>
```

Start blocks until Pi finishes, streams Pi JSON events to stderr, and saves
`pi.jsonl` plus `result.json` in `~/.sdlc/workers/<id>/`. Final stdout contains
worker ID, container ID, log/result paths, model, ISO timestamps and exit code.
`--json` keeps stdout to one CLI envelope; streaming still goes to stderr.
`--output-dir /tmp/proof` puts each run's log/result in a fresh subdirectory
there; private worker state remains under `~/.sdlc/workers/` for stop.

`--model` defaults to `opencode/big-pickle`; only `opencode/<id>` is accepted.
`--effort` accepts `none`, `minimal`, `low`, or `medium` (capped at `medium`; `high`, `xhigh`, and `max` are rejected) and maps `none` to Pi `--thinking off`.
Unknown/duplicate flags and missing/empty task files fail before provisioning.
Tasks must fit within 512 KiB and travel only through Docker stdin to private
`/run/sdlc/worker-task` tmpfs, never host mounts or command-line prompt text.
Pi runs as UID 1001 (`agent`) in `/work/<repo>`, non-interactively, with session
saving, extensions and automatic context discovery disabled. Pi reads task
contents as its prompt. Provider error events count as failure even if Pi
returns zero; an absent assistant response is also failure.

Pi resolves `!cat /run/sdlc/opencode-api-key` from credential-free provider
configuration inside the container. Recipe creation and worker start read
Keychain directly; neither relies on host Pi configuration. No key is exported
into any process environment, including inside the container. Never put key
values in Docker argv, result files, notification summaries or proof commands. The normal recipe delivers the
key and scoped GitHub token. Public proof mode `SDLC_PUBLIC_CLONE=1` remains
restricted to `JamesMillerBlog/blog`: no App key is read, no GitHub token is
minted; worker start supplies only the OpenCode key from Keychain over stdin.
Successful execution in this mode would prove model execution and public clone,
not private-repo authentication; it has not yet succeeded in the live proof.

`--container-image-override <ref>` overrides `image.lock` for this invocation
only, without rewriting it. Intended for local digest verification before an
image bump; default remains pinned digest. No egress override is passed.

Each accepted start appends `started`, then `finished` or `failed`, JSON lines
to `~/.sdlc/worker-runs.jsonl`. Records include task path and SHA-256 (not task
contents), repo, container ID, model, start/end ISO timestamps, exit code and
result path. Journal writes serialize with a private directory lock, one
append write per JSON line, followed by fsync; stale locks fail closed rather
than being stolen. State/result replacement is atomic; files are mode 0600,
directories 0700. These host paths are readable by detector/Patricia running
as the same host user, never mounted into the worker.

`--notify <bot>` optionally invokes host `orca orchestration send --to bot:<bot>
--type status` with result metadata and result-file path, never task text.
Default is no mail. Orca rejects explicit mail to the chat/bot that started
the worker; `--notify` can target a **different** bot only. No dispatch-bound
routing workaround is attempted. The run journal is the primary channel: the
starting bot reads the result-file path from command output. Mail failure is
recorded as `notification: failed` but does not change the worker's exit code. Orca is used only for this optional mail,
never placement. Run exit code remains nonzero for provisioning, transfer,
Pi, journal or result-write failure. Partial setup failures trigger recipe
cleanup. After Pi runs, container stays available for inspection until stop.
Stop validates saved worker identity and uses recipe ownership checks; repeated
stop is safe. Host interruption can leave a `started` record and live container:
use printed worker ID with stop before retrying; no automatic host relaunch.

## Test-only mechanics proof (not production)

For containment and plumbing tests only, double opt in with
`SDLC_WORKER_TEST_MODE=1` and `--test-agent-cmd <shell command>`:

```sh
SDLC_WORKER_TEST_MODE=1 SDLC_PUBLIC_CLONE=1 sdlc worker start \
  --repo JamesMillerBlog/blog --task-file /tmp/harmless-checks.sh \
  --test-agent-cmd 'sh /run/sdlc/worker-task' \
  --output-dir /tmp/mechanics-proof
```

The command runs only through Docker exec as UID 1001, after the same container,
dockerenv and egress-marker checks. Task bytes, ownership state, streamed log,
result, run journal and best-effort notification share the normal worker path.
Test commands cannot select a model or effort. They skip Pi's assistant-event
success requirement and use the command's real exit code. Test logs are named
`agent.log`; result and both journal records explicitly say
`executionMode: test-command`, `model: null`. These records **never prove a Pi
or model answer**, even when status is finished. Production Pi records say
`executionMode: pi`. Public-clone test mode does not load any provider key or
GitHub credential. Never put secrets in the test command or task file.

Test notification calls use a stub Orca executable with `--notify Keith`;
live mechanics proof sends no real bot mail because Keith self-target mail was
refused. This proves notification plumbing, not live bot delivery. The proof
image has no curl, so approved network checks use Node `net.connect` with a
five-second timeout (no image changes). A missing curl executable (127) is
never accepted as evidence of blocked egress.

The original repeated proof used explicit `--container-image-override` with
`ghcr.io/jamesmillerblog/agent-tools/sdlc@sha256:008629d8b2f1bd9a12625ff3bff8305746f7b706de3c0c487ab06218fbf1044c`.
The old `image.lock` digest
`sha256:73d4275a31dc62fbf239aa2f79d7b8a7b2fc25004accfe5d3229dcfb3102af58`
failed closed with `Egress policy not enforced; image too old`; no fallback or
policy bypass was used. Main now pins the same hardened `008629d8` digest;
CP3d repeats the mechanics proof using this default, without an image override.
TCP controls do not establish TLS/HTTPS transaction success.

Successful bot mail records `notificationExitCode: 0`, target and parsed Orca
message ID; failure records `notification: failed` and no fabricated exit code.
Stop uses the same ownership-checked `sdlc worker stop <id>` for either mode.
Do not enable this seam in production or use its success as model readiness.

## Evidence and limits

Route A was false for tested image (no Orca executable). Route B was blocked
on desktop-only SSH target import and lacked supported CLI worker placement.
Neither route is silently attempted. Route D is not an Orca-supervised worker
and does not provide Orca dispatch mail from inside the container.

Executed containment checks passed for `opencode.ai:443` and `github.com:443`
as positive controls, while `1.1.1.1:443`, `8.8.8.8:443`, `example.com:443` and
`host.docker.internal:22` stayed blocked. Hostname-only instrumentation of
Pi's outgoing HTTPS calls independently traced `opencode.ai:443`.
`opencode.ai` was already present in `image/egress-allow`; no firewall/allowlist
widening or image change was needed, so no egress patch is required.

Live execution details, exact image digest, model responses, containment probes,
real command exits and cleanup evidence are recorded in `/tmp/proof-cp3c.md`
and the default-image follow-up `/tmp/proof-cp3d.md`. App publication uses
`bin/push-from-container.sh <branch> --summary '<text>' --verification '<text>' --risks '<text>' --proof /tmp/proof-cp3d.md` (or `--body-file`; see `docs/pr-body.md`); repeat
`--proof` for additional artifacts. Proof bytes travel through Docker stdin,
are scanned by the container PR CLI privacy gate, and are attached through
`sdlc pr open`, never host GitHub credentials.
No tokens, credentials, private project content, pushes or settings changes belong in
that proof. Model tool output is agent-generated data, not hardware attestation;
independent Docker inspection and containment probes remain required.
