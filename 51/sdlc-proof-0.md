# Container computer build proof — JAM-351 (in progress)

No pairing offers, credentials, environment dumps, or privacy terms are included.
Repository paths below are relative. This is not an end-to-end acceptance claim.

## Inherited state

- `git status --short; git log -5 --oneline`: exit 0. Checkout clean; base 0e006cc; branch initially had no JAM ticket. No predecessor code changes found.
- `orca environment list --json`: exit 0, empty saved environments.
- Targeted `docker inspect orca-mac-docker-computer`: exit 0. Existing owned recipe container, restart policy `unless-stopped`, Mounts=[], SSH published only on localhost; no running Orca server.
- Inherited server log was consumed with pairing-redaction: exit 0. It reported a missing manifest dependency and then an Electron-fallback failure. No successful inherited pairing/model proof.

## Implemented (not yet accepted live)

- `bin/container-computer.mjs`: recipe-owned identity/hardening checks, shipped-manifest payload bootstrap, pinned Node binary, lifecycle, private pairing, repo registration.
- `bin/lib/computer-entrypoint.sh`: wraps original hardened entrypoint; starts agent server only after egress marker, with empty capability bounding set.
- `bin/lib/computer-supervisor.mjs`: loopback/refuse-public Orca, private tmpfs readiness; no pairing URLs in logs.
- `bin/lib/computer-bridge.mjs`: Mac-loopback stdio transport, restart detection and existing-path credential refresh.
- `src/commands/recipe.js`: non-token runtime-input restoration through existing Keychain/denylist-to-stdin recipe path. Mint remains recipe refresh-token only.
- `docs/computer.md`; synthetic `test/computer.test.js`.
- No image, image.lock, workflow, protected-path or live-bot changes.

## Commands and exits

- `node --check bin/container-computer.mjs`: exit 0.
- Primary LSP diagnostics for five edited JavaScript modules: zero errors (tool result; no process exit claimed).
- `npx vitest run test/computer.test.js test/recipe.test.js`: exit 0, 39 tests passed (before adding CAP_ normalization fixture).
- First `node bin/container-computer.mjs create --node-binary <verified inherited Linux Node binary>`: exit 1, `Orca manifest missing or mismatched: out/mobile-web/manifest.json`. Fix adds the installed app's app.asar.unpacked resource root as another digest-verified source; no manifest checks bypassed.
- Second `node bin/container-computer.mjs create --node-binary <verified inherited Linux Node binary>`: exit 1, `Computer hardening mismatch`. Independent targeted inspect showed Docker's actual CAP_ capability-name prefixes; validator had compared unprefixed recipe constants literally. Normalization fix and synthetic fixture added; no third bootstrap attempted. Stopped after two failed create invocations per task rule.
- `docker inspect ... --format <capability and restart-policy fields only>`: exit 0, Docker represents added caps with CAP_ prefixes. Validator updated to normalize that spelling while still comparing exact allowed set.
- `node --check bin/lib/computer-bridge.mjs`: exit 0.
- `node --check bin/lib/computer-supervisor.mjs`: exit 0.
- `sh -n bin/lib/computer-entrypoint.sh`: exit 0.
- `git diff --check`: exit 0.

- Coordinator explicitly authorized a third bootstrap, because the first two failures were distinct fixed bugs. Third `create` exited 1: `Orca manifest missing or mismatched: ripgrep/linux-arm64/rg`. Failure is in target-manifest payload assembly, before installing any runtime, restarting, minting/refilling credentials, pairing, or repo registration. No fourth attempt made or authorized.
- `npx vitest run test/computer.test.js test/recipe.test.js` after both regression fixtures: exit 0, 40 tests passed.

## Read-only diagnosis after stop

