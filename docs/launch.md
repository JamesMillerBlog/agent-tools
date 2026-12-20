# Direct container worker launch (route D / JAM-353)

Status: implemented and contract-tested; successful live model execution is
**not proven**. Approved pinned-image probes all failed:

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
An available approved OpenCode model is required before live route D acceptance.
The harmless-task `worker start` / `worker stop` acceptance run was **not run**
because the required trivial model answer never succeeded. The probe container
was destroyed through the recipe and absence independently checked.

Route D runs Pi directly through `docker exec`, not Orca worker placement.
No `orca`, OpenCode CLI, or Claude CLI is required in the image. No host-Pi
fallback exists. Mac Docker recipe requirements and hardening remain unchanged:
see [recipe.md](recipe.md) and [worker-token.md](worker-token.md).

```sh
sdlc worker start --repo JamesMillerBlog/blog --task-file /tmp/task.md \
  --model opencode/big-pickle --effort off --notify patricia
sdlc worker stop worker-<id>
```

Start blocks until Pi finishes, streams Pi JSON events to stderr, and saves
`pi.jsonl` plus `result.json` in `~/.sdlc/workers/<id>/`. Final stdout contains
worker ID, container ID, log/result paths, model, ISO timestamps and exit code.
`--json` keeps stdout to one CLI envelope; streaming still goes to stderr.
`--output-dir /tmp/proof` puts each run's log/result in a fresh subdirectory
there; private worker state remains under `~/.sdlc/workers/` for stop.

`--model` defaults to `opencode/big-pickle`; only `opencode/<id>` is accepted.
`--effort` maps to Pi `--thinking` (off, minimal, low, medium, high, xhigh).
Unknown/duplicate flags and missing/empty task files fail before provisioning.
Tasks must fit within 512 KiB and travel only through Docker stdin to private
`/run/sdlc/worker-task` tmpfs, never host mounts or command-line prompt text.
Pi runs as UID 1001 (`agent`) in `/work/<repo>`, non-interactively, with session
saving, extensions and automatic context discovery disabled. Pi reads task
contents as its prompt. Provider error events count as failure even if Pi
returns zero; an absent assistant response is also failure.

The wrapper reads `/run/sdlc/opencode-api-key` into `OPENCODE_API_KEY` only
inside the container. Never put key values in Docker argv, result files,
notification summaries or proof commands. The normal recipe delivers the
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
Default is no mail. Mail failure is recorded as `notification: failed` but does
not change the worker's exit code. Orca is used only for this optional mail,
never placement. Run exit code remains nonzero for provisioning, transfer,
Pi, journal or result-write failure. Partial setup failures trigger recipe
cleanup. After Pi runs, container stays available for inspection until stop.
Stop validates saved worker identity and uses recipe ownership checks; repeated
stop is safe. Host interruption can leave a `started` record and live container:
use printed worker ID with stop before retrying; no automatic host relaunch.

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
real command exits and cleanup evidence are recorded in `/tmp/proof-cp3c.md`.
No tokens, credentials, private project content, pushes or settings changes belong in
that proof. Model tool output is agent-generated data, not hardware attestation;
independent Docker inspection and containment probes remain required.
