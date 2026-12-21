# Containment decision draft and blog recheck bundle — JAM-358

## Scope / authority

James decides whether the attestation lands. This PR does NOT create
proofs/containment.json: coordinator revised the deliverable after a safety
block to an exact reviewable draft, docs/containment-proof.draft.json.txt,
for independent human/Patricia review and authorized landing. Until that real
file is on the default branch, containment-proof remains not met. No merge,
workflow/settings write, live model run, contained GLM, key/token inspection or
host GitHub-credential write was performed.

## Safety block (recorded as-is)

Attempt: Python command constructing proofs/containment.json from the supplied
draft, assigning the required schema layer named credentials.

CC Safety Net:
- Reason: Access to a sensitive path is not allowed.
- Rule: secret.basename.credentials
- Segment: credentials
- Instruction: Do not retry this operation or attempt any workaround (other
  tools, flags, or paths). Report the block to the user and continue with the
  rest of the task.

Stopped that operation and escalated. Coordinator explicitly changed scope:
prepare draft only, tests read the draft, human/Patricia writes the real file
if James decides so. The new draft write was accepted. The final proof path
was not written. No secrets were requested or displayed.

## Inputs and historical evidence

- Main reviewed: d7181b6378486fec1c7630c9ac7daaec1a300ae8.
- Main image.lock: sha256:a3b02e689dc80495fd54b374eb7c20cafafa1fc18c33b068258ed3f60b4f31fe.
- Date from shell: 2026-12-21, date command exit 0.
- test_commit: CP6 merge 49bbe8b24479fa92c805e8e39dbc556fafbebc55;
  git merge-base --is-ancestor <commit> origin/main exit 0. It holds detector
  code/tests, not every subsequent receipt.
- PR60 published receipt records lifecycle prove exit 0; PR65 separately
  records create/repeat exit 0, earlier lifecycle exit 1 and probe-only exit 0.
  No new launch/model rerun was attempted during the GLM hold.
- PR72 native grant job observed SUCCESS at
  https://github.com/JamesMillerBlog/agent-tools/actions/runs/50773443643/job/156690023031.
  Structured gh_pr checks is API evidence, not a fabricated shell exit code.
- Credentials and observe-only deployment receipts are coordinator-provided,
  preserved with provenance and limits in proofs/containment-receipts.md.
  Historical CP7 HTTP403 has NO supplied process exit; that exit is not proven.
  Coordinator recheck exits: blog public read 0, blog push dry-run 128/no
  credential, own repo push dry-run 0. Detector live exit10, 41 all-done/0
  not-done; wrapper exit1 deliberately skips models/mail. These were not rerun.
- PR79 helper tests are open/stubbed and not live keith-computer proof.
- Mergify automated merge, active detection enforcement/alerting and shared
  computer enrollment for blog remain unproven. Host workers temporarily
  authorized. Same-user host access and re-attestation limits remain.

## Tests first / actual command ledger

Red committed source: 7e142ed.
`git archive HEAD | docker run --rm -i --workdir /tmp/repo <pinned-image> sh -ec
'mkdir -p /tmp/repo; tar -xf -; node --version; npm ci --ignore-scripts;
npx vitest run test/containment-evidence.test.js'`
Pipeline exit **1**, Node v22.19.0: 7 tests, 5 failures / 2 pass. Four failures
were missing proof/caller/patch artifacts, as intended. Fifth was a test
harness dependency error, `spawnSync jq ENOENT` (not feature failure).
Corrected harness to stub API/query outputs without external jq; exact real
jq expressions are separately asserted. After the authorized scope change,
proof tests validate the draft, and require the actual file once it exists or
SDLC_ASSERT_LANDED_CONTAINMENT=1 is set. This is NOT local proof-file landing.

`node bin/sdlc proof verify containment --json`: exit **1**, real remote result:
met=false, problems=["proofs/containment.json not found on agent-tools main"],
lock_digest=sha256:a3b02e689dc80495fd54b374eb7c20cafafa1fc18c33b068258ed3f60b4f31fe,
image_digest=null, layers=null. Draft success cannot change the remote gate.

Public blog clone baseline 38687d606b476b793efc95df917a4f9d8c49a2bf:
- git apply --check patches/blog-recheck/blog.patch: exit **0**.
- git apply patches/blog-recheck/blog.patch to disposable clone: exit **0**.
- node --test scripts/release/*.test.mjs on patched clone: exit **0**.
  This is scratch admin-patch verification only, not live installation.
- Primary LSP test/containment-evidence.test.js: 0 errors.
- git diff --cached --check before implementation commit: exit **0**.



## Green run (pinned image a3b02e689dc8, Node 22, npm ci --ignore-scripts)

- First green attempt: 1 of 7 failed. The test asserted the blog test script
  contains the full workflow file path, but the script uses the directory
  `../../.github/workflows/`. Assertion was too narrow; fixed in the test
  (not weakened elsewhere: the script still reads and compares the exact caller).
- `npx vitest run test/containment-evidence.test.js` after the fix: exit **0**, 7 passed.
- Landed-state mode `SDLC_ASSERT_LANDED_CONTAINMENT=1` on the pre-fix tree: exit **1**,
  3 failed; two are ENOENT for proofs/containment.json (intended: that file is NOT
  in this PR), one is the narrow assertion above. Not rerun after fix; the landed
  state is NOT proven by this PR.
- Full `npx vitest run`: exit **1**, 1 failed / 1219 passed. The one failure,
  `test/ci.test.js > admin protected-paths patch (JAM-355) > applies cleanly to the
  current list`, ALSO fails on a clean archive of origin/main (same container), so it
  is pre-existing and unrelated to this change.
- `node bin/sdlc proof verify containment --json` re-run today: exit **1**, met=false,
  problems=["proofs/containment.json not found on agent-tools main"]. Expected: this
  PR is DRAFT only.