- `npm test`: exit 127, `sh: vitest: command not found`. No checkout-local node_modules/.bin/vitest exists. Earlier focused `npx vitest` runs used available cached Vitest 3.2.7, not package.json's declared 5.1.2. Full-suite retry via `npx --no-install vitest run` completed with **Vitest 3.2.7**, exit 1: 666 passed, 1 failed, 667 total (before adding four packaged-ripgrep cases). Failure: unchanged `test/s3-grant-valid.test.js:232`, main refresh-loop expected a success check write. No dependency installation performed.
- Targeted host file lookup and SHA-256: packaged `Resources/ripgrep/linux-arm64/rg` exists; SHA-256 `e152ea689d6e8420357e592f0d8253b96476c164118ca3e6e13074fa1705ddda` exactly matches target manifest. The target-local template path does not exist. Combined diagnostic shell exits 0 (one `ls` reports the expected missing target-local file; this is diagnosis, not a containment denial).
- Installed distribution metadata: schema 5, linux-arm64-glibc `packagedRipgrep: true`. Read-only extracted `orcad-artifacts.js` explains packaging-only references and computes the single target ripgrep artifact; deployed slots must still own the verified binary.
- Spike proof describes assembling `Resources/{out,orcad-template,node_modules,ripgrep}`. Its report does not preserve every literal copy command, so no exact command is invented here. This implementation instead materializes the verified standalone slot but incorrectly searches only target-template paths for target files.
- Read-only preflight across every common and target manifest entry using the proposed exact packaged-ripgrep fallback: exit 0, `unresolvedAfterProposedFix: []`. No container writes, runtime install, create, refresh or pairing occurred.
- Coordinator authorized exactly the packaged-ripgrep fix, four synthetic cases, one more read-only preflight, then one more create. Fix applied only when packagedRipgrep is true and the entry is exactly the selected target's ripgrep path; Resources bytes still require matching manifest digest and other native target files cannot fall back.
- Four synthetic cases executed: exact-hash packaged Resources success; altered bytes rejection; false packagedRipgrep flag rejection; unrelated native target Resources fallback rejection. `npx --no-install vitest run test/computer.test.js test/recipe.test.js`: exit 0, **Vitest 3.2.7**, 44 tests passed.
- Repeated read-only all-entry preflight: exit 0, unresolved=[]. Fourth `node bin/container-computer.mjs create --node-binary <verified inherited Linux Node binary>` was launched with coordinator authorization and exited 1: `Computer readiness timed out; raw server output withheld`. Manifest assembly and install completed; execution reached readiness polling after container restart and recipe credential refresh (those subprocesses resolved successfully internally but have no separate external exit-code capture, so not independently proven). No pairing or repo registration was reached; no fifth attempt made or authorized. Container now contains the installed runtime, entrypoint wrapper and provider configuration; it remains as assigned. No raw server output or pairing-ready file was printed.

- Pristine HEAD archive baseline: `npx --no-install vitest run test/s3-grant-valid.test.js`, **Vitest 3.2.7**, exit 1, same assertion at line 232; 21 passed, 1 failed. Confirms existing failure independent of computer changes. No protected file changed to address it.

## Post-install read-only diagnosis and final approved repair

- Read-only in-container verification of **all 317** common+target manifest entries under the installed slot: exit 0, issues=[]. This includes emojibase; it is not missing from the current payload. This diagnostic streamed manifest metadata, never credentials, over Docker stdin.
- Metadata-only timestamps: old inherited serve log was 20:28; installed standalone supervisor was 20:45. The old log's Electron-fallback/emojibase error is stale and does not describe this supervisor, which has no Electron fallback.
- `docker exec --user agent <computer> <pinned node> <installed orcad.js> --version`: exit **78**, `The bundled Orca runtime is missing`. No server launch attempted by this version diagnostic.
- Actual cause: orcad resolves its pinned runtime **beside** the slot (`../runtimes/node-<sha>/bin/node`), not arbitrary slot `bin/node`. Repair installs that canonical runtime, links slot bin/node to it, verifies the full installed payload plus runtime checksum inside the container, and runs standalone `--version` before any restart.
- New verifier reports all missing/mismatched paths in one pass, never file contents. Synthetic missing-file and altered-hash cases pass. Deployment executable-file contract also requires journal-file-lock mode 0755; bootstrap now preserves that and tests it.
- `npx --no-install vitest run test/computer.test.js test/recipe.test.js`: **Vitest 3.2.7**, exit 0, **47 passed**.
- Coordinator authorized one final create after these checks. Final `node bin/container-computer.mjs create --node-binary <verified inherited Linux Node binary>` exited **1** again: `Computer readiness timed out; raw server output withheld`. It passed the newly added installed-file verification and prestart orcad version subprocess gates internally (their individual exits were not separately published), then reached readiness timeout. No pairing, repo registration, model invocation, worker dispatch, PR or CI acceptance was reached. Per instruction, stopped without any further diagnostics or create attempts; escalation to Patricia is the coordinator's next step.
- Final session diagnostics (`lens_diagnostics mode=all severity=error`) found no error issues across seven diagnosed files, with two stale files explicitly omitted; this is not a fresh complete-project clean scan.
- Changes remain uncommitted in the assigned worktree. No protected paths, image.lock, workflow, live bot or project configuration were edited. The assigned long-lived container remains with runtime and provider bootstrap installed; no throwaway environment/container was created by this worker. No James UI click was performed; exact zero-click success remains unproven.

