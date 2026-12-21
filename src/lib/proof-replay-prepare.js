// @ts-check
// JAM-359 (Pass 3 MUST-1): populate SDLC_RECORDS_DIR and SDLC_CONTRACT_REQS for proof-replay.yml
// using the approved Linear contract from PR 98 (contractAuthority, readLinearContract,
// parseContract, approvedContract) — NEVER from the PR body.
// Enforces EXACTLY one valid record per contract requirement, rejecting invalid, missing,
// extra, or duplicate requirement IDs, mismatched contract hash, or mismatched ticket.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { canonical, REQ_ID } from "./proof-record.js";
import { downloadRecord as defaultDownloadRecord } from "./proof-transport.js";
import { contractAuthority, readLinearContract } from "./contract-authority.js";
import { approvedContract } from "./contract-grant.js";
import { parseContract, preworkMessage, TICKET } from "./proof-contract.js";

/** Read and verify the approved Linear contract using PR 98's shared contract reader.
 * @param {{ repo: string, ticket: string, baseSha: string, linearKey?: string, now?: number }} input
 * @param {{ readLinear?: (ticket:string)=>Promise<string>, authority?: (repo:string, opts?:any)=>Promise<any> }} [deps] */
export async function loadApprovedContract(input, deps = {}) {
  if (!TICKET.test(input.ticket ?? "")) {
    return { ok: false, message: `invalid ticket identifier (${preworkMessage(input.ticket || "JAM-xxx")})` };
  }
  let description;
  try {
    if (deps.readLinear) {
      description = await deps.readLinear(input.ticket);
    } else {
      description = await readLinearContract(input.ticket, { apiKey: input.linearKey });
    }
  } catch {
    return { ok: false, message: `contract unavailable (${preworkMessage(input.ticket)})` };
  }
  let authority;
  try {
    authority = await (deps.authority ?? contractAuthority)(input.repo, { base: input.baseSha });
  } catch {
    return { ok: false, message: `trusted contract authority unavailable (${preworkMessage(input.ticket)})` };
  }
  let parsed;
  try {
    parsed = parseContract(input.ticket, description, authority.locked);
  } catch (err) {
    return {
      ok: false,
      message: `${err instanceof Error ? err.message : "contract block invalid"} (${preworkMessage(input.ticket)})`,
    };
  }
  const approval = approvedContract(
    authority.comments,
    authority.credential,
    { repo: input.repo, ticket: input.ticket, hash: parsed.hash },
    input.now ?? Date.now(),
  );
  if (!approval) {
    return { ok: false, message: preworkMessage(input.ticket) };
  }
  const reqIds = Object.keys(parsed.contract.requirements ?? {}).sort();
  return {
    ok: true,
    ticket: input.ticket,
    hash: parsed.hash,
    approvedAt: approval.approvedAt,
    requirements: reqIds,
    contract: parsed.contract,
  };
}

/** Fetch signed proof records from immutable URLs into recordsDir and enforce exact 1:1
 * binding against the approved contract requirements, contract hash, and ticket.
 * Rejects (never filters) invalid, duplicate, missing, or extra requirement IDs.
 * @param {{
 *   repo: string,
 *   prNumber: number,
 *   ticket?: string,
 *   contractHash?: string,
 *   recordsDir: string,
 *   recordUrls: string[],
 *   contractRequirements: string[],
 * }} input
 * @param {{
 *   downloadRecord?: (url:string, repo:string)=>Promise<any>,
 * }} [deps] */
export async function prepareReplayInputs(input, deps = {}) {
  const rawReqs = input.contractRequirements;
  if (!Array.isArray(rawReqs) || rawReqs.length === 0) {
    return { ok: false, message: "no approved contract requirements found", reqs: [], count: 0 };
  }
  // Reject (never silently filter) invalid or duplicate requirement IDs.
  /** @type {Set<string>} */
  const reqSet = new Set();
  for (const r of rawReqs) {
    if (typeof r !== "string" || !REQ_ID.test(r)) {
      return { ok: false, message: `invalid contract requirement id: ${String(r)}`, reqs: [], count: 0 };
    }
    if (reqSet.has(r)) {
      return { ok: false, message: `duplicate contract requirement id: ${r}`, reqs: [], count: 0 };
    }
    reqSet.add(r);
  }
  const reqs = [...reqSet].sort();

  const urls = Array.isArray(input.recordUrls) ? input.recordUrls : [];
  if (urls.length === 0) {
    return { ok: false, message: "no proof record URLs supplied for PR", reqs, count: 0 };
  }

  const download = deps.downloadRecord ?? defaultDownloadRecord;
  /** @type {Map<string, any>} */
  const byReq = new Map();
  for (const url of urls) {
    const record = await download(url, input.repo);
    const id = record?.requirement?.id;
    if (typeof id !== "string" || !REQ_ID.test(id)) {
      return { ok: false, message: "downloaded proof record missing valid requirement id", reqs, count: byReq.size };
    }
    if (!reqSet.has(id)) {
      return { ok: false, message: `extra proof record not in approved contract: ${id}`, reqs, count: byReq.size };
    }
    if (byReq.has(id)) {
      return { ok: false, message: `duplicate proof record for requirement: ${id}`, reqs, count: byReq.size };
    }
    if (input.contractHash !== undefined) {
      if (record?.contract?.hash !== input.contractHash) {
        return { ok: false, message: `record ${id} contract hash does not match approved contract`, reqs, count: byReq.size };
      }
    }
    if (input.ticket !== undefined) {
      const recTicket = record?.contract?.ticket ?? record?.enrollment?.ticket;
      if (recTicket !== input.ticket) {
        return { ok: false, message: `record ${id} ticket does not match PR ticket ${input.ticket}`, reqs, count: byReq.size };
      }
    }
    byReq.set(id, record);
  }

  const missing = reqs.filter((id) => !byReq.has(id));
  if (missing.length > 0) {
    return {
      ok: false,
      message: `missing proof record(s) for contract requirement(s): ${missing.join(", ")}`,
      reqs,
      count: byReq.size,
    };
  }

  await mkdir(input.recordsDir, { recursive: true });
  for (const [id, record] of byReq) {
    const safeId = String(id).replace(/[^A-Za-z0-9._-]/g, "_");
    await writeFile(join(input.recordsDir, `${safeId}.json`), canonical(record), "utf8");
  }
  return {
    ok: true,
    message: `prepared ${byReq.size} proof record(s) for ${reqs.length} contract requirement(s)`,
    reqs,
    count: byReq.size,
  };
}
