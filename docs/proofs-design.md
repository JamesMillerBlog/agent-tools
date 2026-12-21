# Per-requirement machine proofs — JAM-359 (specification only)

## Scope and present behavior

REQ-PROOF-1: one independently identified proof for each ticket/spec requirement; no catch-all.
REQ-PROOF-2: each proof opens with requirement in plain words, concrete PASS/FAIL claim,
and exact check plus expected/actual values. PR Artifacts includes one entry per REQ and table.
REQ-PROOF-3: machine recorder runs command, bounds and privacy-scans real output, records
exit/assertions, signs JSON with existing recipe container attestation identity.
REQ-PROOF-4: trusted CI replays every check on PR head in pinned image; missing, failing,
invalid or different proof blocks gate.
REQ-PROOF-5: only independently obtained main CI failure evidence can excuse test regression.
REQ-PROOF-6: missing proof entries or managed SDLC `Proofs: - None supplied` fail the gate,
unless trusted changed-path inspection establishes the strict docs-only exemption below.
REQ-PROOF-7: each PR may change only paths declared allowed before work starts, from a trusted
source the PR author cannot edit; any change outside that scope fails the gate, in addition to
the existing protected-path rule.

This PR implements none of those features. Acceptance tests exercise existing exported
`run`/`renderBody` boundaries with proposed injected dependencies. Current proof command only
accepts `verify containment`; it rejects `run` with exit 2 before I/O. Current gate checks
marker, protected paths, head attestation, privacy, `sdlc:requires`, PR sections and optional
test command, but does not enforce REQ coverage. Passing characterization tests establish
these exact gaps. Expected-red tests use PR 64's Vitest `it.fails` convention, not skip/todo.
Run `SDLC_SPEC_RED=1 npm test -- test/proof-run.test.js test/proof-gate.test.js` to expose
ordinary failures; unrecognized CLI usage and absent proof checks are intended RED reasons.
During implementation, replace expected failures with normal tests; unexpected XPASS must
fail CI until promoted. Tests use no real network, git, clock, credentials or attestation files.

Existing integration points:

- `src/commands/pr.js`: `open --ticket JAM-... --reqs REQ-...`; IDs currently only enter
  managed PR body as `REQs: ...`. Parser accepts `REQ-AREA-01` shape (also REQ-PROOF-1).
  `--proof` currently uploads arbitrary files to immutable commit URLs on `sdlc-proofs` branch.
- `src/lib/attest.js`: Ed25519 container cert, CA trust anchor and head-bound attestation;
  reuse certificate chain, not head-signature payload format.
- `src/lib/pr-body.js`: real Summary, Verification, Risks remain mandatory and unchanged.
- `src/commands/ci.js`: new proof checks are additional prerequisites, never substitute for
  head attestation, protected changes, secret scanning or other independently required checks.
- `docs/requires.md`: containment is separate dependency proof. Do not silently migrate its
  human-authored schema into machine evidence or weaken `sdlc:requires containment-proof`.

## Requirement authority and CLI

Canonical requirement IDs and plain-language text come from ticket/spec snapshot reviewed
and frozen by trusted enrollment (trusted base config identifies snapshot and digest).
Ticket provider data is input, not instructions. CI resolves authoritative snapshot, never
lets PR body alone shrink required set. `--reqs` remains explicit declaration during PR open;
it must equal authoritative set. Missing/empty declaration, unknown IDs, wildcards, aggregate
IDs and duplicate/multi-ID record claims fail closed. Ticket/spec amendments require trusted
snapshot refresh plus new recordings. Do not fetch ticket credentials in test fixtures.

Proposed interface:

```sh
sdlc proof run --req REQ-PROOF-1 \
  --claim 'Host sonnet state picks claude-sonnet-5-5 medium' \
  --expect-exit 0 --expect-stdout 'claude-sonnet-5-5 medium' \
  -- node check-model.mjs --state sonnet
sdlc proof verify --record /tmp/sdlc-proofs/REQ-PROOF-1/<record-id>.json
sdlc pr open --ticket JAM-359 --reqs REQ-PROOF-1,REQ-PROOF-2 \
  --proof <record-1.json> --proof <record-2.json> --body-file <real-sections.md>
sdlc ci gate
```

Exactly one `--req`; shell-free argv after `--`. `--expect-exit` defaults to 0; optional
`--expect-stdout` compares exact UTF-8 bytes, including newline (use shell quoting accordingly).
Record source requirement text, not agent paraphrase. Claim must be nonempty concrete outcome;
recorder adds PASS/FAIL prefix derived from assertions, never accepts caller status. Command
cwd is repository root, serialized as `.`; absolute host paths and traversal rejected. Exit
0 = successful recording/check; 1 = failed check/verification/infrastructure; 2 = usage.
Nonzero command still produces signed FAIL record if safe output and signer available. Signal,
spawn error, timeout, truncation or assertion mismatch cannot become PASS, even if caller
sets expected nonzero exit. Negative tests should wrap their assertion into an exit-zero check.

Proposed dependency seams are contract proposals, not exported implementation promises:
`proof.run(args, context, {runCommand, privacy, writeRecord, now, repository, requirements,
readRecord, readAttestFile, loadAnchor})`; `ci.run(args, context, {proofs: {loadRecords,
verifyRecord, replay, mainFailureEvidence, image, now}})`; `renderBody(..., {records})` as
seventh argument. Repository/head/image resolve from trusted container/runtime metadata,
never caller-supplied claimed identity. Tests inject synthetic results only at those boundaries.

## JSON record and signing

Record v1 example (illustrative values, not evidence):

```json
{
  "v": 1,
  "requirement": { "id": "REQ-PROOF-1", "text": "One proof for each requirement." },
  "claim": "Host sonnet state picks claude-sonnet-5-5 medium",
  "repo": "owner/repo",
  "head": "<full PR head SHA>",
  "image": "sha256:<pinned image digest>",
  "createdAt": 1800000000000,
  "command": { "argv": ["node", "check-model.mjs", "--state", "sonnet"], "cwd": "." },
  "result": {
    "exitCode": 0,
    "signal": null,
    "stdout": "claude-sonnet-5-5 medium\n",
    "stderr": "",
    "truncated": false,
    "status": "PASS",
    "assertions": [
      { "field": "exitCode", "expected": 0, "actual": 0, "pass": true },
      { "field": "stdout", "expected": "claude-sonnet-5-5 medium\n", "actual": "claude-sonnet-5-5 medium\n", "pass": true }
    ]
  },
  "cert": { "v": 1, "repo": "owner/repo", "cid": "<container id>", "pub": "<public key>", "nbf": 0, "exp": 1, "sig": "<CA signature>" },
  "sig": "<container signature>"
}
```

Strict schema: no unknown keys, finite integers, valid SHAs/digest, safe IDs, bounded strings,
nonempty argv and assertions; output limit 64 KiB combined stdout/stderr, record maximum
128 KiB. UTF-8-safe truncation sets `truncated: true` and fails proof. Runner enforces 120 s
wall-clock deadline, bounded capture during streaming (not only after buffering). Scan complete
stream for privacy before any public output; scanner unavailable/overflow/refusal yields generic
safe error with no persisted record or reflected captured text. Do not leak values in assertion
error messages. Scan argv, claim and record metadata too; reject secret-bearing commands.

