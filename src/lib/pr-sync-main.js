// @ts-check
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { ALLOWED_REPOS } from "./grant.js";
import { failure, success } from "./json.js";
import { parseContract } from "./proof-contract.js";
import { checkBody } from "./pr-body.js";
import {
  TICKET_BRANCH_RE,
  resolveTrustedTicket,
} from "./contract-binding.js";
import { machineAttachment, verifyRecord } from "./proof-record.js";
import { safeSourcePath } from "./proof-layout.js";
import { loadAnchor } from "./attest.js";

export const BOT_NAME = "agent-sdlc-tools[bot]";
export const BOT_EMAIL = "agent-sdlc-tools[bot]@users.noreply.github.com";
export const PROOF_CONTEXT_PATH = "/run/sdlc/proof-context.json";
export const DEFAULT_MAX_RETRIES = 2;
export const MAX_RETRIES_CAP = 3;

const HEX40 = /^[0-9a-f]{40}$/;

/**
 * Check if `origin/<baseRef>` is an ancestor of `target` (defaults to `HEAD`).
 * @param {(args:string[],ctx:import('../cli.js').CommandContext)=>Promise<string>} runGit
 * @param {string} baseRef
 * @param {import('../cli.js').CommandContext} ctx
 * @param {string} [target="HEAD"]
 */
async function isUpToDate(runGit, baseRef, ctx, target = "HEAD") {
  try {
    await runGit(["merge-base", "--is-ancestor", `origin/${baseRef}`, target], ctx);
    return true;
  } catch {
    return false;
  }
}

/**
 * Build a deterministic temp-file path for tracking interrupted sync-main publication.
 * @param {string} repoName
 * @param {number} prNumber
 */
function pendingStatePath(repoName, prNumber) {
  const key = createHash("sha256").update(`${repoName}#${prNumber}`).digest("hex");
  return join(tmpdir(), "sdlc-sync-main-pending", `${key}.json`);
}

/** @param {string} filePath */
async function readPendingState(filePath) {
  try {
    return JSON.parse(await readFile(filePath, "utf8"));
  } catch (err) {
    if (err && typeof err === "object" && "code" in err && err.code === "ENOENT") return null;
    return null;
  }
}

/** @param {string} filePath @param {any} state */
async function writePendingState(filePath, state) {
  await mkdir(dirname(filePath), { recursive: true, mode: 0o700 });
  await writeFile(filePath, JSON.stringify(state), { encoding: "utf8", mode: 0o600 });
}

/** @param {string} filePath */
async function clearPendingState(filePath) {
  try {
    await rm(filePath, { force: true });
  } catch {
    /* best effort */
  }
}

/**
 * Resolve valid repo-relative `--source` references (`path#Lstart-Lend`) for `defaultRunProof`.
 * Checks `req.check` arguments first, then planner tests, literal `allowed-files`, and `contractPath`.
 * @param {{ req: any, contract?: any, contractPath?: string, cwd: string }} args
 * @returns {Promise<string[]>}
 */
