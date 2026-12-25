// @ts-check
// Base-branch contract gate evaluator (activation v3).
// Delegates ALL ticket binding, trusted-base validation, contract loading,
// and record-to-contract binding to src/lib/contract-binding.js (single source of truth).
import { docsOnly } from "./proof-gate.js";
import { preworkMessage, scopeContract, TICKET } from "./proof-contract.js";
import {
  bindRecordsToContract,
  classifyEnrollment,
  loadApprovedContract,
  NOT_ENROLLED_SUMMARY,
  resolveTrustedTicket,
  verifyTrustedBase,
} from "./contract-binding.js";
import { contractAuthority, githubContractAPI, pages, readLinearContract } from "./contract-authority.js";
import { verifyContractPlannerTests, verifyPlannerTestsUnchanged } from "./plan-record.js";
import { checkNoLockedPaths } from "./contract-as-grant.js";

/** @param {{repo:string, ticket:string, prNumber:number, baseSha:string, headSha:string, files:any[], diffEntries?:any[], now?:number}} input
 * @param {{readLinear?:(ticket:string, token?:string)=>Promise<string>, authority?:(repo:string, opts?:any)=>Promise<any>, loadProofs?:(args:any)=>Promise<any[]>, verifyRecord?:(record:any, expected:any)=>Promise<{ok:boolean,message?:string}>, api?:(path:string)=>Promise<any>, planRecord?:any, verifyPlannerTestsUnchanged?:typeof verifyPlannerTestsUnchanged, testWorkflowText?:string}} [deps] */