## Follow-up dispatch: artifact-version metadata and safe stderr

- New coordinator diagnosis: standalone startup requires slot `.version`. The actual reader validates regex `^\d+\.\d+\.\d+\+[a-f0-9]{12}$`; it does not use desktop app version. Native installer concatenates artifact bytes in `orcadArtifactFilenames` order, SHA-256 truncates to 12 hex characters, prefixes runtime version 0.1.0, and writes `.version` after hashing.
- Read-only comparison of this implementation's artifact ordering with the installed bundle's exported metadata: exit 0; both lists have 317 entries and are identical.
- Read-only derivation against the installed payload: exit 0; `0.1.0+913a6411c676`, exactly the successful spike's artifact version.
- Added generated `.version` to installed checksum verification and synthetic missing/altered/invalid-format tests. Added isolated no-pairing prestart server check, root-only 0600 sanitized error log, and sanitized first-error propagation; supervisor preserves safe startup titles through a write-only root-owned log descriptor, never pairing stdout.
- Primary LSP checks of six changed modules: zero errors; tool result, no process exit claimed.
- `npx --no-install vitest run test/computer.test.js test/recipe.test.js`: **Vitest 3.2.7**, exit **0**, **49 passed**.
- The one authorized create under the new dispatch exited **0**. Computer `sdlc-computer` is running and pairedReachable=true, container identity unchanged, restartPolicy=unless-stopped; both repos registered on that computer.
- `orca repo list --environment sdlc-computer --json`: exit **0**. Computer-local IDs: agent-tools `6702019f-9d54-4a40-bdf6-d49c91473211`, blog `8c36a23f-1e76-4371-a4a3-a4e0a8629acc`.
- Root-only startup log stat: exit **0**; prestart.stderr and server.stderr both UID 0, mode 0600.
- `node bin/container-computer.mjs status`: exit **0**, stored pairing remote read succeeds without a new pairing offer.
- Idempotency validation after adding keep/start/install state selection: second successful `create` exited **0**, independent Docker StartedAt before/after identical; no running worker restart. Validation wrapper exit **0**.
- Remote `orca agent installed`: exit **0**, Pi installed.
- New wrapper `bin/computer-worker.mjs` pins sdlc-computer/new-child/Pi/opencode-glm-5.3/medium and resolves only computer-local repo IDs; no local fallback. Synthetic command-shape/idempotency tests added.
- Updated focused run: **Vitest 3.2.7**, exit **0**, **51 passed**.
- Updated full suite: **Vitest 3.2.7**, exit **1**, **675 passed, 1 baseline grant test failed**, 676 total (before the last two wrapper/idempotency tests); same pristine-HEAD failure previously recorded.

## Container model bootstrap correction

