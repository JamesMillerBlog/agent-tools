// @ts-check
// JAM-359: thin wrapper that downloads proof records and delegates ALL
// ticket, base-ref, contract-hash, approvedAt, and command.argv binding to
// PR 98's single shared module src/lib/contract-binding.js.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { canonical } from "./proof-record.js";
import { downloadRecord as defaultDownloadRecord } from "./proof-transport.js";
import { bindRecordsToContract } from "./contract-binding.js";

/** Download proof records from immutable URLs, bind them strictly to contractResult
 * via bindRecordsToContract() (1:1 mapping, ticket, hash, approvedAt, command.argv === req.check),
 * and write the verified records to recordsDir.
 * @param {{
 *   repo: string,
 *   contractResult: { repo?:string, ticket:string, hash:string, approvedAt:string, requirements:Array<{id:string, claim:string, check:string[]}> },
 *   recordsDir: string,
 *   recordUrls: string[],
 *   headSha?: string,
 * }} input
 * @param {{
 *   downloadRecord?: (url:string, repo:string)=>Promise<any>,
 *   verifyRecord?: (record:any, expected:any)=>Promise<{ok:boolean,message?:string}>,
 * }} [deps] */
export async function prepareReplayInputs(input, deps = {}) {
  const urls = Array.isArray(input.recordUrls) ? input.recordUrls : [];
  if (urls.length === 0) {
    return {
      ok: false,
      message: "no proof record URLs supplied for PR",
      reqs: [],
      contractHash: input.contractResult?.hash ?? null,
      count: 0,
    };
  }

  const download = deps.downloadRecord ?? defaultDownloadRecord;
  const records = [];
  for (const url of urls) {
    records.push(await download(url, input.repo));
  }

  const bound = await bindRecordsToContract(input.contractResult, records, {
    headSha: input.headSha,
    verifyRecord: deps.verifyRecord,
  });
  if (!bound.ok) {
    const firstFail = bound.checks.find((c) => c.status === "fail");
    return {
      ok: false,
      message: firstFail ? `${firstFail.name}: ${firstFail.message}` : "proof record binding failed",
      reqs: bound.requirements.map((r) => r.id).sort(),
      contractHash: input.contractResult.hash,
      count: bound.verified.length,
      checks: bound.checks,
    };
  }

  await mkdir(input.recordsDir, { recursive: true });
  for (const { req, record } of bound.verified) {
    const safeId = String(req.id).replace(/[^A-Za-z0-9._-]/g, "_");
    await writeFile(join(input.recordsDir, `${safeId}.json`), canonical(record), "utf8");
  }
  return {
    ok: true,
    message: `prepared ${bound.verified.length} verified proof record(s) for contract ${input.contractResult.hash.slice(0, 8)}`,
    reqs: bound.requirements.map((r) => r.id).sort(),
    contractHash: input.contractResult.hash,
    count: bound.verified.length,
    checks: bound.checks,
  };
}