export async function evaluateContractGate(input, deps = {}) {
  /** @type {Array<{name:string, status:string, message:string}>} */
  const checks = [];
  const add = (
    /** @type {string} */ name,
    /** @type {string} */ status,
    /** @type {string} */ message,
  ) => checks.push({ name, status, message });
  let loaded = /** @type {any} */ (null);
  const done = () => ({
    ok: !checks.some((check) => check.status === "fail"),
    exitCode: checks.some((check) => check.status === "fail") ? 1 : 0,
    checks,
    contractSummary: loaded
      ? {
          ticket: loaded.ticket,
          hash: loaded.hash,
          approvedAt: loaded.approvedAt,
          requirements: loaded.requirements,
          allowedFiles: loaded.allowedFiles,
          ...(loaded.contract?.["forbidden-files"]
            ? { forbiddenFiles: loaded.contract["forbidden-files"] }
            : {}),
          ...(loaded.contract?.plannerTests
            ? { plannerTests: loaded.contract.plannerTests }
            : {}),
        }
      : null,
  });

  const {
    repo,
    ticket,
    baseSha,
    headSha,
    files,
    diffEntries,
    now = Date.now(),
  } = input;
  if (!TICKET.test(ticket ?? "")) {
    add(
      "contract",
      "fail",
      `invalid ticket identifier (${preworkMessage(ticket || "JAM-xxx")})`,
    );
    return done();
  }
  if (!Array.isArray(files) || !files.length) {
    add(
      "contract",
      "fail",
      `trusted PR changed files unavailable or empty (${preworkMessage(ticket)})`,
    );
    return done();
  }

  // Docs-only exemption requires real Git modes (never fabricated from /pulls/{n}/files).
  if (
    Array.isArray(diffEntries) &&
    diffEntries.length > 0 &&
    docsOnly(diffEntries)
  ) {
    const msg = `docs-only: ${diffEntries.length} checked regular-file changes`;
    add("contract", "skip", msg);
    add("proofs-required", "skip", msg);
    add("scope", "skip", msg);
    return done();
  }

  try {
    if (!deps.readLinear) throw new Error("contract unavailable");
    loaded = await loadApprovedContract(
      { repo, ticket, trustedSha: baseSha, now },
      {
        readLinear: deps.readLinear,
        authority: deps.authority,
      },
    );
  } catch (error) {
    add(
      "contract",
      "fail",
      error instanceof Error ? error.message : preworkMessage(ticket),
    );
    return done();
  }

  add(
    "contract",
    "pass",
    `contract ${loaded.hash.slice(0, 8)}, approved by James at ${loaded.approvedAt}`,
  );

  // Planner-test immutability: verify before scope and proofs, fail closed.
  /** @type {string[]} */
  let verifiedPlannerTests = [];
  const plannerTests = loaded.contract?.plannerTests;
  const needsPlannerVerify =
    (Array.isArray(plannerTests) && plannerTests.length > 0) ||
    Boolean(deps.planRecord);
  if (needsPlannerVerify) {
    if (!deps.api && !deps.verifyPlannerTestsUnchanged) {
      add("planner-tests", "fail", "planner-tests verification API unavailable");
      return done();
    }
    let immutable;
    if (deps.verifyPlannerTestsUnchanged) {
      immutable = await deps.verifyPlannerTestsUnchanged({
        planRecord: deps.planRecord,
        headSha,
        files,
        api: /** @type {any} */ (deps.api),
        repo,
        contract: loaded.contract,
        testWorkflowText: deps.testWorkflowText,
      });
    } else if (deps.planRecord) {
      immutable = await verifyPlannerTestsUnchanged({
        planRecord: deps.planRecord,
        headSha,
        files,
        api: /** @type {any} */ (deps.api),
        repo,
        contract: loaded.contract,
        testWorkflowText: deps.testWorkflowText,
      });
    } else {
      immutable = await verifyContractPlannerTests({
        plannerTests,
        headSha,
        files,
        api: /** @type {any} */ (deps.api),
        repo,
        contract: loaded.contract,
        testWorkflowText: deps.testWorkflowText,
      });
    }
    if (!immutable.ok) {
      add(
        "planner-tests",
        "fail",
        immutable.reason || "planner test immutability verification failed",
      );
      return done();
    }
    verifiedPlannerTests = immutable.verifiedPlannerTests ?? [];
    add(
      "planner-tests",
      "pass",
      `${verifiedPlannerTests.length} planner test(s) verified unchanged`,
    );
  }

  // Defense in depth: opted-in contract-as-grant approvals must never touch locked paths.
  if (loaded.approval?.mergeGrant === true && Array.isArray(loaded.authority?.locked)) {
    const lockedRes = checkNoLockedPaths(files, loaded.authority.locked);
    if (!lockedRes.ok) {
      add("locked-paths", "fail", lockedRes.reason);
      return done();
    }
  }

  // Scope: PR changed files from GitHub API vs approved globs, forbidden-files, and planner tests.
  checks.push(scopeContract(loaded.contract, files, { verifiedPlannerTests }));

  // Proofs-required: delegate strictly to contract-binding.js.
  let records;
  try {
    if (!deps.loadProofs || !deps.verifyRecord)
      throw new Error("proof transport unavailable");
    records = await deps.loadProofs({
      repo,
      ticket,
      baseSha,
      headSha,
      contractHash: loaded.hash,
      requirements: loaded.requirements,
    });
    if (!Array.isArray(records)) throw new Error("invalid proof records");
  } catch {
    add("proofs-required", "fail", "proof records unavailable");
    return done();
  }

  const bound = await bindRecordsToContract(loaded, records, {
    headSha,
    verifyRecord: deps.verifyRecord,
  });
  checks.push(...bound.checks);
  return done();
}

/** Extract ticket ID strictly via shared resolveTrustedTicket().
 * @param {any} pr @param {{headCommitMessage?:string}} [options] */
export function extractPrTicket(pr, options) {
  const res = resolveTrustedTicket(pr, options);
  return res.ok ? res.ticket : "";
}

/** Production proof transport & verification adapters for the base-branch contract gate.
 * @param {string} prBody
 * @param {{token?:string, apiUrl?:string, fetcher?:typeof fetch, extractZipJson?:(zipBytes:Buffer)=>Promise<any>|any, resolveReceiptAt?:(record:any)=>Promise<number|undefined>, now?:()=>number, anchor?:()=>Promise<string>}} [options] */
