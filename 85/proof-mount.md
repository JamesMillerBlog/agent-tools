# Proof: recursive read-only bind mount flag
Head: 071148ad457a132a9903d9c4ae331ced6d340eed

Problem: keith-computer create failed with a withheld docker error. Docker 28.1.1 rejects --mount ...,readonly,bind-recursive=readonly without bind-propagation=rprivate ("option bind-recursive=readonly requires bind-propagation=rprivate"), reproduced by the coordinator with plain docker run.

Command 1: npx vitest run test/keith-computer-lib.test.js
exit code: 0 (18 of 18 passed)

Live check by the coordinator on the host (docker 28.1.1): docker run --rm --mount type=bind,source=<vault project dir>,target=/vault/agentic-sdlc,readonly,bind-recursive=readonly,bind-propagation=rprivate alpine:3 sh -c ls and touch: ls lists the files (exit 0), touch fails with Read-only file system (write refused, expected).
PASS: mount accepted and write refused (expected both)
