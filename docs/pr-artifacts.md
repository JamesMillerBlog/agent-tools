# PR artifacts (JAM-355)

Proofs attached with `sdlc pr open --proof FILE` (also `bin/push-from-container.sh <branch> --proof FILE`) are uploaded by
`sdlc pr` to branch `sdlc-proofs` at `<PR>/<name>` and linked from the PR body. This adds the GitHub feature
[pull request artifacts](https://docs.github.com/en/pull-requests/reference/pull-request-artifacts) (public preview) on top,
so the proofs show in the PR and are bound to the head commit.

- `bin/publish-pr-artifacts.sh PR_URL HEAD_SHA PROOF_DIR` builds one Markdown report from the proofs and runs
  `gh pr-artifact publish PR_URL --name sdlc-proofs --body-file REPORT --commit HEAD_SHA [--attach FILE ...]`.
  `--commit` is always the PR head SHA; a new push gives a new commit association on the next run. Same name updates in place.
  Markdown/text are inlined, images and other files are attached, HTML/SVG are never published, names are validated,
  nothing is echoed on failure. Exit 0 published or nothing to do, 1 publish failed, 2 bad input.
- `patches/cp5/pr-artifacts.yml.txt` is the admin-only workflow (workflows are locked): on `pull_request`
  (`opened, synchronize, reopened, edited`, same-repo only), it fetches `sdlc-proofs/<N>/` as data and runs the script from the PR **base**.
  `edited` matters: `sdlc pr open` fills the proof links after the PR exists.
- Prerequisites: the "Pull Request Artifacts" feature preview enabled for the owning account; `gh extension install github/gh-pr-artifact`.
- Observed 2026-12-20: the App installation token (agent-sdlc-tools) can `PUT .../pulls/N/artifacts/NAME` with `commit_oid` (HTTP 201)
  and list (200). The Actions `GITHUB_TOKEN` is untested here and not documented by GitHub; if refused, pass the App token as a secret.
- Not done: the artifact tab rendering was not inspected; the CI path is unproven until an admin lands the workflow.
