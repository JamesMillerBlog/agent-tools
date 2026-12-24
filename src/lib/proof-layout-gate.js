// @ts-check
// REQ-PROOF-8 gate check, kept in an unlocked library; src/commands/ci.js only calls it
// (see patches/proof-layout/). Every trusted value comes from the Actions event or env, never
// from PR prose. Fails closed on any unreadable input.
import { readFile } from "node:fs/promises";
import { loadAnchor } from "./attest.js";
import { checkProofLayout } from "./proof-layout.js";
import { verifyRecord } from "./proof-record.js";
import { readAtCommit } from "./protected.js";
import { downloadRecord } from "./proof-transport.js";
import { createReceiptResolver } from "./proof-receipt.js";

const NAME = "proof-layout";
/** Proof URLs of the one managed block; none when absent or "None supplied". Coverage of
 * required IDs and malformed metadata are other checks' business. @param {string} body */
export function proofUrls(body) {
  const blocks = [...body.matchAll(/<!-- sdlc:pr v1 -->([\s\S]*?)<!-- \/sdlc:pr -->/g)];
  if (blocks.length !== 1) return [];
  const lines = blocks[0][1].split("\n");
  const at = lines.indexOf("Proofs:");
  if (at < 0) return [];
  /** @type {string[]} */
  const urls = [];
  for (const line of lines.slice(at + 1)) {
    if (!line.startsWith("- ")) break;
    if (line.startsWith("- https://")) urls.push(line.slice(2).trim());
  }
  return urls;
}
/** Line count of a file at a commit, or null when absent. @param {string} text */
const countLines = (text) => (text.match(/\n/g)?.length ?? 0) + (text && !text.endsWith("\n") ? 1 : 0);

/**
 * @param {{cwd:string, env:NodeJS.ProcessEnv}} context
 * @param {{download?:(url:string, repo:string)=>Promise<any>, fileLines?:(path:string)=>Promise<number|null>, anchor?:()=>Promise<string>, now?:()=>number, resolveReceiptAt?:(record:any)=>Promise<number|undefined>, fetcher?:typeof fetch, extractZipJson?:(zipBytes:Buffer)=>Promise<any>|any}} [dependencies]
 * @returns {Promise<{name:string, status:string, message:string}>}
 */
export async function proofLayoutCheck(context, dependencies = {}) {
  try {
    const pr = JSON.parse(await readFile(context.env.GITHUB_EVENT_PATH || "", "utf8"))?.pull_request;
    const repo = pr?.base?.repo?.full_name;
    const head = pr?.head?.sha;
    if (typeof pr?.body !== "string" || typeof repo !== "string" || !/^[0-9a-f]{40}$/.test(head ?? ""))
      return { name: NAME, status: "fail", message: "PR event lacks body, repository or head; cannot check proof layout" };
    if (context.env.GITHUB_REPOSITORY && context.env.GITHUB_REPOSITORY !== repo)
      return { name: NAME, status: "fail", message: "event repository differs from the running repository" };
    const urls = proofUrls(pr.body);
    if (!urls.length)
      return { name: NAME, status: "skip", message: "no proofs supplied; coverage is the proofs-required check" };
    const download = dependencies.download ?? downloadRecord;
    const anchor = await (dependencies.anchor ?? loadAnchor)();
    const at = (dependencies.now ?? Date.now)();
    const resolveReceipt =
      dependencies.resolveReceiptAt ??
      createReceiptResolver(
        {
          repo,
          head,
          token: context.env.GH_TOKEN || context.env.GITHUB_TOKEN || "",
          apiUrl: context.env.GITHUB_API_URL || "https://api.github.com",
        },
        { fetch: dependencies.fetcher, extractZipJson: dependencies.extractZipJson },
      );
    const records = [];
    const problems = [];
    for (const url of urls) {
      let record;
      try {
        record = await download(url, repo);
      } catch {
        problems.push("a proof record could not be downloaded");
        continue;
      }
      // Machine records only; arbitrary legacy attachments are supplementary and not judged here.
      if (record?.v !== 1 || !record?.requirement) continue;
      const receiptAt = await resolveReceipt(record);
      const verdict = verifyRecord(record, {
        anchor,
        at,
        ...(receiptAt !== undefined ? { receiptAt } : {}),
        repo,
        head,
      });
      if (!verdict.ok) problems.push(`${record.requirement?.id ?? "record"}: ${verdict.message}`);
      records.push({ record, url });
    }
    const fileLines =
      dependencies.fileLines ??
      (async (/** @type {string} */ path) => {
        try {
          return countLines(await readAtCommit(context.cwd, context.env, head, path));
        } catch {
          return null;
        }
      });
    const result = await checkProofLayout({
      records,
      repo,
      head,
      replayRunId: context.env.SDLC_REPLAY_RUN_ID || context.env.GITHUB_RUN_ID,
      body: pr.body,
      fileLines,
    });
    const all = [...problems, ...result.problems];
    return all.length
      ? { name: NAME, status: "fail", message: all.slice(0, 5).join("; ") + (all.length > 5 ? `; and ${all.length - 5} more` : "") }
      : { name: NAME, status: "pass", message: `${records.length} proof(s): every layout field present, links resolve to this repo at the head SHA` };
  } catch {
    return { name: NAME, status: "fail", message: "proof layout could not be checked; failing closed" };
  }
}