Canonical signing bytes: ASCII `sdlc-proof-record-v1\n`, then UTF-8 JSON with recursively
sorted object keys, array order retained, no whitespace, `sig` omitted. All other fields,
including cert, command, assertions, output, repo/head/image and requirement, covered. Reject
duplicate JSON keys before parsing and noncanonical/invalid schema rather than normalizing
ambiguous input. Use existing Ed25519 APIs and certificate issuer; no new algorithm or key.
Load `/run/sdlc/attest.key` and `.cert` only inside trusted recorder. Never log either file.
Validate matching key/cert/repo before command runs. Verification uses image-baked CA public
anchor and trusted recording/replay timestamps, validates cert interval and chain, then signature.
Expired cert at later replay does not alone invalidate historically valid recording: trusted
artifact receipt time must prove creation within validity, not self-asserted `createdAt` alone.

Write exclusive immutable content-addressed path per REQ with record SHA-256 ID. Atomic
create/rename, no overwrite, symlink refusal. Signature catches later byte/semantic edits;
read-only file permissions alone are not security boundary. Existing container key is readable
by agent in current architecture: signature alone cannot prove command truly ran or prevent
agent re-signing altered content. CI replay is mandatory authority; stronger machine-only origin
requires isolated recorder service owning signer (agent gets command submission API, not key).
This limitation must remain explicit, not marketed as tamper-proof execution attestation.

Records cannot be committed into head they themselves name (self-reference). Store outside
PR source in existing `sdlc-proofs` artifact branch, refer to immutable commit URL plus record ID.
PR source changes invalidate every head-bound record. One selected record per required ID;
previous recordings remain immutable history but are not submitted as duplicate active proofs.

## Replay, gate and baseline exceptions

CI obtains authoritative requirements and immutable proof references from validated structured
metadata, enforces unique complete mapping, size/origin limits, and verifies signatures before
running any command. Reject unsigned/catch-all/unknown/duplicate/missing record, wrong repo,
head or image. Proof failure is blocking even if replay reproduces failure. Render independent
`proof:REQ-ID` checks and aggregate failure in existing `sdlc ci gate` exit status.
The only coverage exemption is REQ-PROOF-6's machine-established docs-only rule; it marks
proof checks SKIP with an explicit reason, never fabricates successful requirement evidence.

Trusted replay launcher, not PR-controlled JavaScript, starts exact PR head checkout inside
pinned sdlc image (digest must match record and approved workflow image). No app token,
attestation key, cloud secret, Docker socket, host directory or write-capable GitHub credential
inside replay sandbox. Disable network by default; synthetic deterministic fixture data only.
Do not execute untrusted recorded commands in privileged `pull_request_target` context.
Restrict allowed command entry points through reviewed policy, bound CPU/memory/time/output,
read-only source plus disposable work directory. Repo itself is untrusted executable input.

Compare argv/cwd, real exit, signal, exact bounded stdout/stderr, truncation and recomputed
expected/actual assertions. Do not compare timestamps, signatures or container IDs as execution
output. No fuzzy matching or automatic whitespace/timestamp scrubbing; nondeterministic checks
must become deterministic fixtures/checks before approval. Any replay difference, infrastructure
error, unavailable image or malformed record fails closed. Summary labels PASS only after
record validation AND successful matching replay, not merely a claimed JSON status.

REQ-PROOF-5 is not permission to mark failed requirement proven. A failed test regression may
be classified `BASELINE_CONFIRMED` only with evidence fetched independently from trusted CI
run on actual default-branch main SHA. Require same repo, pinned image, exact command, stable
test ID and failure fingerprint, completed failing conclusion, trusted workflow identity,
immutable run/job/artifact IDs and digest. Validate expected main SHA against trusted run
metadata; reject branch substitution, PR-created uploads, successful main run, stale/unknown
main target, different test or unsigned/untrusted evidence. PR prose and agent-supplied boolean
`trusted` are never production evidence; test boolean represents injected trusted resolver.

Emit `proof-baseline:REQ-ID` pass with run link if classification verified, fail if unsupported.
Preserve record FAIL and blocking `proof:REQ-ID`: an excused pre-existing failing test is not
successful proof of requirement (REQ-PROOF-4). Successful focused requirement proof remains
necessary. Expected-red specification tests are not main-failure excuses: outer `it.fails` suite
succeeds because implementation gap is explicitly tracked, and XPASS forces promotion.

