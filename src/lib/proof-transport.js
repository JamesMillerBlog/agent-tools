// @ts-check
import { createHash } from "node:crypto";
import { readAtCommit } from "./protected.js";
import { loadAnchor } from "./attest.js";
import {
 canonical,
 parseRecord,
 RECORD_LIMIT,
 verifyRecord,
} from "./proof-record.js";
import { trustedDiff } from "./proof-gate.js";
import { validateContext } from "./proof-runtime.js";
import { replayInSandbox } from "./proof-replay.js";
import { resolveMainFailure } from "./proof-baseline.js";
import { createReceiptResolver } from "./proof-receipt.js";

/** Trusted-base enrollment shared by host recipe provisioner and gate.
 * Never read PR checkout configuration. No activation fallback or env requirement override.
 * @param {{cwd:string,env:NodeJS.ProcessEnv}} context @param {string} base @param {string} ticket @param {string} repo @param {string} image
 * @param {(path:string)=>Promise<string>} [readTrustedBase] */
export async function loadEnrollment(
 context,
 base,
 ticket,
 repo,
 image,
 readTrustedBase = (path) => readAtCommit(context.cwd, context.env, base, path),
) {
 let policy;
 try {
  policy = JSON.parse(await readTrustedBase(".sdlc/proof-enrollment.json"));
 } catch {
  throw new Error("trusted proof enrollment missing");
 }
 if (policy?.v !== 1 || Object.keys(policy).sort().join(",") !== "tickets,v")
  throw new Error("trusted proof enrollment invalid");
 const item = policy.tickets?.[ticket];
 if (
  !item ||
  Object.keys(item)
   .filter((key) => key !== "baseline")
   .sort()
   .join(",") !== "commands,requirements,snapshotDigest,source" ||
  !Array.isArray(item.commands) ||
  !item.commands.length ||
  item.commands.some(
   (/** @type {any} */ prefix) =>
    !Array.isArray(prefix) ||
    !prefix.length ||
    prefix.some(
     (/** @type {any} */ part) =>
      typeof part !== "string" || !part || part.length > 1024,
    ),
  )
 )
  throw new Error("ticket proof enrollment missing or invalid");
 const identity = validateContext(
  {
   v: 1,
   repo,
   image,
   base,
   ticket,
   requirements: item.requirements,
   snapshotDigest: item.snapshotDigest,
   source: item.source,
   demoOnly: false,
  },
  { production: true },
 );
 return { identity, commands: item.commands, baselinePolicy: item.baseline };
}
/** Immutable GitHub blob URL, current repository only, canonical safe path.
 * @param {string} value @param {string} repo */
export function artifactReference(value, repo) {
 const match =
  /^https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/blob\/([a-f0-9]{40})\/([A-Za-z0-9_./%~-]+)$/.exec(
   value,
  );
 if (!match || match[1] !== repo) throw new Error("proof origin invalid");
 const path = decodeURIComponent(match[3]);
 if (!/^\d+\/[A-Za-z0-9][A-Za-z0-9._-]*\.json$/.test(path))
  throw new Error("proof artifact path invalid");
 return { repo, commit: match[2], path };
}
/** Bounded credential-free public artifact download. Private transport needs separately
 * reviewed read-only adapter; never forward app/host write credentials to replay.
 * @param {string} url @param {string} repo */
export async function downloadRecord(url, repo) {
 const ref = artifactReference(url, repo);
 const response = await fetch(
  `https://raw.githubusercontent.com/${ref.repo}/${ref.commit}/${ref.path}`,
  { redirect: "error", signal: AbortSignal.timeout(15000) },
 );
 if (!response.ok || !response.body)
  throw new Error("proof download unavailable");
 let size = 0;
 const chunks = [];
 try {
  for await (const chunk of response.body) {
   size += chunk.length;
   if (size > RECORD_LIMIT) throw new Error("proof download too large");
   chunks.push(Buffer.from(chunk));
  }
 } catch {
  await response.body.cancel().catch(() => {});
  throw new Error("proof transport refused");
 }
 return parseRecord(Buffer.concat(chunks));
}
/** @param {any} context @param {any} pr @param {any} metadata
 * @param {{readTrustedBase?:(path:string)=>Promise<string>, trustedDiff?:(context:any, base:string, head:string)=>Promise<any[]>, loadAnchor?:()=>Promise<string>, resolveReceiptAt?:(record:any)=>Promise<number|undefined>, fetcher?:typeof fetch, extractZipJson?:(zipBytes:Buffer)=>Promise<any>|any, now?:()=>number}} [deps] */
export async function productionDependencies(context, pr, metadata, deps = {}) {
 // Runtime digest comes from reviewed workflow and trusted base pin, NOT baked image.lock
 // (an image cannot embed its own content digest without self-reference).
 const readTrustedBase =
  deps.readTrustedBase ??
  ((/** @type {string} */ path) => readAtCommit(context.cwd, context.env, pr.base.sha, path));
 const lock = await readTrustedBase("image.lock");
 const image = /^digest:\s*(sha256:[a-f0-9]{64})\s*$/m.exec(lock)?.[1];
 if (!image || context.env.SDLC_PROOF_IMAGE !== image)
  throw new Error("approved runtime image mismatch");
 const repo = pr.base.repo.full_name;
 const { identity, commands, baselinePolicy } = await loadEnrollment(
  context,
  pr.base.sha,
  metadata.ticket,
  repo,
  image,
  readTrustedBase,
 );
 const entries = await (deps.trustedDiff ?? trustedDiff)(context, pr.base.sha, pr.head.sha);
 const anchor = await (deps.loadAnchor ?? loadAnchor)();
 const resolveReceipt =
  deps.resolveReceiptAt ??
  createReceiptResolver(
   {
    repo,
    head: pr.head.sha,
    token: context.env.GH_TOKEN || context.env.GITHUB_TOKEN || "",
    apiUrl: context.env.GITHUB_API_URL || "https://api.github.com",
   },
   { fetch: deps.fetcher, extractZipJson: deps.extractZipJson },
  );
 const input = {
  metadata,
  requirements: identity.requirements,
  repo,
  head: pr.head.sha,
  main: pr.base.sha,
  image,
  entries,
  baselinePolicy,
  enrollment: {
   base: identity.base,
   ticket: identity.ticket,
   snapshotDigest: identity.snapshotDigest,
   demoOnly: false,
  },
 };
 const adapters = {
  loadRecords: async (/** @type {string[]} */ urls) =>
   Promise.all(urls.map((url) => downloadRecord(url, repo))),
  verifyRecord: async (/** @type {any} */ record) => {
   const receiptAt = await resolveReceipt(record);
   return verifyRecord(record, {
    anchor,
    at: (deps.now ?? Date.now)(),
    ...(receiptAt !== undefined ? { receiptAt } : {}),
    repo,
    head: pr.head.sha,
    image,
   });
  },
  replay: async (/** @type {any} */ record) =>
   replayInSandbox(record, {
    cwd: context.cwd,
    env: context.env,
    image,
    head: pr.head.sha,
    commands,
   }),
  mainFailureEvidence: async (
   /** @type {any} */ proof,
   /** @type {any} */ authority,
  ) =>
   resolveMainFailure(proof, authority, { token: context.env.GH_TOKEN ?? "" }),
 };
 return { input, adapters };
}
/** Public digest helper for host provisioning, not signing material. @param {any} requirements */
export function snapshotDigest(requirements) {
 return `sha256:${createHash("sha256").update(canonical(requirements)).digest("hex")}`;
}
