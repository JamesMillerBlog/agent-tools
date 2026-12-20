# App-container readiness (JAM-354)

`bin/pr-ready.sh` keeps existing host `gh`/`jq` behavior. With readable `/run/sdlc/token`, it instead executes the narrow Node backend `bin/lib/pr-ready-app.mjs`. `SDLC_PR_READY_BACKEND=app` explicitly selects this backend for isolated tests. Neither selection grants credentials; the existing SDLC token reader supplies the container app token.

Why: the image's `gh` shim intentionally rejects GraphQL and field/input options (exit 2), including the old read-only `cr_state` query, before authentication. The real `gh` binary exists and the same app token successfully calls read-only GraphQL through SDLC. The pinned image also does not install `jq`; the Node backend needs neither `gh` nor `jq`. Do not relax the shim or call its unrestricted binary as a workaround.

The helper accepts only validated `OWNER/REPO` and PR number. It has one fixed read-only GraphQL query, fixed GET rules/PR endpoints, and the existing paginated review-thread reader. No arbitrary query, mutation, URL, method, or token argument. API/shape failures produce a static error and exit 2, never raw upstream responses or secrets.

Exit codes remain 0 ready, 1 not ready, 2 usage/API error. Required checks must exist and pass; CodeRabbit/Mergify checks never block or cause waiting. Unresolved threads, head changes during the read, closed PRs, conflicts, and unknown mergeability block. Truncated check lists fail closed. Rules API errors fail closed rather than silently dropping required-check policy. Host behavior is unchanged.

Tests use injected fake APIs and a fake Node executable; they do not open actual container token files. Live read-only diagnosis and command exit codes are recorded in `/tmp/proof-cp4b.md`. No workflow edits or live configuration changes are needed.