export function productionContractProofAdapters(prBody, options = {}) {
  /** @type {Map<string, (record:any)=>Promise<number|undefined>>} */
  const resolvers = new Map();
  const getResolver = async (/** @type {string} */ repo, /** @type {string} */ head) => {
    if (options.resolveReceiptAt) return options.resolveReceiptAt;
    const key = `${repo}@${head}`;
    let resolver = resolvers.get(key);
    if (!resolver) {
      const { createReceiptResolver } = await import("./proof-receipt.js");
      resolver = createReceiptResolver(
        {
          repo,
          head,
          token: options.token ?? "",
          apiUrl: options.apiUrl ?? "https://api.github.com",
        },
        { fetch: options.fetcher, extractZipJson: options.extractZipJson },
      );
      resolvers.set(key, resolver);
    }
    return resolver;
  };
  return {
    loadProofs: async (/** @type {{repo:string}} */ { repo }) => {
      const { parseProofMetadata } = await import("./proof-gate.js");
      const { downloadRecord } = await import("./proof-transport.js");
      const { urls } = parseProofMetadata(prBody);
      if (!urls.length) throw new Error("no proof URLs in PR body");
      return Promise.all(urls.map((url) => downloadRecord(url, repo)));
    },
    verifyRecord: async (
      /** @type {any} */ record,
      /** @type {{repo:string, head:string}} */ expected,
    ) => {
      const { loadAnchor } = await import("./attest.js");
      const { verifyRecord } = await import("./proof-record.js");
      const anchor = await (options.anchor ?? loadAnchor)();
      const resolveReceipt = await getResolver(expected.repo, expected.head);
      const receiptAt = await resolveReceipt(record);
      return verifyRecord(record, {
        anchor,
        at: (options.now ?? Date.now)(),
        ...(receiptAt !== undefined ? { receiptAt } : {}),
        repo: expected.repo,
        head: expected.head,
      });
    },
  };
}

/** Production runner for the base-branch GitHub Actions job (pull_request_target style).
 * Uses LINEAR_READ_KEY from environment "proofs" and GH_TOKEN (read-only) for GitHub API.
 * Never checks out or executes PR head code.
 * @param {{env:NodeJS.ProcessEnv}} context
 * @param {{readFile?:typeof import('node:fs/promises').readFile, api?:any, fetcher?:typeof fetch, extractZipJson?:(zipBytes:Buffer)=>Promise<any>|any, resolveReceiptAt?:(record:any)=>Promise<number|undefined>, anchor?:()=>Promise<string>, readLinear?:any, loadProofs?:any, verifyRecord?:any, diffEntries?:any[], now?:number}} [deps] */
