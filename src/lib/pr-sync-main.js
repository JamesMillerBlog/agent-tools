// @ts-check
import { readFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { ALLOWED_REPOS } from "./grant.js";
import { failure, success } from "./json.js";
import { parseContract } from "./proof-contract.js";
import { checkBody } from "./pr-body.js";
import {
  TICKET_BRANCH_RE,
  resolveTrustedTicket,
} from "./contract-binding.js";
import { machineAttachment, verifyRecord } from "./proof-record.js";
import { loadAnchor } from "./attest.js";

export const BOT_NAME = "agent-sdlc-tools[bot]";
export const BOT_EMAIL = "agent-sdlc-tools[bot]@users.noreply.github.com";
export const PROOF_CONTEXT_PATH = "/run/sdlc/proof-context.json";
export const DEFAULT_MAX_RETRIES = 2;
export const MAX_RETRIES_CAP = 3;

const HEX40 = /^[0-9a-f]{40}$/;

/**
 * Check if `origin/<baseRef>` is an ancestor of HEAD.
 * @param {(args:string[],ctx:import('../cli.js').CommandContext)=>Promise<string>} runGit
 * @param {string} baseRef
 * @param {import('../cli.js').CommandContext} ctx
 */
async function isUpToDate(runGit, baseRef, ctx) {
  try {
    await runGit(["merge-base", "--is-ancestor", `origin/${baseRef}`, "HEAD"], ctx);
    return true;
  } catch {
    return false;
  }
}

/**
 * Default in-process proof runner invoking `src/commands/proof.js`.
 * @param {{req:any, head:string, repo:string, ticket:string, contractHash:string, ctx:import('../cli.js').CommandContext}} args
 */
async function defaultRunProof({ req, head, ctx }) {
  const { run: proofRun } = await import("../commands/proof.js");
  const argv = Array.isArray(req?.check) ? req.check : [];
  if (!argv.length) return { ok: false, message: `Requirement ${req?.id ?? "unknown"} has no check argv` };
  const res = await proofRun(
    [
      "run",
      "--req", req.id,
      "--claim", req.claim ?? req.id,
      "--evidence", `Synced head ${head.slice(0, 7)}`,
      "--why", "Re-ran contract requirement check after merging origin/main",
      "--not-covered", "External network checks outside contract command",
      "--", ...argv,
    ],
    ctx,
  );
  if (res.exitCode !== 0) {
    return { ok: false, message: res.errors?.join("; ") || `proof ${req.id} failed` };
  }
  const path = res.data?.path ?? res.data?.recordPath ?? null;
  return { ok: true, path };
}

/**
 * Execute `sdlc pr sync-main <number> --contract <path>`.
 * Merges `origin/<baseRef>` into the PR branch inside the attested workspace container
 * as `agent-sdlc-tools[bot]` with a single `Ticket: JAM-n` trailer, re-runs all contract
 * requirement proofs, refreshes container attestation, pushes non-force, uploads proofs,
 * and updates the PR body while preserving human prose.
 *
 * @param {{
 *   api: ReturnType<import('./github.js').createGitHub>,
 *   repo: { owner: string, name: string, repo: string },
 *   options: { number: number, contract: string, base: string, lease: string, maxRetries: number, dryRun: boolean },
 *   ctx: import('../cli.js').CommandContext,
 *   runGit: (args:string[],ctx:import('../cli.js').CommandContext)=>Promise<string>,
 *   readAttest: (path:string,encoding:'utf8')=>Promise<string>,
 *   privacy: (ctx:import('../cli.js').CommandContext, input:any)=>Promise<void>,
 *   renderBody: Function,
 *   uploadProofs: Function,
 *   validateTicketConventions: Function,
 *   attestationBlock: (repo:string, head:string, read:any)=>Promise<string>,
 *   buildAttestation?: (repo:string, head:string)=>Promise<string|null>,
 *   runProof?: (args:{req:any, head:string, repo:string, ticket:string, contractHash:string, ctx:import('../cli.js').CommandContext})=>Promise<{ok:boolean, path?:string|null, message?:string}>,
 *   now?: ()=>number,
 * }} deps
 */
export async function runSyncMain({
  api,
  repo,
  options,
  ctx,
  runGit,
  readAttest,
  privacy,
  renderBody,
  uploadProofs,
  validateTicketConventions,
  attestationBlock,
  buildAttestation,
  runProof = defaultRunProof,
  now = Date.now,
}) {
  if (!ALLOWED_REPOS.includes(repo.repo)) {
    return failure(
      `sync-main is limited to ${ALLOWED_REPOS.join(" and ")}`,
      2,
    );
  }

  const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
  if (!Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > MAX_RETRIES_CAP) {
    return failure(`--max-retries must be an integer between 0 and ${MAX_RETRIES_CAP}`, 2);
  }

  const pr = await api.request("GET", `/repos/${repo.repo}/pulls/${options.number}`);
  if (pr?.state !== "open") {
    return failure("PR is not open", 1, { number: options.number });
  }
  if (pr?.draft) {
    return failure("PR is a draft; sync-main requires a non-draft PR", 1, { number: options.number });
  }
  const headRepo = pr?.head?.repo?.full_name;
  const baseRepo = pr?.base?.repo?.full_name;
  if (!headRepo || !baseRepo || headRepo !== repo.repo || baseRepo !== repo.repo) {
    return failure("Fork PRs are not eligible for sync-main", 1, { number: options.number });
  }

  const expectedHead = String(pr?.head?.sha ?? "");
  if (!HEX40.test(expectedHead)) {
    return failure("Incomplete PR head SHA response", 1, { number: options.number });
  }
  if (options.lease && options.lease !== expectedHead) {
    return failure(
      `Lease ${options.lease.slice(0, 7)} does not match PR head ${expectedHead.slice(0, 7)}`,
      1,
      { number: options.number, status: "RACE", prevHead: expectedHead },
    );
  }

  const branch = String(pr?.head?.ref ?? "");
  const branchMatch = TICKET_BRANCH_RE.exec(branch);
  if (!branchMatch) {
    return failure(`PR branch '${branch}' must match sdlc/<TICKET>/<slug>`, 1, { number: options.number });
  }
  const ticket = branchMatch[1];
  const baseRef = options.base || String(pr?.base?.ref || "main");

  let contractMd;
  try {
    contractMd = await readFile(resolve(ctx.cwd, options.contract), "utf8");
  } catch {
    return failure(`Cannot read contract file: ${options.contract}`, 1, { number: options.number });
  }
  let parsed;
  try {
    parsed = parseContract(ticket, contractMd);
  } catch (err) {
    return failure(
      `Invalid contract: ${err instanceof Error ? err.message : String(err)}`,
      1,
      { number: options.number },
    );
  }

  // Cross-check container proof-context.json contract hash when present.
  try {
    const rawCtx = await readAttest(PROOF_CONTEXT_PATH, "utf8");
    const proofContext = JSON.parse(rawCtx);
    const expectedHash = proofContext?.contract?.hash;
    if (typeof expectedHash === "string" && expectedHash !== parsed.hash) {
      return failure(
        `Contract hash mismatch vs ${PROOF_CONTEXT_PATH}: parsed=${parsed.hash.slice(0, 12)}, context=${expectedHash.slice(0, 12)}`,
        1,
        { number: options.number },
      );
    }
    const expectedTicket = proofContext?.contract?.ticket;
    if (typeof expectedTicket === "string" && expectedTicket !== ticket) {
      return failure(
        `Contract ticket mismatch vs ${PROOF_CONTEXT_PATH}: branch=${ticket}, context=${expectedTicket}`,
        1,
        { number: options.number },
      );
    }
  } catch (err) {
    if (!err || typeof err !== "object" || !("code" in err) || err.code !== "ENOENT") {
      return failure(`Cannot validate ${PROOF_CONTEXT_PATH}`, 1, { number: options.number });
    }
  }

  const getAttestation = buildAttestation ?? ((r, h) => attestationBlock(r, h, readAttest));
  const preAttest = await getAttestation(repo.repo, expectedHead);
  if (!preAttest) {
    return failure(
      "No container attestation key or certificate; run inside an sdlc recipe container",
      1,
      { number: options.number },
    );
  }

  // Fetch base and PR branch, verifying remote head has not raced.
  await runGit(["fetch", "origin", baseRef], ctx);
  await runGit(["fetch", "origin", branch], ctx);
  const fetchedBranchHead = (await runGit(["rev-parse", "FETCH_HEAD"], ctx)).trim();
  if (fetchedBranchHead !== expectedHead) {
    return failure(
      `Concurrent remote head change detected (expected ${expectedHead.slice(0, 7)}, got ${fetchedBranchHead.slice(0, 7)})`,
      1,
      { number: options.number, status: "RACE", prevHead: expectedHead },
    );
  }

  await runGit(["checkout", "-B", branch, expectedHead], ctx);

  // Idempotent no-op when origin/<baseRef> is already an ancestor of HEAD.
  if (await isUpToDate(runGit, baseRef, ctx)) {
    return success({
      number: options.number,
      status: "UP_TO_DATE",
      updated: false,
      prevHead: expectedHead,
      head: expectedHead,
      attested: false,
    });
  }

  const reqs = parsed.contract.requirements ?? [];
  const reqIds = reqs.map((r) => r.id);

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (attempt > 0) {
      await runGit(["fetch", "origin", baseRef], ctx);
      await runGit(["reset", "--hard", expectedHead], ctx);
    }

    const mergeMsg = `Merge ${baseRef} into ${branch}\n\nTicket: ${ticket}\n`;
    try {
      await runGit(
        [
          "-c", `user.name=${BOT_NAME}`,
          "-c", `user.email=${BOT_EMAIL}`,
          "merge", "--no-ff", "-m", mergeMsg, `origin/${baseRef}`,
        ],
        ctx,
      );
    } catch {
      try { await runGit(["merge", "--abort"], ctx); } catch { /* best effort */ }
      return failure(
        `Merge conflict while merging origin/${baseRef} into ${branch}; aborted cleanly`,
        1,
        { number: options.number, status: "CONFLICT", prevHead: expectedHead },
      );
    }

    const newHead = (await runGit(["rev-parse", "HEAD"], ctx)).trim();
    const newMsg = await runGit(["log", "-1", "--format=%B"], ctx);
    const conv = validateTicketConventions(ticket, branch, newMsg);
    if (!conv.ok) {
      return failure(conv.reason ?? "Ticket convention check failed on merge commit", 1, {
        number: options.number,
        prevHead: expectedHead,
        head: newHead,
      });
    }

    /** @type {{name:string, content:Buffer, record?:any}[]} */
    const proofs = [];
    for (const req of reqs) {
      const pRes = await runProof({
        req,
        head: newHead,
        repo: repo.repo,
        ticket,
        contractHash: parsed.hash,
        ctx,
      });
      if (!pRes?.ok) {
        return failure(
          `Proof failed for ${req.id}: ${pRes?.message ?? "unknown failure"}`,
          1,
          { number: options.number, status: "PROOF_FAILED", prevHead: expectedHead, head: newHead },
        );
      }
      if (pRes.path) {
        const name = basename(pRes.path);
        const content = await readFile(pRes.path);
        let record;
        if (name.endsWith(".json")) {
          record = machineAttachment(content);
          if (record) {
            const verdict = verifyRecord(record, {
              anchor: await loadAnchor(),
              at: now(),
              repo: repo.repo,
              head: newHead,
            });
            if (!verdict.ok) {
              return failure(`Machine proof verification failed for ${req.id}`, 1, {
                number: options.number,
                status: "PROOF_FAILED",
                prevHead: expectedHead,
                head: newHead,
              });
            }
          }
        }
        proofs.push({ name, content, ...(record ? { record } : {}) });
      }
    }

    // Pre-push freshness check: if origin/<baseRef> moved during proof runs, retry locally.
    await runGit(["fetch", "origin", baseRef], ctx);
    if (!(await isUpToDate(runGit, baseRef, ctx))) {
      if (attempt < maxRetries) continue;
      return failure(
        `Retry limit exhausted (${maxRetries}) because origin/${baseRef} kept advancing during proof runs`,
        1,
        {
          number: options.number,
          status: "RETRY_EXHAUSTED",
          prevHead: expectedHead,
          attempts: attempt + 1,
        },
      );
    }

    if (options.dryRun) {
      return success({
        number: options.number,
        status: "DRY_RUN",
        updated: false,
        prevHead: expectedHead,
        head: newHead,
        attested: false,
        attempts: attempt + 1,
      });
    }

    const attestation = await getAttestation(repo.repo, newHead);
    if (!attestation) {
      return failure(
        "No container attestation key or certificate; run inside an sdlc recipe container",
        1,
        { number: options.number, prevHead: expectedHead, head: newHead },
      );
    }

    const previewBody = renderBody(
      typeof pr.body === "string" ? pr.body : "",
      ticket,
      reqIds,
      [],
      attestation,
    );
    await privacy(ctx, { body: previewBody, proofs, revs: [`origin/${baseRef}..HEAD`] });

    // Non-force fast-forward push only.
    try {
      await runGit(["push", "--", "origin", `HEAD:refs/heads/${branch}`], ctx);
    } catch {
      return failure(
        "Push rejected (non-fast-forward concurrent update); aborting without force-push",
        1,
        { number: options.number, status: "RACE", prevHead: expectedHead, head: newHead },
      );
    }

    const links = await uploadProofs(api, repo.repo, options.number, proofs);
    const records = proofs.flatMap((proof, index) =>
      proof.record
        ? [{ ...proof.record, url: links[index], signatureVerified: true }]
        : [],
    );
    const filled = renderBody(
      typeof pr.body === "string" ? pr.body : "",
      ticket,
      reqIds,
      links,
      attestation,
      {},
      records.length ? { records } : {},
    );
    const verdict = checkBody(filled);
    if (!verdict.ok) {
      return failure(`PR body would fail the gate: ${verdict.problems.join("; ")}`, 1, {
        number: options.number,
        prevHead: expectedHead,
        head: newHead,
      });
    }
    const ticketCheck = resolveTrustedTicket(
      { body: filled, head: { ref: branch } },
      { headCommitMessage: newMsg },
    );
    if (!ticketCheck.ok) {
      return failure(ticketCheck.reason, 1, {
        number: options.number,
        prevHead: expectedHead,
        head: newHead,
      });
    }
    await privacy(ctx, { body: filled });
    await api.request("PATCH", `/repos/${repo.repo}/pulls/${options.number}`, {
      body: filled,
    });

    return success({
      number: options.number,
      status: "UPDATED",
      updated: true,
      prevHead: expectedHead,
      head: newHead,
      attested: true,
      proofs: links,
      attempts: attempt + 1,
    });
  }

  return failure(`Retry limit exhausted (${maxRetries})`, 1, {
    number: options.number,
    status: "RETRY_EXHAUSTED",
    prevHead: expectedHead,
  });
}
