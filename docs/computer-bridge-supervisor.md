# Computer bridge supervisor

`bin/lib/computer-bridge.mjs` is a detached host process that holds the
loopback control port for each paired computer. If it dies the computer shows
Reconnecting in Orca although the container and orcad are healthy.
`bin/computer-bridge-supervise.mjs` is a deterministic (no model) watchdog.

## Behaviour

For `keith-computer` only (`sdlc-computer` is retired; the watchdog does not restart a dead `sdlc-computer` bridge):

1. Skip if there is no state file or the container is not running.
2. `GET http://127.0.0.1:<controlPort>/health` must return the state id.
   Match: no-op (`healthy`).
3. Nothing answering: restart only the bridge through the existing
   `startBridge` path (`create` already-installed path), then check
   `orca environment list` shows the computer (`restarted`, else `failed`).
4. Another service answering on the port: refuse (`refused`), exit nonzero.

It never restarts containers, never clears tmpfs, never touches credentials,
and needs no `SDLC_KEITH_*` environment. A failure on one computer does not stop
the other. Exit code: 0 when everything is healthy, restarted or skipped; 1
otherwise. One line per computer per run is appended to
`${XDG_CONFIG_HOME:-~/.config}/sdlc/computer-bridge-supervise.log`.

Pairing is only verified, never recreated: re-pairing needs the pairing offer
and stays with `container-computer.mjs create`.

## Install (launchd, per user)

`tools/com.sdlc.computer-bridge-supervise.plist.template` holds placeholders
only: `__NODE_BIN__`, `__REPO_DIR__`, `__PATH__` (must include the directory of
`docker`), `__HOME__`. `AbandonProcessGroup` is set so launchd does not kill the
restarted bridge when the job exits.

```sh
REPO_DIR=/path/to/agent-tools
DEST="$HOME/Library/LaunchAgents/com.sdlc.computer-bridge-supervise.plist"
sed -e "s|__NODE_BIN__|$(command -v node)|g" \
    -e "s|__REPO_DIR__|$REPO_DIR|g" \
    -e "s|__PATH__|$(dirname "$(command -v docker)"):$(dirname "$(command -v node)"):/usr/bin:/bin|g" \
    -e "s|__HOME__|$HOME|g" \
    "$REPO_DIR/tools/com.sdlc.computer-bridge-supervise.plist.template" > "$DEST"
plutil -lint "$DEST"
launchctl bootstrap "gui/$(id -u)" "$DEST"
```

The rendered file lives outside the repo; never commit it.

## Uninstall

```sh
launchctl bootout "gui/$(id -u)/com.sdlc.computer-bridge-supervise"
rm "$HOME/Library/LaunchAgents/com.sdlc.computer-bridge-supervise.plist"
```

## Manual run

```sh
node bin/computer-bridge-supervise.mjs; echo "exit=$?"
tail "${XDG_CONFIG_HOME:-$HOME/.config}/sdlc/computer-bridge-supervise.log"
```
