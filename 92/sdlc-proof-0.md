# Computer bridge supervisor proof

## Tests (red then green)

| Step | Command | Exit |
|------|---------|------|
| Red (supervisor module absent) | `npx vitest run test/computer-bridge-supervise.test.js` | 1 (`no tests`, import fails) |
| Green | `npx vitest run test/computer-bridge-supervise.test.js test/computer.test.js` | 0 (2 files, 46 tests passed) |

Cases covered with injected fakes (health fetch, spawn, container-running, state,
environment list): healthy no-op, dead restarted + pairing rechecked, foreign
port refused, container stopped skipped, no state skipped, restart failure
nonzero, restarted-but-unlisted nonzero, idempotent second run, one failure does
not block the other computer, `startBridge` spawns only the bridge (never docker).

Full suite: 3 files fail to load on this host because the `yaml` package is not
installed (`grant-job-workflow`, `merge-queue`, `recheck-concurrency`); same
failure without this change.

## Live host run (keith-computer idle, no job in flight)

1. Killed only the keith-computer bridge process. `/health` on its control port: connection refused.
2. `node bin/computer-bridge-supervise.mjs` with `SDLC_KEITH_*` unset, exit 0:

```
sdlc-computer healthy
keith-computer restarted
```

3. `/health` on the keith control port returned the computer state id again.
4. Rerun: exit 0, both `healthy` (idempotent).
5. `docker ps`: both containers uptime unchanged (no container restart).
