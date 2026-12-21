# JAM-359 admin handoff — NOT active enforcement

## Why (five lines)

1. `src/commands/ci.js` and reusable gate workflow are worker-locked; this directory contains inert admin changes only.
2. New `proofs-required` and per-REQ checks add prerequisites without replacing attestation, protected paths, privacy, PR prose or caller tests.
3. Recorded commands replay from image-baked trusted code in fresh no-network, no-mount, credential-free resource-bounded containers, not a privileged PR checkout process.
4. Requirement authority comes from trusted-base enrollment, not PR body; docs-only exemption requires nonempty trusted Git paths and regular-file modes, inspecting both rename names.
5. Deployment needs a rebuilt immutable image, trusted enrollment and atomic LANDED-test updates; current image and DEMO-ONLY recordings cannot establish production rollout.

## Apply order (human/admin only)

1. Review/land nonlocked runtime, image toolchain changes and this inert handoff. No worker edits locked live files. Existing gate still lacks proofs-required until activation; no claim otherwise.
2. Build and publish the SDLC image from reviewed implementation. `image/Dockerfile` now installs lockfile-pinned dev tools for offline replay. Obtain actual GHCR index digest; do not guess. Image cannot embed its own digest: gate compares trusted-base `image.lock` with reviewed workflow runtime digest.
3. In one admin working tree, apply `git apply --check patches/proofs/gate.patch` then `git apply patches/proofs/gate.patch`. Patch includes protected CI wiring, complete reusable workflow replacement, host recipe enrollment provisioning, and SAME-PUSH test updates. `test/proof-gate.test.js` then contains ordinary LANDED assertions, not expected failures. `test/ci.test.js` isolates its independent legacy checks from proof checks and updates workflow expectations to LANDED host/sandbox layout.
4. Replace workflow image pins AND `image.lock` with actual rebuilt digest before activating. The patch retains pre-build current digest only as an explicit staging value; that old image does not contain this feature and MUST NOT be deployed as implementation. `gate.yml.txt` is readable replacement template with an intentionally unresolved `CURRENT_IMAGE_DIGEST`; not directly executable deployment evidence.
5. Enroll each ticket in `.sdlc/proof-enrollment.json` on trusted base. Strict shape: `{"v":1,"tickets":{"JAM-359":{"requirements":{"REQ-PROOF-1":"verbatim reviewed text"},"snapshotDigest":"sha256:<canonical requirement-map digest>","source":"reviewed file@immutable main SHA","commands":[["npx","vitest","run"],["node","test/check.mjs"]]}}}`. Include EVERY authoritative requirement, not the abbreviated example. Snapshot digest uses `snapshotDigest()` from `src/lib/proof-transport.js`. Reviewed command prefixes are execution-entry policy, NOT REQ-PROOF-7 file-scope authorization. Include exact source text and immutable reviewed source commit.
6. Host `sdlc recipe create` activates provisioning only when coordinator supplies `SDLC_PROOF_TICKET=JAM-359`. Fresh clone's `refs/remotes/origin/HEAD` selects trusted base before any worker branch import. Host recipe reads enrollment through Docker Git at that immutable base and writes no-secret `/run/sdlc/proof-context.json` on tmpfs, mode 0400. Missing enrollment, malformed snapshot, mutable image or missing runtime context fails recording closed. Workers cannot supply requirement text through CLI flags.
7. Run `npx vitest run` against LANDED admin tree; verify required checks independently and rebuild consumer workflow refs if pinned. Same admin push MUST contain patched tests and protected changes together. Never land tests still asserting pre-proof gap after enforcement.
8. For independently retrieved CI artifacts, reusable workflow and every caller must grant read-only `actions: read`; this patch updates agent-tools self caller without changing grant-job permissions. Other enrolled consumer callers need the same separately reviewed permission. No Actions writes are used.
9. Set human-reviewed activation ref. Re-record all enrolled PR proofs at current head and approved image; attach immutable JSON URLs. No grandfathered prose, agent boolean or grace bypass. Test code+`None supplied` fails; strict docs-only skips absent requirements explicitly; supplied invalid proofs still fail.

## Runtime/enrollment format

`proof-context.json` has exactly `v, repo, image, base, ticket, requirements, snapshotDigest, source, demoOnly`. Production `demoOnly` is false. Record includes signed `enrollment: {base,ticket,snapshotDigest,demoOnly}` whenever provisioned runtime context exists. This explicit v1 extension is necessary to bind DEMO-ONLY origin cryptographically; gate rejects demo records before replay even when all other identity fields match. Synthetic original acceptance seams may omit enrollment, but production gate requires exact trusted enrollment binding.

## Docs-only policy and this change

Only root Markdown or `docs/**/*.md`, nonempty regular-file diff, no code/workflow/test/config, trusted rename/mode inspection. Hidden, absolute, traversal, backslash, symlink, gitlink, type-change, unknown or incomplete diffs are ineligible. This implementation changes code/tests and is NOT exempt. Empty/missing/`None supplied` entries fail on non-docs changes.

## Trust limits / outstanding deployment work

- Agent-readable existing signing key cannot prove machine-only origin. Signatures detect edits; trusted CI replay is authority. No new cryptographic algorithm or key infrastructure.
- Public immutable GitHub blob transport implemented; private repositories need a reviewed bounded read-only artifact adapter. No host write credential fallback.
- Historical certificate verification supports independently trusted receipt times in library. Public transport currently requires certificate valid at current trusted time; no untrusted commit timestamp is treated as a receipt. Expired records fail closed until trusted archival receipt transport exists.
- Baseline resolver uses read-only CI Run API plus actual `refs/heads/main`, trusted workflow ID/path, completed failing job, immutable artifact ID and API-reported SHA-256 digest. Optional trusted ticket enrollment `baseline` is `{workflowId,workflowPath,jobName,artifactName}`. Artifact ZIP must contain bounded `main-failure.json` with `v,repo,head,image,command,result,jobId,testId,failureFingerprint`; fingerprint is SHA-256 of canonical full result (no output scrubbing). Machine check stdout must be JSON with stable `testId`. Only independently verified evidence yields internal `trusted: true`; caller booleans/prose do not. Missing policy, token permission, failing run, digest, deterministic test identity or matching evidence gives no exception. Failed requirement always stays FAIL. Current main CI API query returned zero failing runs, so no live baseline exception is claimed.
- Exact replay rejects nondeterministic timestamps, timings and output; never scrub them. Default Vitest console output can be nondeterministic. Focused deterministic checks must use stable reporter/fixtures before claiming matching replay.
- Caller test command retains existing trusted-workflow semantics and runs after proof prerequisites; recorded commands only run inside new sandbox. Host replay launcher is copied from approved image, never executed from PR source. Do not use this workflow under `pull_request_target`.
- No REQ-PROOF-7 file-scope authorization implementation. Command-prefix policy is separate; dedicated scope validator can be inserted before `replayInSandbox` launch after its follow-up spec lands.