- First real Pi no-tools invocation: exit **1**, `Model glm-5.3 not found` / `No API key found for opencode`. No model answer claimed.
- Non-secret diagnosis: exit **0**, HOME resolves to agent home, expected credential-command configuration exists, tmpfs key file is readable (contents never read or printed by the probe).
- Explicit model-list check: process exit **0** but reported invalid models.json (`apiKey`-only provider requires baseUrl/headers/compat/modelOverrides/models). This is a semantic failure despite CLI exit zero.
- Installed container catalog metadata inspection: first attempt wrong SDK package path, exit **1**; corrected installed package path exit **0**, confirming base URL https://opencode.ai/zen/v1, openai-completions, and no glm-5.3 bundled model. Host-SDK metadata attempt exited **1** because that newer SDK does not export getModels; no further host-SDK lookup attempted and no host auth config was opened.
- Added explicit provider endpoint and glm-5.3 model entry in credential-free `computer-provider.mjs`, with local conservative context/output caps, not advertised provider limits/pricing. Schema/fresh/legacy-upgrade/idempotence/refusal tests added.
- Focused tests: **Vitest 3.2.7**, exit **0**, **54 passed**. Provider script transfer exit **0**, configure exit **0**, GLM model listing exit **0**, now reports the explicit model with thinking support and no configuration warning.
- Second real model invocation launched; pending result. No alternative model or credential used.

## Not proven yet

Restart continuity; actual remote child-worktree placement; container Pi model
answer; dispatch/mail return; App PR; CI gate; grant state. Running paired server,
registered repos and independent filesystem/network probes are now proven below. No James UI click has been performed or
identified as required. Host restart service is not implemented; container
restart recovery is designed, not yet live-proven.

Coordinator agreed to own final remote worker-start because installed Orca
forbids dispatched workers from placing remote helpers with --on. It also
confirmed JAM-351 for build and remote-task branches and no Linear status change.

## Live independent containment proof

- Probe script transfer into the container: exit 0. Orca terminal create over stored pairing: exit 0, execution host linux, primary workspace /work/agent-tools. Initial terminal stream read returned no retained lines (not accepted as output proof); that terminal was closed, exit 0. Second terminal writes non-secret result/real exit files inside container tmp.
- Result read as agent: exit 0; recorded probe process exit **0**. Hostname matched independent Docker ID prefix; UID **1001**, CapEff **0**, CapBnd **0**. Dockerenv and egress marker present. Both proof terminals subsequently closed through Orca, exit 0.
- Filesystem checks all true: Mac Users/Volumes absent; Docker socket, host-services and host-mount paths absent; Keychain executable absent; gh login file absent; gh auth status unavailable (expected process exit 1, not printed as credential evidence). No credential files were opened.
- Positive TCP controls: opencode.ai:443 and github.com:443 connected. Negative controls: host.docker.internal ports 22, 2375 and 6768, public control IP TCP443 and unrelated example.com TCP443 each timed out after successful IPv4 resolution. DNS errors and missing tools are not counted as denied routes. These checks are TCP-level, not TLS proof.
- Independent sanitized Docker inspect: exit 0; Mounts=[], no bind mounts, tmpfs present; capDrop ALL plus exact recipe capability set; no-new-privileges and explicit non-unconfined seccomp; memory/swap both 4 GiB, pids limit 1024; only SSH published on IPv4 localhost. No credential env variables in Docker config; no egress override variable. Raw environment/configuration not dumped.
- Recipe random SSH host port can change on restart; pairing transport uses Docker exec and a fixed loopback endpoint, not the recipe SSH port.

## Third run (Sonnet): acceptance

