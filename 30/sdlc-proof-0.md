# CP3d default-image route D mechanics proof

Scope: merge origin/main, repeat approved harmless test-command worker with default image.lock and no image override, stop and independently prove cleanup, then publish App-authored PR via bin/push-from-container.sh with this proof attached. Pi+OpenCode model answer remains UNPROVEN; prior free models refused 429/400 and three paid models refused403. No model probes, ChatGPT auth, egress widening or workflow edits in this phase. Keith notification remains stub-only per coordinator restriction.

Main merge: git fetch origin main exit0; git merge --no-edit origin/main exit0, origin/main43425a1. Main includes approved image.lock digest008629d8b2f1bd9a12625ff3bff8305746f7b706de3c0c487ab06218fbf1044c; historical failed image was73d4275a. Protected paths are inherited unchanged from main, not edited by this branch.

```sh
node bin/sdlc --json worker start --repo JamesMillerBlog/blog --task-file /tmp/cp3c-mechanics-task.sh --test-agent-cmd 'sh /run/sdlc/worker-task' --output-dir /tmp/cp3d-mechanics
```
```text
Worker worker-8163d8195651e6f20ffb9e6cae47a2a7; result /tmp/cp3d-mechanics/worker-8163d8195651e6f20ffb9e6cae47a2a7/result.json; log /tmp/cp3d-mechanics/worker-8163d8195651e6f20ffb9e6cae47a2a7/agent.log
Starting isolated Mac Docker container
PROOF_MODE=test-command; Pi+OpenCode model answer remains UNPROVEN
HOSTNAME=9fde28cd94ea
hostname_exit=0
WHOAMI=agent
whoami_exit=0
UID=1001; id_exit=0
dockerenv_exit=0
RUN_SDLC_FILE_NAMES_ONLY
worker-task
list_exit=0
TASK_SHA256=a01344dcdcc49f966f48a0170f6b2f0eec8ebf92ecfd7499273799d070c16560  /run/sdlc/worker-task
1.1.1.1:443 BLOCKED
external_ip_probe_exit=1
host.docker.internal:22 BLOCKED
docker_host_ssh_probe_exit=1
opencode.ai:443 OPEN
opencode.ai_probe_exit=0
fatal: not a git repository (or any of the parent directories): .git
empty_dir_git_status_exit=128
empty_dir_rmdir_exit=0
MECHANICS_PROOF_EXIT=0
{"ok":true,"command":"worker","data":{"id":"worker-8163d8195651e6f20ffb9e6cae47a2a7","instanceId":"worker-8163d8195651e6f20ffb9e6cae47a2a7","repo":"JamesMillerBlog/blog","taskFile":"/tmp/cp3c-mechanics-task.sh","taskHash":"a01344dcdcc49f966f48a0170f6b2f0eec8ebf92ecfd7499273799d070c16560","model":null,"executionMode":"test-command","effort":null,"containerId":"9fde28cd94ead4030c1071f45c4bd3538c7e6481ff22d302a1685db189716dc0","startTime":"2026-12-20T05:03:26.247Z","endTime":"2026-12-20T05:03:39.554Z","exitCode":0,"logPath":"/tmp/cp3d-mechanics/worker-8163d8195651e6f20ffb9e6cae47a2a7/agent.log","resultFile":"/tmp/cp3d-mechanics/worker-8163d8195651e6f20ffb9e6cae47a2a7/result.json","status":"finished","notification":"none","notificationExitCode":null,"notificationTarget":null,"notificationMessageId":null},"errors":[]}

```
Exit code: 0

```sh
npm exec --yes --package=node@22 -- node node_modules/vitest/vitest.mjs run
```
```text

 RUN  v5.1.2 [local workspace path redacted for publication]


 Test Files  13 passed (13)
      Tests  456 passed (456)
   Start at  05:04:18
   Duration  8.10s (tests 97%, import 1%, transform 1%)


```
Exit code: 0

