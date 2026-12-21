#!/usr/bin/env node
// render-proof-artifacts.mjs PROOF_DIR OUT_DIR REPO HEAD_SHA PR_NUMBER   (JAM-359, REQ-PROOF-8)
//
// Generates one Markdown artifact per machine proof record found in PROOF_DIR using the shared
// layout renderer. Never trusts hand-written layout. Env (set by trusted CI only):
//   SDLC_PROOFS_COMMIT  commit of the sdlc-proofs branch the records were fetched from (required)
//   SDLC_REPLAY_URL     trusted CI replay job-step URL (absent: artifact says replay PENDING)
//   SDLC_REPLAY_DIR     optional directory containing <REQ-ID>.replay.json files from replay job
// Writes OUT_DIR/<n>.md and OUT_DIR/manifest.tsv (file, name, comma-separated media).
// Exit 0 rendered or no records; 1 generation refused (nothing written to the manifest); 2 usage.
// Failure messages name the requirement and field, never record content.
import { lstat, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { machineAttachment } from "../src/lib/proof-record.js";
import { artifactName, renderProofArtifact } from "../src/lib/proof-layout.js";

const [dir, out, repo, head, pr] = process.argv.slice(2);
if (!dir || !out || !repo || !head || !/^[1-9][0-9]*$/.test(pr ?? "")) {
  console.error("usage: render-proof-artifacts.mjs PROOF_DIR OUT_DIR REPO HEAD_SHA PR_NUMBER");
  process.exit(2);
}
const commit = process.env.SDLC_PROOFS_COMMIT ?? "";
const replayUrl = process.env.SDLC_REPLAY_URL || undefined;
const replayDir = process.env.SDLC_REPLAY_DIR || undefined;
const MAX = 20 * 1024 * 1024;
try {
  const records = [];
  for (const name of (await readdir(dir)).sort()) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*\.json$/i.test(name)) continue;
    const info = await lstat(join(dir, name));
    if (!info.isFile() || info.size < 1 || info.size > MAX) continue;
    const record = machineAttachment(await readFile(join(dir, name)));
    if (record) records.push({ name, record });
  }
  const seen = new Set();
  const rendered = [];
  for (const { name, record } of records) {
    const id = record?.requirement?.id;
    if (seen.has(id)) throw new Error(`${id}: duplicate records for one requirement`);
    seen.add(id);
    if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error("SDLC_PROOFS_COMMIT missing: signed record link cannot be built");
    let replayResult;
    if (replayDir && id) {
      const safeId = String(id).replace(/[^A-Za-z0-9._-]/g, "_");
      const rawReplay = await readFile(join(replayDir, `${safeId}.replay.json`), "utf8").catch(
        () => null,
      );
      if (rawReplay) replayResult = JSON.parse(rawReplay);
    }
    let markdown;
    try {
      markdown = renderProofArtifact(record, {
        repo,
        head,
        recordUrl: `https://github.com/${repo}/blob/${commit}/${pr}/${name}`,
        replayUrl: replayUrl ?? replayResult?.runner?.replayUrl ?? undefined,
        replayVerdict: replayResult?.verdict,
        replayResult,
      });
    } catch (error) {
      throw new Error(`${id}: ${error instanceof Error ? error.message : "render refused"}`);
    }
    for (const media of record.presentation.media) {
      const info = await lstat(join(dir, media)).catch(() => null);
      if (!info || !info.isFile() || info.size < 1 || info.size > MAX)
        throw new Error(`${id}: media file ${media} missing or unusable`);
    }
    rendered.push({ id, name: artifactName(record), markdown, media: record.presentation.media });
  }
  await mkdir(out, { recursive: true });
  const lines = [];
  for (const [i, item] of rendered.entries()) {
    await writeFile(join(out, `${i}.md`), item.markdown);
    lines.push(`${i}.md\t${item.name}\t${item.media.join(",")}`);
  }
  await writeFile(join(out, "manifest.tsv"), lines.map((l) => `${l}\n`).join(""));
} catch (error) {
  console.error(`proof artifact generation refused: ${error instanceof Error ? error.message : "error"}`);
  process.exit(1);
}
