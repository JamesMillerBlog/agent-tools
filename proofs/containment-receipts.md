# Containment rollout receipts — 2026-12-21

These are historical coordinator-provided receipts, not commands rerun by this
worker. The source was supplied to this dispatch as a plain-text receipt.
Operational paths, container names and dispatch identifiers are omitted. No
credential content is included. This document preserves provenance and limits;
it is not independent replay or a signed machine proof.

## Credentials

1. CP7's contained worker reported: "container provisioned for agent-tools, not
   blog - token single-repo scoped (blog push 403), attest cert repo-mismatched,
   mint fails closed". Its git error was "Permission to
   JamesMillerBlog/blog.git denied to agent-sdlc-tools[bot]". The reported
   repository marker and certificate repository were both
   `JamesMillerBlog/agent-tools`. Minting for blog failed closed because the
   container had no allowed-repository configuration. The worker reported HTTP
   403; its process exit code was not supplied. That exit code is **not proven**.
2. The coordinator separately rechecked from an agent-tools recipe container:
   - Public blog `git ls-remote ... HEAD`: exit **0** (read access, not write).
   - Blog `git push --dry-run ... HEAD:refs/heads/cp-credential-probe`: exit
     **128**, "could not read Username for https://github.com/JamesMillerBlog/blog.git".
     The helper offered no other-repository credential.
   - Own-repository `git push --dry-run origin HEAD:refs/heads/cp-credential-probe`:
     exit **0**.
   These were dry runs: they do not themselves reproduce HTTP 403 or publish a
   branch. The 403 above is the CP7 worker's historical receipt.
3. Blog PRs were refreshed and attested from a **separate blog recipe container**:
   [136](https://github.com/JamesMillerBlog/blog/pull/136) head `6199f08`,
   [137](https://github.com/JamesMillerBlog/blog/pull/137) head `bb72a9e`,
   [138](https://github.com/JamesMillerBlog/blog/pull/138) head `563a353`, and
   [140](https://github.com/JamesMillerBlog/blog/pull/140) head `68a99b6`.
   These short heads are receipt references, not this worker's SHA validation.
4. [PR 79](https://github.com/JamesMillerBlog/agent-tools/pull/79) reports
   helper/probe tests for App-only credentials, no gh login/hosts.yml/keyring,
   and host-mount boundaries. It is **open**, and its live create/probe/checks
   were explicitly not run. Stubbed tests do not prove live keith-computer
   isolation or credential injection.

Limits: per-repository token/certificate isolation is demonstrated for these
observations, not every possible host credential path. Same-user host access
and deliberate container re-attestation of host commits remain possible; see
[attestation limits](../docs/attestation.md#weakest-points-plainly). No new GLM
execution was performed for this attestation.

## Detection

1. [PR 67](https://github.com/JamesMillerBlog/agent-tools/pull/67) landed as
   [49bbe8b24479fa92c805e8e39dbc556fafbebc55](https://github.com/JamesMillerBlog/agent-tools/commit/49bbe8b24479fa92c805e8e39dbc556fafbebc55).
   Its [published test proof](https://github.com/JamesMillerBlog/agent-tools/blob/ef6c4744b9e16b1d08e20c838771d6126e14276c/67/proof-cp6-detector.md)
   records `npx vitest run test/cp6-detect.test.js`: exit **0**, 18 passing tests
   on head `17c06605ba900e15d4582cd689a1316c7c958770`.
2. Coordinator's first live main dry run, approximately 11:20 UTC: exit **10**,
   41 violations, all finished agents (`state=done`), zero not-done violations.
   This is a detection result, **not exit 0 or a clean-host claim**.
3. Coordinator configured "CP6 detector observe-only" approximately 11:32 UTC,
   hourly, on Keith. Its wrapper always exits **1** to skip model invocation;
   no model run or mail is sent. First recorded result:
   `{"detectExit":10,"total":41,"notDone":0,"live":[]}`.
   This is a coordinator receipt of configuration and one result, not proof of
   sustained hourly operation. The wrapper is operator configuration, not part
   of the merged detector source.

Limits: automation is observe-only by James/Patricia's decision while the GLM
hold remains. It neither alerts by mail nor enforces containment. Host workers
in repository child workspaces are temporarily authorized for this proofs
build. Ignore-done support was not merged at receipt time (item 93); the 41
finished entries must not be described as 41 live workers. No enforcement or
cleanup was run by this worker.
