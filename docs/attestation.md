# Container attestation (JAM-355)

Goal: a PR passes the `sdlc / gate` check only if it was made in an sdlc recipe container. Host-made PRs fail.

## Chain of trust

```
CA public key  rules/attest-ca.pub   baked into the gate image (pinned by digest in gate.yml and image.lock)
   | signs
CERT  {repo, cid, pub, nbf, exp}     made by the HOST recipe, CA private key in the host Keychain (service sdlc-attest-ca)
   | certifies
EPHEMERAL KEY  /run/sdlc/attest.key  made INSIDE the container by the recipe, tmpfs, 0600, only the public half leaves
   | signs
HEAD  {repo, head sha, cid}          made by `sdlc pr open` / `sdlc pr attest <n>`, stored in the PR body
```

PR body block, inside the managed section: `<!-- sdlc:attest v1 BASE64URL(JSON) -->`. Cert lifetime 12 hours;
`recipe refresh-token` renews it for the same container key.

## What the gate checks (`attestation` in `sdlc ci gate`)

1. PR author is `agent-sdlc-tools[bot]`.
2. The anchor exists in the image (missing = fail closed).
3. An attestation block exists, its repo equals the PR base repo, and its `head` equals `pull_request.head.sha`
   (a new push invalidates the old block until the container re-attests).
4. The cert is signed by the anchor; the head signature verifies with the cert's key.
5. The GitHub-set `pull_request.updated_at` falls inside `nbf..exp` (an agent cannot back-date it).

## Container side

- `sdlc pr open` signs the pushed `HEAD`. `sdlc pr attest <n>` re-signs after a later push, and refuses unless
  the container's local HEAD equals the PR's current head (it will not bless commits it does not hold).
- Outside a container there is no key or cert, so no block is written and the gate fails the PR.

## Host side

- `sdlc attest ca-init` (macOS): generates the CA key straight into the Keychain through `security -i` stdin and prints
  only the public key. Refuses to overwrite. `sdlc attest pub` prints the public key again.
- Rollout, in order: run `ca-init`; admin PR adds `rules/attest-ca.pub` and applies `patches/cp5/protected-paths.patch`;
  rebuild the image; admin bumps `image.lock` and the `gate.yml` pin together. Before that bump the gate pinned in CI is
  the old image, so none of this is enforced live.
- `sdlc recipe create` runs the keygen in the container, certifies, and writes `/run/sdlc/attest.cert`. With no CA key it
  warns and continues; that container's PRs then fail the gate.

## Proof record lifetime and receipt verification (JAM-414)

Container attestation certificates keep `CERT_TTL_SECONDS = 12 * 60 * 60` (12 hours). This limits the window in which an
ephemeral container key can sign new attestations or proof records.

To keep already-published proof records valid after the 12 hour certificate expires (for example on PR close/reopen,
edits, or CI re-runs), `.github/workflows/pr-artifacts.yml` uploads a trusted, immutable GitHub Actions artifact named
`sdlc-proof-receipt-<head>` containing `proof-receipt.json` (canonical `recordId`s for that head SHA). CI verifiers
(`contract-gate`, `proof-transport`, `proof-layout-gate`, and `proof-replay`) look up the earliest server-assigned
`created_at` timestamp from verified `pr-artifacts.yml` artifacts for the exact head SHA and pass it as `receiptAt` to
`verifyRecord`.

- Verification fails closed when no trusted receipt exists after certificate expiry, when a record is uploaded after
  `cert.exp`, when `receiptAt < cert.nbf`, when `record.createdAt > receiptAt`, on a stale head, or on a tampered record.
- Untrusted workflows, fork artifacts, and expired artifacts are ignored.
- Local CLI commands (`sdlc proof verify` / `sdlc proof replay`) reject `--receipt-at` flags and enforce live-clock
  verification.

## Weakest points (plainly)

1. Same-user host agent: `docker exec` runs as the Mac user and can read `/run/sdlc/attest.key` and the token
   from the container, and can read the CA PEM from the Keychain. There is no root of trust against a hostile agent
   that has deliberately gone after both. The guarantee is "forging needs deliberate exfiltration", not "impossible".
2. The agent uid inside the container can read its own key and could publish it. The 12 hour cert limits the window.
3. Laundering: if a host commit is fetched into a container and the container then pushes/attests, it is attested. The
   `attest` HEAD check stops blind re-signing, not deliberate fetch-and-push.
4. The CA PEM is host-held; Keychain access is the same user. Rotating the CA means a new anchor and image bump.