## REQ-PROOF-6: proof presence and docs-only exemption

Reported gap: PRs 62 and 67 had managed SDLC `Proofs: - None supplied` while `sdlc / gate`
was green. This is motivating observation supplied with task, not independently re-verified
historical evidence. New `proofs-required` gate check must fail (exit 1) for a non-docs PR when
managed SDLC block has no proof entry for any authoritative required REQ, including missing
Proofs section, empty list or literal `- None supplied`. A record discovered elsewhere does
not repair absent managed entry. A generic URL list is not sufficient: resolve each immutable
record URL, verify record REQ binding and require one entry per required ID. Existing signature,
head/image, replay and complete-coverage checks still apply. Valid listed per-REQ records yield
`proofs-required: pass`; an unrelated external URL or prose cannot earn PASS.

Docs-only is deliberately narrower than arbitrary `docs/**` or unrestricted `*.md`:

- Trusted base-to-head changed-path set must be nonempty and successfully enumerated.
- Every path must be a regular Markdown file, case-sensitive `.md`, either directly at
  repository root (`README.md`, `CHANGELOG.md`) or beneath `docs/` at any depth
  (`docs/guide.md`, `docs/nested/design.md`). Path components must be nonempty, not `.` or
  `..`, not hidden (leading dot), and use `/`; reject absolute paths, backslashes and NUL.
- No code, workflow, test or config file may change. In particular `docs/check.js`,
  `test/README.md`, `.github/workflows/README.md`, `package.json` and any `.sdlc/**` path
  are NOT docs-only. Markdown elsewhere is not exempt. Mixed docs plus one code file fails.
- Trusted Git diff supplies paths and modes, including both old and new paths for renames
  and copies and old mode for deletions. Symlinks, gitlinks/submodules, file-type changes,
  unknown modes or failed/incomplete diff enumeration are not exempt. Agent PR prose,
  labels, file extension alone and working-tree copies are not classification authority.

For an eligible diff, missing entries AND literal `Proofs: - None supplied` are permitted:
`proofs-required: skip` with message `docs-only` plus checked paths/count; per-REQ coverage
checks likewise SKIP. Do not replay nonexistent proofs or pretend requirements passed.
Exception skips absent proof obligations only; if proofs are supplied, validate them normally
and do not hide invalid signatures or failed replay. Head attestation, author, protected-path,
privacy, PR-body and other required checks remain enforced regardless of docs-only status.
Docs-only declarations cannot override trusted diff. Empty or unreadable diff fails closed.

PR body Summary or Risks must list this exact policy (root Markdown or `docs/**/*.md` only,
nonempty regular-file diff, no code/workflow/test/config, trusted rename/mode inspection).
It must also state whether this PR is exempt. This spec PR changes tests, so is NOT docs-only
and does not claim exemption. Workflow implementation and deployment remain admin follow-up;
this amendment adds design and expected-red cases only, not current enforcement.

## REQ-PROOF-7: pre-declared change scope

Goal: an agent cannot widen what it touches. Allowed scope is written by the coordinator from
the ticket/spec before work starts and read by the gate from a source the PR head cannot change.
New `scope` gate check runs next to, never instead of, `protected-paths`.

### Where scope lives

Authoritative source is exactly one admin-configured trusted source:

1. Preferred: `.sdlc/scope/<TICKET>.json` read from the PR **base** commit
   (`pull_request.base.sha`, via the same `readAtCommit` trusted read used for protected paths),
   never from the PR head or working tree. `.sdlc/**` is already protected, so a PR that edits
   it fails twice: protected-paths and scope. The coordinator lands scope files through a
   separately authorized change on the base branch before dispatching the worker.