- Container found Up, bridge process dead (health curl exit 7, `status` exit 1 `remote_runtime_unavailable`). Idempotent `node bin/container-computer.mjs create`: exit 0 (keep path, no reinstall, bridge restarted, pairedReachable=true). `status`: exit 0.
- OPENCODE_API_KEY exports: grep shows none in runtime code/wrapper (only a legacy-cleanup regex and tests asserting absence). Docs/recipe.md stale sentence corrected. PI_WRAPPER has no export. Provider is command-resolved (`!cat /run/sdlc/opencode-api-key`); legacy `.bashrc` export auto-removed by provider installer.
- `npx --no-install vitest run test/computer.test.js test/start-agent.test.js test/recipe.test.js test/worker.test.js`: exit 0, 96 passed.
- `node bin/container-computer.mjs prove`: **exit 0**. In one run: docker restart + credential refresh (restartExit 0); saved pairing environment id unchanged across restart (restart-surviving pairing, no re-pair, no James step); 319 installed files + .version verified in-container (manifestExit 0); container Pi `opencode/glm-5.3` replied exactly `CONTAINER_GLM_53_OK` (modelExit 0, no tools, key via tmpfs command only); containment probes in an Orca terminal on the computer (probesExit 0); marker written by lifecycle only.
- Probe results (all pass): agent UID 1001; CapEff and CapBnd empty; dockerenv; egress marker; no Mac Users/Volumes; no Docker socket; no host-services/host mounts; no Keychain executable; no gh login file; gh auth unavailable; env has no provider key. TCP: opencode.ai:443 and github.com:443 connected; host.docker.internal 22/2375/6768, 1.1.1.1:443, example.com:443 all timed out.
- Docker restart policy unless-stopped; Mounts tmpfs only; image id sha256:008629d8...; caps/seccomp/no-new-privileges/mem/pids validated by `validateComputer` on every command.
- Stale doc reference to removed `bin/computer-worker.mjs` replaced with `bin/start-agent` usage (docs/computer.md).
- Launcher `bin/start-agent` (+11 tests): host => pi openai-codex/gpt-6.1-sol medium; computer => pi opencode/glm-5.3 medium only with matching proof marker (environment id, container id, running, hardening) and exactly one computer-local repo; refuses --model/--agent/--effort (so glm on host, Claude, opencode-go all refused), unproven computers, ambient pairing env, OPENCODE_API_KEY in env.

## Not claimed

- Real remote task (worker-start --on), dispatch/mail return over pairing, container-side PR as the App and the gate: owned by Keith's placement run (installed Orca forbids a dispatched worker from placing `--on`). Not proven by this run.
- Host reboot: transport (bridge) is a detached host process; rerun `create` (reuses pairing). Container restart alone needs no step.
- James steps: none for create/restart/prove. Dockerfile/image change: none needed (nothing for Patricia to rebuild).
- Full suite baseline: one pre-existing failure `test/s3-grant-valid.test.js:232` (also on pristine HEAD).

## PR (build of this feature)
- `bin/push-from-container.sh jam-351-container-computer --proof ...`: exit 0, PR https://github.com/JamesMillerBlog/agent-tools/pull/51 (opened as the app).
- `gh pr checks 51`: grant-valid fail (expected, awaits James grant); GitGuardian pass; CodeRabbit skipping; Mergify skipping. No `sdlc / gate` check had appeared after ~3 minutes: unconfirmed, not claimed green.
- Ready spec for Keith's real placement: /tmp/computer-real-task-spec.md. Command: `bin/start-agent --target sdlc-computer --repo JamesMillerBlog/agent-tools --item 66 --spec-file /tmp/computer-real-task-spec.md`.

## Fix run (item, HOME)
- Defect 1: planWorkerStart omits --item for computer targets (prints note), keeps for host; tests for both.
- Defect 2: server HOME=/root persisted workspaceDir=/root/orca/workspaces. Supervisor/entrypoint now set HOME=/home/agent; supervisor moves a /root-created profile aside (backup kept), restart re-syncs scripts. Tests: 41 focused + wider run pass.
- `container-computer.mjs restart`: exit 0; `create` (re-register repos): exit 0. New computer-local agent-tools id 50bd806c-df3c-4e12-80d6-2e0ed516a0a1.
- Dry check `orca worktree create --environment sdlc-computer --repo id:50bd806c-... --name jam351-dry-check --setup skip --json`: ok, path /home/agent/orca/workspaces/agent-tools/jam351-dry-check. `orca worktree rm ... --force`: ok, listing shows none left.
- `container-computer.mjs prove` re-run: exit 0 (restart, model, probes, manifest all 0, marker rewritten).
- Return path: not live-proven here (cannot place --on from a dispatched worker). Help text: the Run stays on the Mac; worker_done omits --on and routes to the original coordinator over the pairing; terminal and chat workers use the same verbs.

## Merge of main
- `git merge origin/main`: conflicts in docs/recipe.md and src/commands/recipe.js (both sides kept: restoreRuntimeSecrets plus JAM-355 watcher; stale OPENCODE_API_KEY doc bullet dropped). Full `npx --no-install vitest run`: exit 0, 775 passed, 25 files.
- `container-computer.mjs prove` after merge and `create`: see exits recorded in report.
