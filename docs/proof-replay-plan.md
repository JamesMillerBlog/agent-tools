# Trusted replay URL: proposed next ticket (JAM-359 follow-up)

**Recommendation:** a dedicated replay job in a reviewed, base-branch SDLC workflow,
with a trusted controller and an isolated credential-free replay container. Implement
and test this in the **next ticket**, not in this activation-v2 PR. No replay URL,
job success, image rebuild, enrollment success or deployment is claimed here.

## Current gap

The proposed activation workflow extracts its tools from a pinned image, then calls
`ci gate`; `productionDependencies` calls `replayInSandbox` synchronously. This is not
a published, independently authenticated replay job. `SDLC_REPLAY_URL` is unset.
The layout checker currently validates URL/run shape, not full workflow provenance.
A plausible URL or `GITHUB_RUN_ID` alone cannot establish trusted replay.

The v3 Linear contract gate and hash binding are source code, **not present in the currently pinned image**
`sha256:c803f1446fc1528ef53e6339f0fcb34f88af848bd2bf70fe4620167fcf99fe20` (built from `7e17860`, landed on `agent-tools` `c519558` and `blog` `baa9383`).
Rebuild before replay activation. Do not use that digest to claim v3 replay deployed.

## Contract-hash flow (activation v3)

Under activation v3 (replacing the earlier enrollment-file and opt-in-skip drafts), the
proof contract lives in a single fenced `## Proof contract` JSON block in the Linear
ticket description. Only that block counts.

1. `sdlc prework <ticket>` canonicalizes and hashes the block (SHA-256 over canonical
   JSON including the ticket id) and requests a passkey-signed `kind=contract` grant
   bound to `(repo, ticket, hash)`.
2. The relay posts the signed grant comment to the repo's designated contract grants
   ledger issue (`rules/contract-grants.json` on the trusted base branch).
3. The base-branch contract gate job (`environment: proofs`, `LINEAR_READ_KEY`,
   `pull_request_target` without PR head checkout) reads the live ticket, recomputes
   the hash, verifies the passkey grant against `rules/grant-credential.json`, and
   checks `proofs-required` and `scope` against the approved contract.
4. When the replay producer runs in the next ticket, its manifest and URL verification
   must also bind the **approved contract hash** (`contract.hash`), the ticket id, and
   each requirement id. Proof records or replay manifests carrying a different contract
   hash are rejected. If a ticket's contract is edited after approval, both the contract
   gate and replay verification fail closed until James re-approves.

## Options

1. **Recommended: trusted base-branch replay producer plus downstream gate.** Keep
   replay authority in the base workflow, isolate PR commands, publish a bounded
   machine manifest, and authenticate it through Actions APIs. Fits existing pinned
   image, trusted enrollment, public proof transport and Markdown summary model.
2. External replay service: can provide immutable receipts and job isolation, but
   requires new service identity, hosting, retention and availability ownership.
3. Agent-supplied URL or URL constructed inside PR commands: reject. Neither proves
   execution nor binds the result to a trusted workflow, head and image.

## Producer and execution boundaries

- Use a dedicated workflow on the default/base branch, initially dispatched by a
  trusted operator with PR number and expected head SHA. Pin the producer workflow
  **commit**, allowed workflow ID/path, tool image digest and action SHAs. Dispatch
  only that reviewed ref. Automatic scheduling can follow in a separately reviewed
  controller; do not let PR code select producer ref, image, commands or workflow.
- Controller reads the live PR from the same repository through read-only API access.
  Check expected SHA still equals live head, resolve immutable trusted base SHA,
  load enrollment/scope and signed proof mappings from that base. Reject forks in
  phase one until a separate cross-repository checkout policy is approved.
- The run executes the trusted workflow ref, **not the PR workflow definition**.
  Consequently its Actions `head_sha` may identify the trusted producer commit,
  not PR head. Verify that separately; bind PR head using trusted manifest inputs.
  Never equate base-workflow run SHA with replayed PR SHA. A future
  `pull_request_target` trigger also needs this distinction and explicit review;
  do not copy the current `pull_request` workflow blindly.
- Fetch PR head as data using `persist-credentials: false`; verify fetched commit
  equals expected SHA. Checkout mount is read-only. Fetching may need temporary
  read credentials for a private repo; remove them before replay. Repository code
  must never run in the controller host, registry-login step or token-bearing step.
- Pull the approved immutable image, then launch the existing hardened sandbox
  through image-baked `sdlc proof replay` (validate exact CLI syntax in implementation).
  Image-baked launcher and trusted enrolled command prefixes select execution;
  no PR entrypoint, PR workflow or host shell interpolation. Reuse network-disabled,
  read-only root, dropped capabilities, no-new-privileges, PID/resource/time limits,
  bounded output and disposable work space. Copy source from read-only input into
  disposable working space if tests must write build outputs. Mount no Docker
  socket, SSH agent, host home, recorder keys or token files. Pass no host env,
  GitHub/package/provider secrets or credentials into replay. Dependencies must be
  preinstalled or explicitly cached by trusted setup; no network fallback.
- Controller writes manifest after observing sandbox completion; sandbox cannot
  choose artifact name, manifest identity, URL or success state. Manifest binds
  repository numeric ID/name, PR number, PR head SHA, trusted base SHA, enrollment
  snapshot digest, producer workflow ref/commit, pinned image, run ID, attempt,
  job ID, replay step number, and each requirement's record digest/result/replay
  comparison. Failed, partial or truncated replay remains failed.
- Publish manifest as an Actions artifact from the trusted controller job using
  pinned upload action. Treat artifact names as labels, never authority. Fetch by
  API artifact ID belonging to the verified run/attempt; enforce size, expiry,
  archive/path safety and exact schema before consuming. PR artifact publishing
  stays separate; no write credential goes to PR replay.

