// @ts-check
// JAM-359 (NICE-1): populate SDLC_RECORDS_DIR and SDLC_CONTRACT_REQS for proof-replay.yml
// using base-side code. Fails closed on zero records or zero contract requirements.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { canonical, REQ_ID } from "./proof-record.js";
import { downloadRecord as defaultDownloadRecord } from "./proof-transport.js";

/** Fetch signed proof records from immutable URLs into recordsDir and validate contract reqs.
 * @param {{
 *   repo: string,
 *   prNumber: number,
 *   recordsDir: string,
 *   recordUrls: string[],
 *   contractRequirements: string[],
 * }} input
 * @param {{
 *   downloadRecord?: (url:string, repo:string)=>Promise<any>,
 * }} [deps] */
export async function prepareReplayInputs(input, deps = {}) {
  const reqs = [...new Set((input.contractRequirements ?? []).filter((r) => REQ_ID.test(r)))];
  if (reqs.length === 0) {
    return { ok: false, message: "no approved contract requirements found", reqs: [], count: 0 };
  }
  const urls = Array.isArray(input.recordUrls) ? input.recordUrls : [];
  if (urls.length === 0) {
    return { ok: false, message: "no proof record URLs supplied for PR", reqs, count: 0 };
  }
  const download = deps.downloadRecord ?? defaultDownloadRecord;
  await mkdir(input.recordsDir, { recursive: true });
  let count = 0;
  for (const url of urls) {
    const record = await download(url, input.repo);
    const id = record?.requirement?.id;
    if (!REQ_ID.test(id ?? "")) {
      return { ok: false, message: "downloaded proof record missing valid requirement id", reqs, count };
    }
    const safeId = String(id).replace(/[^A-Za-z0-9._-]/g, "_");
    await writeFile(join(input.recordsDir, `${safeId}.json`), canonical(record), "utf8");
    count++;
  }
  if (count === 0) {
    return { ok: false, message: "zero proof records written", reqs, count: 0 };
  }
  return { ok: true, message: `prepared ${count} proof record(s) for ${reqs.length} requirement(s)`, reqs, count };
}