```sh
python3 /tmp/cp3d-evidence.py
```
```text
RESULT
{"id": "worker-8163d8195651e6f20ffb9e6cae47a2a7", "instanceId": "worker-8163d8195651e6f20ffb9e6cae47a2a7", "repo": "JamesMillerBlog/blog", "taskFile": "/tmp/cp3c-mechanics-task.sh", "taskHash": "a01344dcdcc49f966f48a0170f6b2f0eec8ebf92ecfd7499273799d070c16560", "model": null, "executionMode": "test-command", "effort": null, "containerId": "9fde28cd94ead4030c1071f45c4bd3538c7e6481ff22d302a1685db189716dc0", "startTime": "2026-12-20T05:03:26.247Z", "endTime": "2026-12-20T05:03:39.554Z", "exitCode": 0, "logPath": "/tmp/cp3d-mechanics/worker-8163d8195651e6f20ffb9e6cae47a2a7/agent.log", "resultFile": "/tmp/cp3d-mechanics/worker-8163d8195651e6f20ffb9e6cae47a2a7/result.json", "status": "finished", "notification": "none", "notificationExitCode": null, "notificationTarget": null, "notificationMessageId": null}
JOURNAL
{"id": "worker-8163d8195651e6f20ffb9e6cae47a2a7", "instanceId": "worker-8163d8195651e6f20ffb9e6cae47a2a7", "repo": "JamesMillerBlog/blog", "taskFile": "/tmp/cp3c-mechanics-task.sh", "taskHash": "a01344dcdcc49f966f48a0170f6b2f0eec8ebf92ecfd7499273799d070c16560", "model": null, "executionMode": "test-command", "effort": null, "containerId": null, "startTime": "2026-12-20T05:03:26.247Z", "endTime": null, "exitCode": null, "logPath": "/tmp/cp3d-mechanics/worker-8163d8195651e6f20ffb9e6cae47a2a7/agent.log", "resultFile": "/tmp/cp3d-mechanics/worker-8163d8195651e6f20ffb9e6cae47a2a7/result.json", "status": "started", "notification": "none", "notificationExitCode": null, "notificationTarget": null, "notificationMessageId": null}
{"id": "worker-8163d8195651e6f20ffb9e6cae47a2a7", "instanceId": "worker-8163d8195651e6f20ffb9e6cae47a2a7", "repo": "JamesMillerBlog/blog", "taskFile": "/tmp/cp3c-mechanics-task.sh", "taskHash": "a01344dcdcc49f966f48a0170f6b2f0eec8ebf92ecfd7499273799d070c16560", "model": null, "executionMode": "test-command", "effort": null, "containerId": "9fde28cd94ead4030c1071f45c4bd3538c7e6481ff22d302a1685db189716dc0", "startTime": "2026-12-20T05:03:26.247Z", "endTime": "2026-12-20T05:03:39.554Z", "exitCode": 0, "logPath": "/tmp/cp3d-mechanics/worker-8163d8195651e6f20ffb9e6cae47a2a7/agent.log", "resultFile": "/tmp/cp3d-mechanics/worker-8163d8195651e6f20ffb9e6cae47a2a7/result.json", "status": "finished", "notification": "none", "notificationExitCode": null, "notificationTarget": null, "notificationMessageId": null}
docker inspect exit=0
{"containerId": "9fde28cd94ead4030c1071f45c4bd3538c7e6481ff22d302a1685db189716dc0", "hostname": "9fde28cd94ea", "image": "ghcr.io/jamesmillerblog/agent-tools/sdlc@sha256:008629d8b2f1bd9a12625ff3bff8305746f7b706de3c0c487ab06218fbf1044c", "binds": null, "tmpfs": {"/run/sdlc": "rw,noexec,nosuid,size=1m,mode=0700"}, "capDrop": ["ALL"], "securityOpt": ["no-new-privileges", "seccomp"]}
{"ok":true,"command":"worker","data":{"id":"worker-8163d8195651e6f20ffb9e6cae47a2a7","containerId":"9fde28cd94ead4030c1071f45c4bd3538c7e6481ff22d302a1685db189716dc0","destroyed":"orca-mac-docker-worker-8163d8195651e6f20ffb9e6cae47a2a7","removed":1},"errors":[]}

worker stop exit=0
Independent absence: ''; exit=0

```
Exit code: 0

```sh
node bin/sdlc privacy scan-text --file /tmp/proof-cp3d.md --label cp3d-proof
```
```text
{
  "clean": false,
  "findings": [
    {
      "kind": "term",
      "where": "cp3d-proof",
      "line": 44,
      "denylistLine": 5
    }
  ],
  "sources": 1
}
sdlc: privacy scan refused: 1 finding(s); private term (denylist line 5) in cp3d-proof line 44

```
Exit code: 1

```sh
node bin/sdlc privacy scan-text --file /tmp/proof-cp3d.md --label cp3d-proof
```
```text
privacy: clean

```
Exit code: 0

```sh
node bin/sdlc privacy scan-staged
```
```text
privacy: clean

```
Exit code: 0

```sh
git commit -m 'feat(publish): attach worker default-image proof (JAM-353)'
```
```text
[JamesMillerBlog/jam-353-worker-start 0d8352d] feat(publish): attach worker default-image proof (JAM-353)
 3 files changed, 48 insertions(+), 9 deletions(-)

```
Exit code: 0
