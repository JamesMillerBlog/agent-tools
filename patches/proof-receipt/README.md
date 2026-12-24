# Proof Receipt Admin Patch (JAM-414)

Locked workflow files cannot be edited directly by agents. Apply `workflows.patch` on `main` after merging the unlocked library changes:

```sh
git apply patches/proof-receipt/workflows.patch
```

## What it changes

1. **`.github/workflows/pr-artifacts.yml`**
   - Generates `$RUNNER_TEMP/proof-receipt.json` from the fetched canonical machine proof records using `buildProofReceipt` (`src/lib/proof-receipt.js`).
   - Uploads it as a GitHub Actions artifact named `sdlc-proof-receipt-${{ github.event.pull_request.head.sha }}` (`retention-days: 90`, `if-no-files-found: ignore`).
   - GitHub's Actions backend assigns an immutable server-side `created_at` timestamp to each artifact, used by CI proof verifiers as `receiptAt`.

2. **`.github/workflows/proof-replay.yml`**
   - In the `prepare` step (which already has `GH_TOKEN`), resolves trusted receipts via `resolveProofReceipts` and writes `$SDLC_RECORDS_DIR/.receipts.json` (a dotfile ignored by the proof record loader).
   - Keeps the `run_replay` step strictly free of `GH_TOKEN`.
