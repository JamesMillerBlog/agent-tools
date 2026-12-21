# Containment evidence — James decision, not full rollout approval

This is a bounded historical attestation for image
`sha256:a3b02e689dc80495fd54b374eb7c20cafafa1fc18c33b068258ed3f60b4f31fe`,
matching `image.lock` on main at
[d7181b6378486fec1c7630c9ac7daaec1a300ae8](https://github.com/JamesMillerBlog/agent-tools/commit/d7181b6378486fec1c7630c9ac7daaec1a300ae8).
The attestation lands **only if James decides so**. This PR contains only the
exact reviewable draft in `docs/containment-proof.draft.json.txt`, **not**
`proofs/containment.json`. A safety guard refused the worker's creation command;
the worker stopped, and the coordinator directed human/Patricia landing
instead. Tests validate the draft until the real file exists; set
`SDLC_ASSERT_LANDED_CONTAINMENT=1` during authorized landing to require the real
file. The expected remote result remains **exit 1 / not met** while the real
file is absent on main, not a claimed pass. All four draft `pass` entries mean
the narrow claims below have evidence, not that every worker is now contained. Landing
this file on the default branch can unblock `sdlc:requires containment-proof`
consumer PRs. James must accept these limits before choosing to land it.

## Evidence commit and freshness

`test_commit` is
[49bbe8b24479fa92c805e8e39dbc556fafbebc55](https://github.com/JamesMillerBlog/agent-tools/commit/49bbe8b24479fa92c805e8e39dbc556fafbebc55),
the CP6 PR 67 merge commit, verified as an ancestor of current main. It holds
the detector script, tests and runbook after launch fixes landed. It anchors
committed test evidence, **not a claim that every later receipt ran at that
commit**. Each layer links its own dated proof. The current digest is checked
separately. An image change makes this attestation stale until revalidated.

## Launch — pass for observed container-computer launch

[PR 60](https://github.com/JamesMillerBlog/agent-tools/pull/60) fixes the
obsolete no-gh-login assumption: App identity via its token is allowed, human
login/keyring/hosts.yml is not. Its
[published receipt](https://github.com/JamesMillerBlog/agent-tools/blob/d368901087c4b26e97142fe31c9bc337fb26127c/60/sdlc-proof-0.md)
records `node bin/container-computer.mjs prove` exit **0** on this image:
restart/model/probes/manifest each exit 0. [PR 65](https://github.com/JamesMillerBlog/agent-tools/pull/65)
adds fail-closed required repository-registration readback. Its
[receipt](https://github.com/JamesMillerBlog/agent-tools/blob/bd28f977b66ec98482d4f6446081bf87bb5863ec/65/sdlc-proof-0.md)
records create and immediate repeat exit **0**, but also an earlier lifecycle
exit **1** (GLM exact marker mismatch) and later probe-only exit **0**. These
are distinct observations; probe success is not lifecycle success.
Contained historical jobs opened [PR 61](https://github.com/JamesMillerBlog/agent-tools/pull/61)
and [PR 67](https://github.com/JamesMillerBlog/agent-tools/pull/67) as the App,
with container attestations and published proofs.

Not proven: all future launches, destructive recreation persistence, or a
universal prohibition on host launches. **James's GLM hold remains**; this
worker used host execution and no contained model. Blog recipe containers are
separate from the shared container computer, so blog refreshes do not prove
blog enrollment in that computer.

## Credentials — pass for observed repository scoping

[Token contract](https://github.com/JamesMillerBlog/agent-tools/blob/d7181b6378486fec1c7630c9ac7daaec1a300ae8/docs/worker-token.md)
requires exactly one repository per installation-token request;
[attestation contract](https://github.com/JamesMillerBlog/agent-tools/blob/d7181b6378486fec1c7630c9ac7daaec1a300ae8/docs/attestation.md)
binds certificates to repository and container. The
[coordinator receipts](../proofs/containment-receipts.md#credentials) preserve
CP7's blog-push HTTP **403** from an agent-tools container and mismatched-repo
certificate refusal; CP7's process exit is **not supplied**. Separate
coordinator dry runs: public blog read exit **0**, blog push exit **128** with
no credential offered, own-repo push exit **0**. Blog refreshes used a
separate blog container. [PR 79](https://github.com/JamesMillerBlog/agent-tools/pull/79)
adds helper/probe tests, but is open and explicitly stub-tested, not live.

Not proven: live keith-computer credential delivery, absolute host secret
isolation, or resistance to a hostile same-user host agent. Host can access
its containers; container attestation can bless fetched host commits.
Certificates are not proof that editing happened only inside a container.

## Merge backstop — pass for native grant-check observation

S3 uses human passkey grants bound to repository, PR and exact head.
[PR 72](https://github.com/JamesMillerBlog/agent-tools/pull/72) has native
[`sdlc / grant-valid` success](https://github.com/JamesMillerBlog/agent-tools/actions/runs/50773443643/job/156690023031)
on its head. [PR 71](https://github.com/JamesMillerBlog/agent-tools/pull/71)
delivered the native-job admin patches;
[its published investigation](https://github.com/JamesMillerBlog/agent-tools/blob/8e6137914a36c7ed175d95d8e3ac47216537649c/71/sdlc-proof-0.md)
records active required-check rulesets pinning grant-valid to Actions in both
repos, plus the limits of the earlier API-created check approach. A green
native job is actual check evidence; it is not a claim this worker attempted
a merge. No merge was attempted or authorized here.

Not proven: **Mergify merge automation** (draft configuration is not a proven
merge route), every refusal scenario, or uninterrupted future enforcement.
A new head invalidates its old grant; other checks still apply. James owns
merge decisions. No bypass, ruleset edit or merge is included.

## Detection — pass for detection plus observe-only configuration

[PR 67](https://github.com/JamesMillerBlog/agent-tools/pull/67) merged
`scripts/cp6-detect.mjs`, its tests and documentation. The
[published proof](https://github.com/JamesMillerBlog/agent-tools/blob/ef6c4744b9e16b1d08e20c838771d6126e14276c/67/proof-cp6-detector.md)
records exit **0**, 18 tests. The
[coordinator receipts](../proofs/containment-receipts.md#detection) record a live
exit **10**: 41 finished entries, **0 not-done**, and hourly observe-only
automation configuration with the same first result. The wrapper exits **1**
to skip model runs; this is deliberate, not detector failure or exit 0.

Not proven: sustained hourly uptime, active alerts, automatic stops or a clean
host population. Detection is **observe-only**, with no mail or model run.
Host workers are temporarily allowed by James while this proofs build and GLM
hold continue; all-done entries are not live violations. No enforcement run
occurred for this task.

## Gate and blog recheck

`node bin/sdlc proof verify containment --json` reads the **default branch**,
not this worktree. Local schema success cannot satisfy that remote gate before
James chooses to land the attestation. Actual command exits and problems are
recorded in the PR's attached `proof-contproof.md`; missing evidence is not
proven. Exact operator command after authorized landing:
`node bin/sdlc proof verify containment --json`. Expected exit **0** only if
the real file is valid, all layers pass and current default-branch digest still
matches. Before that, expected exit **1**, normally
`proofs/containment.json not found on agent-tools main` (actual network errors,
if any, must be recorded instead). This PR carries no self-dependency marker.

[Blog admin bundle](../patches/blog-recheck/README.md) adds only a minimally
privileged, pinned reusable-workflow caller and its same-push landed-state
test. An admin must apply it; no live workflow was edited here. The reusable
workflow reruns only the latest failed gate for marked open PRs after the
remote proof passes. Cancelled, running and successful runs are not retried.
No live recheck or consumer unblocking is claimed before admin landing.
