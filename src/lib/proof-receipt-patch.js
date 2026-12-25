// @ts-check
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import {
  PROOF_RECEIPT_ARTIFACT_PREFIX,
  PROOF_RECEIPT_FILENAME,
} from "./proof-receipt.js";

const FAIL_CLOSED_MESSAGE =
  "workflows neither accept patches/proof-receipt/workflows.patch cleanly nor contain its applied content";

function hasValidReceiptInvariants(prArt, replayWf) {
  const publishSteps = prArt?.jobs?.publish?.steps;
  if (!Array.isArray(publishSteps)) return false;

  const uploadStep = publishSteps.find(
    (s) => typeof s?.uses === "string" && s.uses.startsWith("actions/upload-artifact@"),
  );
  if (!uploadStep) return false;
  if (typeof uploadStep.with?.name !== "string") return false;
  if (!uploadStep.with.name.includes(PROOF_RECEIPT_ARTIFACT_PREFIX)) return false;
  if (!uploadStep.with.name.includes("github.event.pull_request.head.sha")) return false;
  if (typeof uploadStep.with?.path !== "string") return false;
  if (!uploadStep.with.path.includes(PROOF_RECEIPT_FILENAME)) return false;
  if (uploadStep.with?.["if-no-files-found"] !== "ignore") return false;

  const generateStep = publishSteps.find(
    (s) =>
      typeof s?.run === "string" &&
      (s.run.includes("buildProofReceipt") || s.run.includes("proof-receipt.js")),
  );
  if (!generateStep) return false;

  const replaySteps = replayWf?.jobs?.replay?.steps;
  if (!Array.isArray(replaySteps)) return false;

  const prepareStep = replaySteps.find((s) => s?.id === "prepare");
  if (typeof prepareStep?.run !== "string") return false;
  if (!prepareStep.run.includes("resolveProofReceipts")) return false;
  if (!prepareStep.run.includes(".receipts.json")) return false;

  const runReplayStep = replaySteps.find((s) => s?.id === "run_replay");
  if (!runReplayStep) return false;
  if (runReplayStep.env?.GH_TOKEN !== undefined) return false;

  return true;
}

/**
 * Verify that `.github/workflows/pr-artifacts.yml` and `.github/workflows/proof-replay.yml`
 * either accept `patchPath` cleanly (pre-landing) or already contain its required applied
 * content (post-landing). Fails closed in every other state.
 *
 * @param {{ repoRoot: string, patchPath: string }} options
 * @returns {{ mode: "unapplied" | "applied", prArt: any, replayWf: any }}
 */
export function verifyWorkflowsReceiptPatch({ repoRoot, patchPath }) {
  if (!existsSync(patchPath)) {
    throw new Error("missing patches/proof-receipt/workflows.patch");
  }

  const dir = mkdtempSync(join(tmpdir(), "proof-receipt-patch-"));
  try {
    cpSync(join(repoRoot, ".github/workflows"), join(dir, ".github/workflows"), {
      recursive: true,
    });
    execFileSync("git", ["init", "-q"], { cwd: dir });

    const check = spawnSync("git", ["apply", "--check", patchPath], { cwd: dir });
    const mode = check.status === 0 ? "unapplied" : "applied";

    if (mode === "unapplied") {
      execFileSync("git", ["apply", patchPath], { cwd: dir });
    }

    const prArtText = readFileSync(
      join(dir, ".github/workflows/pr-artifacts.yml"),
      "utf8",
    );
    const replayText = readFileSync(
      join(dir, ".github/workflows/proof-replay.yml"),
      "utf8",
    );
    const prArt = parseYaml(prArtText);
    const replayWf = parseYaml(replayText);

    if (!hasValidReceiptInvariants(prArt, replayWf)) {
      throw new Error(FAIL_CLOSED_MESSAGE);
    }

    return { mode, prArt, replayWf };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Verification marker (proof re-record): comment only, no behaviour change.
