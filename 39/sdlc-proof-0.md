# Proof A: Pi + OpenCode paid model answer (no secrets)

Model: `opencode/glm-5.3` (provider `opencode`, Zen; positive cost, ~$0.005 per call).

## Credential findings (structure only)
- Orca OpenCode agent has no paid key. `~/.local/share/opencode/auth.json` holds only an `anthropic` oauth entry; `opencode.json` has only a plugin; its sessions in `opencode.db` use free `opencode/big-pickle` (406 msgs, cost 0).
- Pi `~/.pi/agent/auth.json` `opencode-go` api_key (67 chars, `sk-`) is a different, EXPIRED key: HTTP 401 `api_key_expired` on `opencode-go/glm-5.3`.
- Keychain `sdlc-opencode-api-key` (51 chars, `oc_`) is the working OpenCode Zen key; the same one the container gets.
- 403 "model access disabled" explained: per-model workspace access. qwen3.5-plus, gpt-5.4-nano, minimax-m2.5 are disabled; glm-5.3 is enabled for the same key. Not a wrong endpoint/bad key. Fix for others: enable in OpenCode console (James).

## Host Pi (no OPENCODE_API_KEY in env)
`pi --offline --no-extensions --no-skills --no-session --print --mode json --model opencode/glm-5.3 "Reply with exactly: pong"`
exit 0; provider=opencode model=glm-5.3 answer=`pong` cost total 0.0047058.
Config: `~/.pi/agent/models.json` additive provider `opencode` with `apiKey` = `!security find-generic-password -s sdlc-opencode-api-key -w` (command, no secret stored). Backup: `models.json.bak.A-*`.

## Container (sdlc worker start, default image.lock, stdin to /run/sdlc tmpfs)
`sdlc worker start --repo JamesMillerBlog/blog --task-file /tmp/proofA-task.md --model opencode/glm-5.3 --effort off`
Run 1 exit 1: pinned Pi 0.78.0 `Unknown option: --` (worker.js passed task after `--`). Fixed: task on stdin.
Run 2: worker-121a0c3d5ac38aec072e6e459926e9cf, start exit 0, status finished, Pi exitCode 0, provider=opencode model=glm-5.3 answer=`pong` cost 0.0007887. `sdlc worker stop` exit 0 removed 1.
No egress change; no key in docker inspect/env/image.

Re-run 2026-12-20 with `opencode/glm-5.3` per James (listed by Pi catalog for provider opencode): host exit 0 answer pong; container worker start exit 0, Pi exit 0, answer pong; worker stop exit 0 removed 1. Earlier glm-5.3-flash runs also passed. Container Pi 0.78 warns model not in its catalog and uses it as a custom id (works).
