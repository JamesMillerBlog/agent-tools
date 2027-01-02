# Local SDLC Model and Agent Config

Model and agent preferences live in one local config file outside the
repository so changing models needs no repo PR:

- Default path: `${XDG_CONFIG_HOME:-~/.config}/sdlc/config.json`
- Override path: `SDLC_CONFIG` environment variable (used by tests)

This file is never mounted into worker containers and workers cannot write it.
It shares `config.json` with existing `sdlc token` fields (`app_id`,
`installation_id`, `allowed_repos`); `sdlc config show` only prints model and
agent preference fields and never prints other keys or secrets.

## Schema (version 1)

```json
{
  "version": 1,
  "host": {
    "workers": {
      "agent": "antigravity",
      "model": "gemini-helium",
      "effort": "medium"
    },
    "fallback": [
      {
        "agent": "pi",
        "model": "openai-codex/gpt-6.1-sol",
        "effort": "medium"
      },
      {
        "agent": "claude",
        "model": "claude-sonnet-5-5",
        "effort": "medium"
      }
    ],
    "unavailable": []
  },
  "container": {
    "workers": {
      "agent": "pi",
      "model": "opencode/glm-5.3",
      "effort": "medium"
    }
  }
}
```

### Fields

| Field | Description |
| --- | --- |
| `version` | Must be integer `1`. |
| `host.workers` | Primary host placement (`{ agent, model, effort }`). |
| `host.fallback` | Ordered list of host placements used when the primary agent is marked unavailable. |
| `host.unavailable` | List of agent IDs currently marked down (written by the coordinator probe script). |
| `container.workers` | Container placement (`{ agent, model, effort }`). |

Per-purpose overrides (e.g. `purposes`, `overrides`) are not allowed.

## Defaults

When the config file is missing, unreadable, or contains invalid JSON, the
loader returns these repository defaults plus a clear warning (never crashing
all worker starts):

- `host.workers`: `antigravity` / `gemini-helium` / `medium`
- `host.fallback`:
  1. `pi` / `openai-codex/gpt-6.1-sol` / `medium`
  2. `claude` / `claude-sonnet-5-5` / `medium`
- `host.unavailable`: `[]`
- `container.workers`: `pi` / `opencode/glm-5.3` / `medium`

Invalid field **values** are refused with a clear error naming the offending
field.

## Hard rules enforced in code

Config cannot loosen any of the following rules:

1. **Container-only GLM**: any `glm` or `opencode/*` model is refused for
   `host.workers` and every entry in `host.fallback`.
2. **No worker overrides**: `bin/start-agent` continues to refuse `--agent`,
   `--model`, and `--effort` caller flags.
3. **GLM hold flag**: stays in code/state and cannot be configured or cleared
   via config (any `*hold*` key is refused).
4. **No `opencode-go`**: refused everywhere (host and container).
5. **Allowlisted agents only**: `antigravity`, `pi`, `claude`.
6. **Allowlisted models per agent**:
   - `antigravity` (host): `/^gemini-[a-z0-9._-]+$/`
   - `pi` (host): `/^openai-codex\/[a-z0-9._-]+$/`
   - `claude` (host): `/^claude-sonnet-5-5$/` at effort `medium` only (extending
     this requires a repo PR)
   - `pi` (container): `/^opencode\/[a-z0-9._-]+$/`
7. **Allowed efforts**: `none`, `minimal`, `low`, `medium` (`medium` only for
   `claude`). Values above `medium` (`high`, `xhigh`, `max`) and high-effort
   model variant names are hard-rejected.
8. **No per-purpose overrides**: unknown override keys are refused.

## How to change models

Edit `${XDG_CONFIG_HOME:-~/.config}/sdlc/config.json` and validate:

```sh
sdlc config path
sdlc config validate
sdlc config show
```

- `sdlc config path`: prints the resolved config file path.
- `sdlc config show`: prints effective config and whether each field came from
  `default` or `file`. Exits `1` on invalid values.
- `sdlc config validate`: validates schema, JSON syntax, and hard rules. Exits
  `0` when valid (or missing with warning), `1` on invalid JSON, unreadable
  file, or invalid values.

To mark an agent temporarily down (for example from a coordinator probe script),
update `host.unavailable`, e.g.:

```json
{
  "version": 1,
  "host": {
    "unavailable": ["antigravity"]
  }
}
```

## Deprecated host-model state file

`START_AGENT_HOST_MODEL_STATE` and `--host-model-state PATH` are kept for one
release as a deprecated input. They are read **only when the config file is
absent** and emit a deprecation warning. When `config.json` exists, the
deprecated state file is ignored with a warning.

## Role Config (`roles`) and Contained Role Launcher (`bin/role-launch.mjs`)

Core roles (`planner`, `builder`, `reviewer`) resolve `{ harness, model, effort }`
from the `roles` section of `config.json` over built-in defaults (subject to
the medium effort cap and forbidden-model rules):

| Role | Default harness | Default model | Default effort |
| --- | --- | --- | --- |
| `planner` | `antigravity` | `gemini-neon` | `medium` |
| `builder` | `antigravity` | `gemini-helium` | `medium` |
| `reviewer` | `pi` | `opencode/glm-5.3` | `medium` |

Inspect effective role placements with:

```sh
sdlc config show
sdlc config role planner
sdlc config role builder --json
sdlc config role reviewer
```

Launch any role inside an ephemeral workspace container with the single
config-driven launcher:

```sh
node bin/role-launch.mjs --role planner --ticket JAM-468 --repo JamesMillerBlog/agent-tools --spec-file spec.md --out-dir ./handoff/OUT
node bin/role-launch.mjs --role builder --ticket JAM-468 --repo JamesMillerBlog/agent-tools --spec-file spec.md --out-dir ./handoff/OUT --print-argv
```

- **No caller overrides:** `--model`, `--harness`, and `--effort` flags are
  refused with exit `2`. Switching harnesses or models is a `config.json` edit
  only.
- **Shell-free `--print-argv`:** prints the exact JSON argv array passed to
  `bin/workspace-agent.mjs` without shell interpolation.
- **Max-4 concurrent slot cap:** `bin/role-launch.mjs` checks active
  containers labelled `dev.sdlc.recipe=mac-docker` and
  `dev.sdlc.kind=workspace`, and refuses overflow with exit `75`.
  `--max-slots` cannot exceed `4` (exit `2`).
- **Role-scoped `agy` headless permissions:**
  - `planner` and `reviewer` may read `/work` and write **only** to
    `/work/<repoName>/OUT`; repo source paths, `.git`, `/run/sdlc`, and mutating
    commands are denied.
  - `builder` may edit `/work/<repoName>` uncommitted; test runners (run by the
    host verifier), `git add/commit/push/reset/checkout/clean/stash`, `gh`,
    `curl`, `wget`, `.git`, and `/run/sdlc` are denied.
- **Safe `OUT/` copy-back:** when `--out-dir` is set, plain regular files are
  extracted from container `/work/<repoName>/OUT` after the harness exits and
  before `recipe destroy` in `finally`. Symlinks, special files, `..` traversal,
  absolute paths, `.git` entries, and missing `OUT/DONE` are rejected. SHA-256
  digests for every `OUT/test/*` file are printed on stdout.
- **Headless `agy` specs:** write specs instructing one command per
  `run_command` call (no compound shell chains) so prefix-matched headless
  permissions work reliably.