async function resolveProofSources({ req, contract, contractPath, cwd }) {
  /** @type {string[]} */
  const candidates = [];
  const addCandidate = (/** @type {unknown} */ raw) => {
    if (typeof raw !== "string") return;
    const normalized = raw.replace(/^\.\//, "");
    if (!normalized || normalized.startsWith("-") || !safeSourcePath(normalized)) return;
    if (!candidates.includes(normalized)) candidates.push(normalized);
  };

  if (Array.isArray(req?.check)) {
    for (const arg of req.check) addCandidate(arg);
  }
  if (Array.isArray(contract?.plannerTests)) {
    for (const pt of contract.plannerTests) addCandidate(pt?.path);
  }
  if (Array.isArray(contract?.["allowed-files"])) {
    for (const glob of contract["allowed-files"]) {
      if (typeof glob === "string" && !/[*?[\]{}]/.test(glob)) addCandidate(glob);
    }
  }
  if (typeof contractPath === "string" && contractPath) {
    const rel = relative(cwd, resolve(cwd, contractPath)).replace(/\\/g, "/");
    if (rel && !rel.startsWith("..")) addCandidate(rel);
  }

  /** @type {string[]} */
  const sources = [];
  for (const rel of candidates) {
    if (sources.length >= 8) break;
    try {
      const content = await readFile(resolve(cwd, rel), "utf8");
      if (content.length > 0) sources.push(`${rel}#L1-L1`);
    } catch {
      /* not a readable file in cwd */
    }
  }
  return sources;
}

/**
 * Default in-process proof runner invoking `src/commands/proof.js`.
 * @param {{req:any, head:string, repo:string, ticket:string, contractHash:string, contract?:any, contractPath?:string, ctx:import('../cli.js').CommandContext}} args
 */
async function defaultRunProof({ req, head, contract, contractPath, ctx }) {
  const { run: proofRun } = await import("../commands/proof.js");
  const argv = Array.isArray(req?.check) ? req.check : [];
  if (!argv.length) return { ok: false, message: `Requirement ${req?.id ?? "unknown"} has no check argv` };
  const sources = await resolveProofSources({ req, contract, contractPath, cwd: ctx.cwd });
  if (!sources.length) {
    return { ok: false, message: `Cannot determine valid --source reference for ${req?.id ?? "unknown"}` };
  }
  const sourceArgs = sources.flatMap((spec) => ["--source", spec]);
  const res = await proofRun(
    [
      "run",
      "--req", req.id,
      "--claim", req.claim ?? req.id,
      "--evidence", `Synced head ${head.slice(0, 7)}`,
      "--why", "Re-ran contract requirement check after merging origin/main",
      "--not-covered", "External network checks outside contract command",
      ...sourceArgs,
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
 *   runProof?: (args:{req:any, head:string, repo:string, ticket:string, contractHash:string, contract?:any, contractPath?:string, ctx:import('../cli.js').CommandContext})=>Promise<{ok:boolean, path?:string|null, message?:string}>,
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

  // Refuse to reset if the working tree has tracked edits or the local branch has unpublished commits.
  const dirtyStatus = (await runGit(["status", "--porcelain", "--untracked-files=no"], ctx)).trim();
  if (dirtyStatus) {
    return failure(
      `Refusing to reset branch '${branch}': working tree has uncommitted tracked changes. Commit, stash, or discard your changes (git status) and re-run sdlc pr sync-main.`,
      1,
      { number: options.number, status: "DIRTY_WORKTREE", prevHead: expectedHead },
    );
  }
  let localBranchHead = "";
  try {
    localBranchHead = (
      await runGit(["for-each-ref", "--format=%(objectname)", `refs/heads/${branch}`], ctx)
    ).trim();
  } catch {
    localBranchHead = "";
  }
  if (HEX40.test(localBranchHead) && localBranchHead !== expectedHead) {
    let localIsPublished = false;
    try {
      await runGit(["merge-base", "--is-ancestor", localBranchHead, expectedHead], ctx);
      localIsPublished = true;
    } catch {
      localIsPublished = false;
    }
    if (!localIsPublished) {
      return failure(
        `Refusing to reset local branch '${branch}' from ${localBranchHead.slice(0, 7)} to ${expectedHead.slice(0, 7)}: local branch has unpublished commits. Push, rebase, or save them (git branch backup/${ticket} ${branch}) and re-run sdlc pr sync-main.`,
        1,
        { number: options.number, status: "LOCAL_AHEAD", prevHead: expectedHead },
      );
    }
  }

  await runGit(["checkout", "-B", branch, expectedHead], ctx);

  const reqs = parsed.contract.requirements ?? [];
  const reqIds = reqs.map((r) => r.id);
  const statePath = pendingStatePath(repo.repo, options.number);

  /**
   * Restore the branch to `expectedHead` only if HEAD is still the command-owned merge commit
   * and the working tree/index has no uncommitted tracked changes.
   * Preserves any commit or tracked edit created externally during proof execution.
   * @param {string} targetHead
   * @param {string} commandHead
   * @returns {Promise<boolean>}
   */
  async function restoreCommandMerge(targetHead, commandHead) {
    try {
      const currentHead = (await runGit(["rev-parse", "HEAD"], ctx)).trim();
      if (currentHead !== commandHead) return false;
      const dirty = (await runGit(["status", "--porcelain", "--untracked-files=no"], ctx)).trim();
      if (dirty) return false;
      await runGit(["reset", "--keep", targetHead], ctx);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Publish proofs and update the PR body/attestation for a pushed head.
   * Persists links before PATCH so retries after a PATCH failure do not re-upload proofs.
   * @param {{ newHead: string, prevHead: string, newMsg: string, proofs: {name:string, content:Buffer, record?:any}[], existingLinks?: string[] | null, attemptCount?: number, resumed?: boolean }} pub
   */
  async function publishPushedHead({ newHead, prevHead, newMsg, proofs, existingLinks = null, attemptCount = 1, resumed = false }) {
    const attestation = await getAttestation(repo.repo, newHead);
    if (!attestation) {
      return failure(
        "No container attestation key or certificate; run inside an sdlc recipe container",
        1,
        { number: options.number, prevHead, head: newHead },
      );
    }
    let links = existingLinks;
    if (!Array.isArray(links)) {
      links = await uploadProofs(api, repo.repo, options.number, proofs);
      await writePendingState(statePath, {
        repo: repo.repo,
        number: options.number,
        head: newHead,
        prevHead,
        branch,
        ticket,
        commitMsg: newMsg,
        proofs: proofs.map((p) => ({
          name: p.name,
          contentBase64: p.content.toString("base64"),
          ...(p.record ? { record: p.record } : {}),
        })),
        links,
      });
    }
    // Refetch the PR immediately before rendering/PATCH so concurrent human body edits
    // are preserved and we refuse to publish if the PR head moved away from newHead.
    const latestPr = await api.request("GET", `/repos/${repo.repo}/pulls/${options.number}`);
    const latestHead = String(latestPr?.head?.sha ?? "");
    if (!HEX40.test(latestHead) || latestHead !== newHead) {
      return failure(
        `PR head changed before publication (expected ${newHead.slice(0, 7)}, got ${latestHead ? latestHead.slice(0, 7) : "unknown"})`,
        1,
        { number: options.number, status: "RACE", prevHead, head: newHead },
      );
    }
    const latestBody = typeof latestPr?.body === "string" ? latestPr.body : "";
    const records = proofs.flatMap((proof, index) =>
      proof.record
        ? [{ ...proof.record, url: links[index], signatureVerified: true }]
        : [],
    );
    const filled = renderBody(
      latestBody,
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
        prevHead,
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
        prevHead,
        head: newHead,
      });
    }
    await privacy(ctx, { body: filled });
    await api.request("PATCH", `/repos/${repo.repo}/pulls/${options.number}`, {
      body: filled,
    });
    await clearPendingState(statePath);

    return success({
      number: options.number,
      status: "UPDATED",
      updated: true,
      prevHead,
      head: newHead,
      attested: true,
      proofs: links,
      ...(resumed ? { resumed: true } : { attempts: attemptCount }),
    });
  }

  // Idempotent no-op when origin/<baseRef> is already an ancestor of HEAD,
  // unless an earlier sync pushed this head and failed before completing publication.
  if (await isUpToDate(runGit, baseRef, ctx)) {
    const pending = await readPendingState(statePath);
    if (
      pending &&
      pending.repo === repo.repo &&
      pending.number === options.number &&
      pending.head === expectedHead &&
      Array.isArray(pending.proofs)
    ) {
      if (options.dryRun) {
        return success({
          number: options.number,
          status: "DRY_RUN",
          updated: false,
          prevHead: pending.prevHead ?? expectedHead,
          head: expectedHead,
          attested: false,
          resumed: true,
        });
      }
      const savedProofs = pending.proofs.map((/** @type {any} */ p) => ({
        name: String(p.name),
        content: Buffer.from(String(p.contentBase64 ?? ""), "base64"),
        ...(p.record ? { record: p.record } : {}),
      }));
      const savedMsg =
        typeof pending.commitMsg === "string"
          ? pending.commitMsg
          : await runGit(["log", "-1", "--format=%B"], ctx);
      return publishPushedHead({
        newHead: expectedHead,
        prevHead: typeof pending.prevHead === "string" ? pending.prevHead : expectedHead,
        newMsg: savedMsg,
        proofs: savedProofs,
        existingLinks: Array.isArray(pending.links) ? pending.links : null,
        resumed: true,
      });
    }
    return success({
      number: options.number,
      status: "UP_TO_DATE",
      updated: false,
      prevHead: expectedHead,
      head: expectedHead,
      attested: false,
    });
  }

  let lastCommandHead = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (attempt > 0) {
      await runGit(["fetch", "origin", baseRef], ctx);
      const retryHead = (await runGit(["rev-parse", "HEAD"], ctx)).trim();
      if (retryHead !== lastCommandHead) {
        return failure(
          `HEAD changed before retry (expected ${lastCommandHead ? lastCommandHead.slice(0, 7) : "unknown"}, got ${retryHead.slice(0, 7)}); refusing to reset`,
          1,
          { number: options.number, status: "HEAD_DRIFT", prevHead: expectedHead, head: lastCommandHead ?? undefined },
        );
      }
      const retryDirty = (await runGit(["status", "--porcelain", "--untracked-files=no"], ctx)).trim();
      if (retryDirty) {
        return failure(
          "Working tree has uncommitted tracked changes before retry; refusing to reset",
          1,
          { number: options.number, status: "DIRTY_WORKTREE", prevHead: expectedHead, head: lastCommandHead ?? undefined },
        );
      }
      const restored = await restoreCommandMerge(expectedHead, lastCommandHead);
      if (!restored) {
        return failure(
          `Could not restore checkout from ${lastCommandHead.slice(0, 7)} before retry without overwriting local changes`,
          1,
          { number: options.number, status: "DIRTY_WORKTREE", prevHead: expectedHead, head: lastCommandHead ?? undefined },
        );
      }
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
    lastCommandHead = newHead;
    let newMsg;
    /** @type {{name:string, content:Buffer, record?:any}[]} */
    const proofs = [];
    try {
      newMsg = await runGit(["log", "-1", "--format=%B"], ctx);
      const conv = validateTicketConventions(ticket, branch, newMsg);
      if (!conv.ok) {
        await restoreCommandMerge(expectedHead, newHead);
        return failure(conv.reason ?? "Ticket convention check failed on merge commit", 1, {
          number: options.number,
          prevHead: expectedHead,
          head: newHead,
        });
      }

      for (const req of reqs) {
        const pRes = await runProof({
          req,
          head: newHead,
          repo: repo.repo,
          ticket,
          contractHash: parsed.hash,
          contract: parsed.contract,
          contractPath: options.contract,
          ctx,
        });
        if (!pRes?.ok) {
          const restored = await restoreCommandMerge(expectedHead, newHead);
          const note = restored
            ? ""
            : `; left checkout at ${newHead.slice(0, 7)} to preserve local changes (inspect git status and reset manually when safe)`;
          return failure(
            `Proof failed for ${req.id}: ${pRes?.message ?? "unknown failure"}${note}`,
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
                const restored = await restoreCommandMerge(expectedHead, newHead);
                const note = restored
                  ? ""
                  : `; left checkout at ${newHead.slice(0, 7)} to preserve local changes (inspect git status and reset manually when safe)`;
                return failure(`Machine proof verification failed for ${req.id}${note}`, 1, {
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

      // Verify proofs did not move HEAD or leave tracked changes behind.
      const postProofHead = (await runGit(["rev-parse", "HEAD"], ctx)).trim();
      if (postProofHead !== newHead) {
        return failure(
          `HEAD changed during proof run (expected ${newHead.slice(0, 7)}, got ${postProofHead.slice(0, 7)}); refusing to push unproven commit`,
          1,
          { number: options.number, status: "HEAD_DRIFT", prevHead: expectedHead, head: newHead },
        );
      }
      const postProofDirty = (await runGit(["status", "--porcelain", "--untracked-files=no"], ctx)).trim();
      if (postProofDirty) {
        return failure(
          "Working tree has uncommitted tracked changes after proof run; refusing to push",
          1,
          { number: options.number, status: "DIRTY_WORKTREE", prevHead: expectedHead, head: newHead },
        );
      }

      // Pre-push freshness check: verify HEAD is still newHead and origin/<baseRef> is an ancestor of newHead.
      await runGit(["fetch", "origin", baseRef], ctx);
      const prePushHead = (await runGit(["rev-parse", "HEAD"], ctx)).trim();
      if (prePushHead !== newHead) {
        return failure(
          `HEAD changed before push (expected ${newHead.slice(0, 7)}, got ${prePushHead.slice(0, 7)}); refusing to push unproven commit`,
          1,
          { number: options.number, status: "HEAD_DRIFT", prevHead: expectedHead, head: newHead },
        );
      }
      if (!(await isUpToDate(runGit, baseRef, ctx, newHead))) {
        if (attempt < maxRetries) continue;
        await restoreCommandMerge(expectedHead, newHead);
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
        await restoreCommandMerge(expectedHead, newHead);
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
        await restoreCommandMerge(expectedHead, newHead);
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
      await privacy(ctx, { body: previewBody, proofs, revs: [`origin/${baseRef}..${newHead}`] });

      // Persist pending publication state before pushing so retries can resume if upload/PATCH fails.
      await writePendingState(statePath, {
        repo: repo.repo,
        number: options.number,
        head: newHead,
        prevHead: expectedHead,
        branch,
        ticket,
        commitMsg: newMsg,
        proofs: proofs.map((p) => ({
          name: p.name,
          contentBase64: p.content.toString("base64"),
          ...(p.record ? { record: p.record } : {}),
        })),
        links: null,
      });
    } catch (err) {
      await restoreCommandMerge(expectedHead, newHead);
      throw err;
    }

    // Non-force fast-forward push of the exact proven commit only.
    try {
      await runGit(["push", "--", "origin", `${newHead}:refs/heads/${branch}`], ctx);
    } catch {
      // Reconcile remote head before clearing pending publication state:
      // a push invocation error does not prove the remote rejected the push.
      let reconciledHead = "";
      try {
        await runGit(["fetch", "origin", branch], ctx);
        reconciledHead = (await runGit(["rev-parse", "FETCH_HEAD"], ctx)).trim();
      } catch {
        reconciledHead = "";
      }
      if (reconciledHead === newHead) {
        return publishPushedHead({
          newHead,
          prevHead: expectedHead,
          newMsg,
          proofs,
          attemptCount: attempt + 1,
        });
      }
      if (HEX40.test(reconciledHead) && reconciledHead !== newHead) {
        await clearPendingState(statePath);
        await restoreCommandMerge(expectedHead, newHead);
      }
      return failure(
        "Push rejected (non-fast-forward concurrent update); aborting without force-push",
        1,
        { number: options.number, status: "RACE", prevHead: expectedHead, head: newHead },
      );
    }

    return publishPushedHead({
      newHead,
      prevHead: expectedHead,
      newMsg,
      proofs,
      attemptCount: attempt + 1,
    });
  }

  return failure(`Retry limit exhausted (${maxRetries})`, 1, {
    number: options.number,
    status: "RETRY_EXHAUSTED",
    prevHead: expectedHead,
  });
}
