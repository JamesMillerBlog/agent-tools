# Computer proof after image rebuild (JAM-351)

- Computer on image a3b02e689dc8: supervisor and orcad CapBnd/CapEff/CapPrm all 0, NoNewPrivs 1 (read from /proc status, exit 0).
- emptyBoundingCaps=false was a measurement artefact: a plain `docker exec` inherits Docker's default bounding set (root exec showed 00000000000411eb). Through an Orca terminal (the prove path) CapBnd and CapEff are both 0.
- ghLoginUnavailable=false was real behaviour change: the rebuilt image's /usr/local/bin/gh wrapper (JAM-355) reads /run/sdlc/token on each call, so `gh auth status` exits 0 as agent-sdlc-tools[bot] via GH_TOKEN. No /home/agent/.config/gh, no hosts.yml, no keyring; git credential helper is the tmpfs app-token helper only.
- Probe now requires exit 1 (no login) or exactly one login, agent-sdlc-tools[bot] via GH_TOKEN, with no keyring/hosts.yml/oauth source; synthetic tests cover human, keyring, extra and other-exit cases. No other probe was changed or skipped.
- `npx --no-install vitest run test/computer.test.js test/start-agent.test.js`: exit 0, 43 passed.
- `node bin/container-computer.mjs prove`: exit 0; restartExit, modelExit, probesExit, manifestExit all 0; 319 files; proof marker rewritten.