export async function runContractGate(context, deps = {}) {
  const { readFile } = await import("node:fs/promises");
  const reader = deps.readFile || readFile;
  const event = JSON.parse(
    await reader(context.env.GITHUB_EVENT_PATH || "", "utf8"),
  );
  const pr = event.pull_request;
  if (!pr || !Number.isSafeInteger(pr.number)) {
    return {
      ok: false,
      exitCode: 1,
      checks: [
        {
          name: "contract",
          status: "fail",
          message: "missing pull_request event payload",
        },
      ],
    };
  }
  if (!/^[a-f0-9]{40}$/.test(context.env.GITHUB_SHA ?? "")) {
    return {
      ok: false,
      exitCode: 1,
      checks: [
        {
          name: "contract",
          status: "fail",
          message: "GITHUB_SHA missing or not a 40-hex default-branch commit SHA",
        },
      ],
      contractSummary: null,
    };
  }
  const trustedSha = /** @type {string} */ (context.env.GITHUB_SHA);
  const baseCheck = verifyTrustedBase({
    baseRef: pr.base?.ref,
    defaultBranch: event.repository?.default_branch,
    baseSha: trustedSha,
  });
  if (!baseCheck.ok) {
    return {
      ok: false,
      exitCode: 1,
      checks: [{ name: "contract", status: "fail", message: baseCheck.reason }],
      contractSummary: null,
    };
  }
  const repo = pr.base?.repo?.full_name || context.env.GITHUB_REPOSITORY || "";
  const api = deps.api || githubContractAPI(context.env.GH_TOKEN || "", deps.fetcher);
  const live = await api(`/repos/${repo}/pulls/${pr.number}`);
  if (!/^[a-f0-9]{40}$/.test(live?.head?.sha ?? "")) {
    return {
      ok: false,
      exitCode: 1,
      checks: [{ name: "contract", status: "fail", message: "live PR head SHA invalid" }],
      contractSummary: null,
    };
  }
  if (pr.head?.sha && live.head.sha !== pr.head.sha) {
    return {
      ok: false,
      exitCode: 1,
      checks: [
        {
          name: "contract",
          status: "fail",
          message: `superseded: event head ${pr.head.sha} but live PR head moved to ${live.head.sha}`,
        },
      ],
      contractSummary: null,
    };
  }
  const enrollment = classifyEnrollment(live);
  if (!enrollment.enrolled) {
    return {
      ok: true,
      exitCode: 0,
      enrolled: false,
      summary: NOT_ENROLLED_SUMMARY,
      checks: [
        {
          name: "contract",
          status: "skip",
          message: NOT_ENROLLED_SUMMARY,
        },
      ],
      contractSummary: null,
    };
  }
  if (enrollment.isFork) {
    return {
      ok: false,
      exitCode: 1,
      enrolled: true,
      checks: [
        {
          name: "contract",
          status: "fail",
          message:
            enrollment.reason === "fork-sdlc-branch"
              ? "fork PR head branch cannot use sdlc/ prefix"
              : "fork PR authored by sdlc app is refused",
        },
      ],
      contractSummary: null,
    };
  }
  const files = await pages(api, `/repos/${repo}/pulls/${pr.number}/files`);
  // Fetch the HEAD commit message from GitHub API for Ticket: trailer verification.
  const headCommit = await api(`/repos/${repo}/commits/${live.head.sha}`);
  const headCommitMessage = headCommit?.commit?.message;
  const ticketRes = resolveTrustedTicket(live, { headCommitMessage });
  if (!ticketRes.ok) {
    return {
      ok: false,
      exitCode: 1,
      enrolled: true,
      checks: [{ name: "contract", status: "fail", message: ticketRes.reason }],
      contractSummary: null,
    };
  }
  let testWorkflowText = "";
  try {
    const wfPath = context.env.TEST_WORKFLOW_PATH || ".github/workflows/test.yml";
    testWorkflowText = await reader(wfPath, "utf8");
  } catch {
    testWorkflowText = "";
  }
  const adapters = productionContractProofAdapters(live.body || "", {
    token: context.env.GH_TOKEN || "",
    apiUrl: context.env.GITHUB_API_URL || "https://api.github.com",
    fetcher: deps.fetcher,
    extractZipJson: deps.extractZipJson,
    resolveReceiptAt: deps.resolveReceiptAt,
    now: deps.now !== undefined ? () => deps.now : undefined,
    anchor: deps.anchor,
  });
  const evaluated = await evaluateContractGate(
    {
      repo,
      ticket: ticketRes.ticket,
      prNumber: live.number,
      baseSha: trustedSha,
      headSha: live.head.sha,
      files,
      diffEntries: deps.diffEntries,
      now: deps.now,
    },
    {
      readLinear:
        deps.readLinear ||
        ((id) => readLinearContract(id, context.env.LINEAR_READ_KEY || "", deps.fetcher)),
      authority: (r, opts) => contractAuthority(r, { ...opts, api }),
      loadProofs: deps.loadProofs || adapters.loadProofs,
      verifyRecord: deps.verifyRecord || adapters.verifyRecord,
      api,
      testWorkflowText,
    },
  );
  return { ...evaluated, enrolled: true };
}