## URL creation and gate verification

1. After the producer job finishes, trusted controller queries run-attempt jobs API
   with read-only Actions access. Locate exactly one expected replay job and one
   expected replay step. Require completed/success and a complete passing manifest.
2. Take job `html_url` from that response, validate same GitHub host/repository and
   returned job ID, then append `#step:<verified-step-number>:1` for UI navigation.
   Fragment is presentation only, **not** authenticated evidence. Keep run ID,
   attempt and job ID in manifest even if GitHub's UI URL shape changes.
3. Downstream gate treats a submitted URL only as an identifier. Parse canonical
   HTTPS host/repo/job IDs with no credentials/query/redirects, then use authenticated
   read-only APIs to verify repository ID, workflow ID/path, event, immutable trusted
   workflow commit/ref, run ID/attempt, successful job and replay step. Allowlist
   producer identities from the trusted base, not PR body/env supplied by PR code.
4. Verify run is genuinely created by that trusted producer definition. For the
   initial dispatch design, require reviewed workflow ref/commit and approved
   dispatch actor as additional policy; actor name alone is never sufficient.
   Reject a PR-controlled workflow with the same display name or success check.
5. Fetch the producer artifact through that run's API, validate bindings above and
   compare manifest PR head to current live PR head and event head. Require exact
   image, base, snapshot and per-REQ record identity/results. Re-query live PR before
   reporting success. Superseded heads fail; do not silently pick a newer run.
6. Fail ambiguous matches: more than one job/step/manifest, mixed attempts,
   unexpected artifact IDs, missing refs, unavailable APIs or incomplete results.
   A rerun requires a fresh attempt-bound URL/manifest, never prior-attempt evidence.

Do not trust `pull_requests[]`, display name, run conclusion, caller-provided
`SDLC_REPLAY_RUN_ID` or same-repository URL by itself. A UI hyperlink cannot prove
which source was replayed. The manifest and trusted producer provenance do that.

## Setting SDLC_REPLAY_URL

The controller emits URL plus run/attempt/job/head/manifest identity as trusted job
outputs only after verification. A dependent summary/artifacts job sets
`SDLC_REPLAY_URL` from this output and regenerates the Markdown summary for the exact
PR head. Do not set it globally from PR input or guess a future job ID. Producer
cannot authenticate its final success before it completes: use a downstream job,
not self-referential validation in the replay step. Keep replay and aggregation
acyclic; gate consumes completed replay, never triggers itself recursively.

Until verified output exists, summaries say **replay PENDING**. Current publisher
also needs a reviewed handoff for these trusted outputs; adding an env variable
alone is not this implementation. Gate still authenticates every presented URL.

## Failure modes and required tests

- Wrong repo/fork/head/base/snapshot/image/workflow/ref/actor: reject.
- Renamed or attacker-created workflow/job/step with matching labels: reject.
- Manual URL edit, different attempt, stale rerun, cancelled/failed/neutral/skipped
  job, missing or failed replay step: reject.
- Missing/expired/private artifact, redirect, API denial/outage/rate limit,
  malformed/oversized manifest, archive traversal or duplicate artifact: fail closed;
  no downgrade to agent-provided evidence.
- PR head moves during replay or after verification: superseded, rerun for new head.
- Unapproved ticket, edited-after-approval contract hash, or Linear outage: fail closed
  with the pre-work message (`run sdlc prework <ticket>`). No skip except docs-only.
- Commands need network, mutable dependencies or extra capabilities: explicit failure,
  not an automatic sandbox relaxation. Docs-only exemption remains unchanged.

Use synthetic API fixtures for all identity mismatches, plus a real test repository
run proving job/step lookup, attempt semantics, artifact provenance and head movement.
Prove no secrets/network/host writes inside sandbox using dedicated canary controls;
do not inspect or print real credentials. A green parser unit test is not live proof.

## Rollout and James's approvals

1. Merge this inert v2 bundle after review. Nothing becomes enforced yet.
2. Approve next replay ticket: producer trigger/ref, actor allowlist, same-repo-only
   initial scope, isolation/resource limits, dependency strategy, artifact retention
   and read permissions. Approve API schema/URL integration tests before activation.
3. Implement producer and authenticated consumer together, with locked workflow/gate
   edits supplied as reviewed admin patches. Test opt-out, enrolled missing-proof,
   docs-only and hostile provenance against the patched tree.
4. Rebuild/publish tools image from reviewed merged source, verify both architectures,
   smoke sandbox launcher, capture immutable digest. Refill all pins atomically.
5. Separately authorized admin applies v2 activation and replay patches in disposable
   rehearsal, runs full suite, then lands one atomic approved deployment. Do not stack
   the old activation patches. James approves enrollment/source/scope changes and
   activation timing. Do not enroll unrelated tickets as a rollout shortcut.
6. Re-record enrolled tickets at new head/base/image; verify actual producer run,
   trusted link, regenerated PR Artifacts and real gate green. Keep host-worker hold
   until James separately approves cutover. No worker merges or setting changes.

## API documentation to verify during next ticket

- https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows
- https://docs.github.com/en/rest/actions/workflow-runs
- https://docs.github.com/en/rest/actions/workflow-jobs
- https://docs.github.com/en/rest/actions/artifacts
- https://docs.github.com/en/actions/security-for-github-actions/security-guides/security-hardening-for-github-actions

Live documentation verification was attempted while drafting but unavailable
(search provider returned HTTP 402, depleted credits). Exact API fields, dispatch
permissions and UI fragment behavior remain integration-test requirements, not
verified deployment claims. These links are implementation references.