2. Alternative: the Linear ticket body read by the gate through the live API with an
   admin-provisioned read-only credential, in a fenced `sdlc-scope` block. Ticket must be
   authored/edited by the coordinator identity; edits by the PR author identity are ignored.

If both sources exist and disagree, the gate fails closed. A scope block inside the PR body,
PR head files, commit messages or labels is never read. The gate passes the loader only the
ticket id and the trusted base; the loader never receives the head SHA.

```json
{ "v": 1, "ticket": "JAM-359", "allow": ["src/lib/", "test/proof-gate.test.js", "docs/proofs-design.md"], "setBy": "coordinator", "setAt": "2027-01-15T07:00:00Z" }
```

The scope ticket must equal the PR ticket from the managed SDLC block, otherwise fail.

### Entry rules

- Entry is either an exact file path (`test/proof-gate.test.js`) or a directory prefix ending
  in `/` (`src/lib/`, matches every descendant at any depth, only on a path-component boundary,
  so `src/lib/` does not match `src/library/x`).
- No wildcard syntax at all (`*`, `?`, `[`, `{`), so `**` and `src/*.js` are invalid. No empty
  entry, no `/` or `./` root prefix (no allow-everything). No `..` or `.` components, no leading
  `/`, no backslash or NUL. Any invalid entry makes the whole scope invalid: fail closed
  with `invalid scope entry`.
- Matching is case-sensitive, whole-path, using the same `/`-separated repo-relative form git
  reports.

### What counts as a change

Gate takes the trusted base-to-head diff (same trusted source as REQ-PROOF-6) with status, old
and new path, old and new mode. Every entry in it must satisfy scope:

- Added, modified and **deleted** paths count equally.
- Rename or copy: **both** old and new path must be in scope.
- **Mode change** (including exec bit) counts as a change to that path and must be in scope.
- Symlinks (`120000`), gitlinks/submodules (`160000`), type changes to or from those, and
  unknown modes are refused regardless of scope (`non-regular`).
- Malformed changed paths (`..`, `.` components, absolute, backslash, empty component) are
  refused as `invalid path`, never normalized into scope.
- Failed or unreadable diff, unreadable scope source: fail closed.

### No scope declared

Code PR with no declared scope **fails** (`no allowed scope declared`); a scope file in the PR
head does not count. The REQ-PROOF-6 docs-only exemption stays: with no declared scope and a
strictly docs-only diff the `scope` check is `skip` with `docs-only`. If a scope IS declared it
binds docs PRs too. Exemption never skips protected-path, attestation or privacy checks.

### Changing scope mid-work

Only the coordinator changes scope: it updates the trusted source (new base commit with the
scope file, or Linear ticket edit). The gate re-reads on every run; the existing recheck
workflow re-evaluates the open PR. The agent cannot widen scope because both sources are outside
its write authority; an agent that needs more asks the coordinator. Narrowing works the same way
and may turn a passing PR red until its diff is reduced.

### Reporting

`scope` check message and step summary:

- Pass: `files changed: all within allowed scope (N files, M in scope)` followed by the list of
  changed paths with the matching entry for each.
- Fail: `files outside allowed scope (K): first, second, ...` listing at most 5 paths then
  `and X more`, plus any refused symlink/invalid-path reasons.

PR Artifacts shows the same line under a `scope` row. This summary is evidence for review, not
a proof record; the gate recomputes it from the trusted diff.

### Status

This PR amendment adds design and expected-red tests only (proposed injected `scope.load` /
`scope.changes` dependencies). Enforcement needs admin work: gate implementation, scope file
location and coordinator tooling under `.sdlc/**`, optional Linear read credential, and a
workflow change to feed the trusted diff modes. Never edit `.github/workflows/**`, `.sdlc/**`
or `rules/**` in the spec PR; deliver as admin patch files.

## PR Artifacts

Machine-rendered block inside managed SDLC section (preserve human Summary/Verification/Risks):

```markdown
### PR Artifacts

| Requirement | Proof | PASS/FAIL | How verified |
| --- | --- | --- | --- |
| REQ-PROOF-1 | [record](<immutable JSON URL>) | PASS | `node check-model.mjs --state sonnet`; CI replay <run URL> |

#### REQ-PROOF-1
One proof for each requirement.
PASS: Host sonnet state picks claude-sonnet-5-5 medium
How: `node check-model.mjs --state sonnet`
exitCode expected: 0; actual: 0
stdout expected: claude-sonnet-5-5 medium; actual: claude-sonnet-5-5 medium
Record: <immutable JSON URL>; signature verified; matching CI replay: <run URL>.
```

One entry and table row per authoritative REQ, sorted by ID. Escape Markdown/HTML, pipes,
backticks and newlines; safe URL allowlist. Missing/failed rows shown as FAIL, never silently
omitted. `pr open` may show recording PASS with replay PENDING until CI reports verification;
PENDING is not gate PASS. Upload only privacy-approved machine record and rendered view.

## Migration and admin patch plan

1. Land this spec PR first. No workflow or implementation changes here; expected-red counts
   are inventory of missing feature, not proof that requirements already work.
2. Follow-up implementation promotes tests, adds deterministic fixture replay integration,
   key/cert validity and identity negative controls, malicious input/URL/Markdown cases, actual
   sandbox launch verification and transport/privacy streaming limits before rollout.
3. Admin reviews patch files (future `patches/proofs/gate.yml.txt` and caller equivalents)
   before any protected workflow changes. Need rebuilt pinned sdlc image plus immutable digest
   in `image.lock` and `.github/workflows/gate.yml`; isolated replay job, artifact download,
   main CI evidence read access, result aggregation, PR Artifacts publishing permissions and
   trusted requirement-snapshot enrollment in `.sdlc/**` all need separately authorized admin
   path. Never edit `.github/workflows/**`, `.sdlc/**`, `rules/**` or grant enforcement here.
4. Existing PRs do not grandfather prose proofs into signed evidence. Admin sets documented
   enforcement activation ref; old image cannot enforce new feature. Before activation,
   report coverage diagnostically without claiming protected gate enforcement. On activation,
   every enrolled open PR regenerates requirement records at current head/pinned image and
   reruns CI. Absent manifest or legacy arbitrary proof files then fail closed with actionable
   re-record instruction; no permanent bypass or agent-managed grace flag.
5. Existing PR `--proof` arbitrary logs may remain supplementary artifacts, never satisfy REQ
   mapping. Keep separate containment dependency schema and attestation author checks intact.

Acceptance scope is unit-level CLI/gate/render contract only. It does not establish real
container signer isolation, full trusted requirement enrollment, GitHub artifact provenance,
main evidence retrieval or secure replay sandbox; build and admin rollout must prove those.

## REQ-PROOF-8: layout enforced by tools

James's rule: the proof layout is generated and checked by tools, never agent convention.

- `sdlc proof run` requires `--claim`, `--evidence` (repeatable), `--why`, `--not-covered`, `--source path#Lx-Ly` (repeatable), and takes `--media name` (visual proofs) and `--expected-fail true` (a wrapped exit-zero check asserting an inner failure). These are signed into the record as `presentation`. Expected-exit-nonzero is still refused.
- Added after recording by trusted code, never by the agent: source permalinks at the head SHA, signed-record link and digest, CI replay run + job-step URL (PENDING when absent), time.
- `bin/publish-pr-artifacts.sh` calls `bin/render-proof-artifacts.mjs`: one artifact per requirement, `gh pr-artifact publish --name "<REQ-ID short title>"`, 7 parts, verdict first (PASS / FAIL / EXPECTED FAIL). PR body gets only a small index (ID, verdict, link). Hand-written Markdown never becomes a requirement artifact.
- Gate: `patches/proof-layout/` (admin patch). See its README.
