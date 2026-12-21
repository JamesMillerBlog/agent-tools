// @ts-check
// Base-branch contract gate evaluator (activation v3).
// Never checks out or executes PR head code. Reads the ticket from Linear using the
// read-only key in environment "proofs", recomputes the canonical contract hash, verifies
// the passkey-signed contract grant from the trusted ledger issue, then enforces
// proofs-required (every contract REQ has a passing signed proof bound to ticket+hash)
// and scope (PR changed files from GitHub API match approved allowed-files globs).
// Docs-only exemption is unchanged. Fail closed on everything else.
import { docsOnly } from "./proof-gate.js";
import { parseContract, preworkMessage, scopeContract, TICKET } from "./proof-contract.js";
import { approvedContract } from "./contract-grant.js";
import { contractAuthority, githubContractAPI, pages, readLinearContract } from "./contract-authority.js";

/** Map GitHub API PR file entries to docsOnly() raw diff shape.
 * @param {any[]} files */
function toDocsEntries(files) {
  /** @type {Record<string, string>} */
  const map = { added: "A", modified: "M", removed: "D", renamed: "R", copied: "C" };
  return files.map((file) => {
    const status = map[file?.status];
    if (!status || typeof file?.filename !== "string") {
      return { status: "X", oldMode: "000000", newMode: "000000", paths: [] };
    }
    const paths = file.previous_filename
      ? [file.previous_filename, file.filename]
      : [file.filename];
    return {
      status,
      oldMode: status === "A" ? "000000" : "100644",
      newMode: status === "D" ? "000000" : "100644",
      paths,
    };
  });
}

/** @param {{repo:string, ticket:string, prNumber:number, baseSha:string, headSha:string, files:any[], now?:number}} input
 * @param {{readLinear?:(ticket:string)=>Promise<string>, authority?:(repo:string, opts?:any)=>Promise<any>, loadProofs?:(args:any)=>Promise<any[]>, verifyRecord?:(record:any, expected:any)=>Promise<{ok:boolean,message?:string}>}} [deps] */
export async function evaluateContractGate(input, deps = {}) {
  /** @type {Array<{name:string, status:string, message:string}>} */
  const checks = [];
  const add = (/** @type {string} */ name, /** @type {string} */ status, /** @type {string} */ message) =>
    checks.push({ name, status, message });
  const done = () => ({
    ok: !checks.some((check) => check.status === "fail"),
    exitCode: checks.some((check) => check.status === "fail") ? 1 : 0,
    checks,
  });

  const { repo, ticket, baseSha, headSha, files, now = Date.now() } = input;
  if (!TICKET.test(ticket ?? "")) {
    add("contract", "fail", `invalid ticket identifier (${preworkMessage(ticket || "JAM-xxx")})`);
    return done();
  }
  if (!Array.isArray(files) || !files.length) {
    add("contract", "fail", `trusted PR changed files unavailable or empty (${preworkMessage(ticket)})`);
    return done();
  }

  // Docs-only exemption remains unchanged.
  if (docsOnly(toDocsEntries(files))) {
    const msg = `docs-only: ${files.length} checked regular-file changes`;
    add("contract", "skip", msg);
    add("proofs-required", "skip", msg);
    add("scope", "skip", msg);
    return done();
  }

  let description;
  try {
    if (!deps.readLinear) throw new Error("contract unavailable");
    description = await deps.readLinear(ticket);
  } catch {
    add("contract", "fail", `contract unavailable (${preworkMessage(ticket)})`);
    return done();
  }

  let authority;
  try {
    authority = await (deps.authority || contractAuthority)(repo, { base: baseSha });
  } catch {
    add("contract", "fail", `trusted contract authority unavailable (${preworkMessage(ticket)})`);
    return done();
  }

  let parsed;
  try {
    parsed = parseContract(ticket, description, authority.locked);
  } catch (error) {
    const reason = error instanceof Error ? error.message : "contract block invalid";
    add("contract", "fail", `${reason} (${preworkMessage(ticket)})`);
    return done();
  }

  const approval = approvedContract(
    authority.comments,
    authority.credential,
    { repo, ticket, hash: parsed.hash },
    now,
  );
  if (!approval) {
    add("contract", "fail", preworkMessage(ticket));
    return done();
  }

  add(
    "contract",
    "pass",
    `contract ${parsed.hash.slice(0, 8)}, approved by James at ${approval.approvedAt}`,
  );

  // Scope: PR changed files from GitHub API vs approved globs.
  checks.push(scopeContract(parsed.contract, files));

  // Proofs-required: every contract REQ has a passing signed proof bound to ticket+hash.
  let records;
  try {
    if (!deps.loadProofs || !deps.verifyRecord) throw new Error("proof transport unavailable");
    records = await deps.loadProofs({
      repo,
      ticket,
      baseSha,
      headSha,
      contractHash: parsed.hash,
      requirements: parsed.contract.requirements,
    });
    if (!Array.isArray(records)) throw new Error("invalid proof records");
  } catch {
    add("proofs-required", "fail", "proof records unavailable");
    return done();
  }

  let proofFailures = 0;
  for (const req of parsed.contract.requirements) {
    const matches = records.filter((record) => record?.requirement?.id === req.id);
    if (matches.length !== 1) {
      proofFailures++;
      add(
        `proof:${req.id}`,
        "fail",
        matches.length ? "duplicate proof records for requirement" : "missing proof record",
      );
      continue;
    }
    const record = matches[0];
    const recordTicket = record?.ticket ?? record?.enrollment?.ticket ?? record?.contract?.ticket;
    if (recordTicket !== ticket) {
      proofFailures++;
      add(`proof:${req.id}`, "fail", "proof ticket mismatch");
      continue;
    }
    if (record?.contract?.hash !== parsed.hash) {
      proofFailures++;
      add(`proof:${req.id}`, "fail", "proof contract hash mismatch");
      continue;
    }
    if (record?.result?.status !== "PASS") {
      proofFailures++;
      add(`proof:${req.id}`, "fail", "proof result is not PASS");
      continue;
    }
    let verdict;
    try {
      verdict = await deps.verifyRecord(record, {
        repo,
        head: headSha,
        ticket,
        contractHash: parsed.hash,
      });
    } catch {
      verdict = { ok: false, message: "proof signature verification unavailable" };
    }
    if (!verdict?.ok) {
      proofFailures++;
      add(`proof:${req.id}`, "fail", verdict?.message || "proof signature invalid");
      continue;
    }
    add(`proof:${req.id}`, "pass", "signed proof matches approved contract hash");
  }
  add(
    "proofs-required",
    proofFailures ? "fail" : "pass",
    proofFailures
      ? `${proofFailures} contract requirement proof(s) missing or invalid`
      : `all ${parsed.contract.requirements.length} contract requirement proof(s) verified`,
  );

  return done();
}

/** Extract ticket id from managed SDLC PR body marker, title, or head branch.
 * @param {any} pr */
export function extractPrTicket(pr) {
  const body = typeof pr?.body === "string" ? pr.body : "";
  const marker = /^Ticket:\s*\[([A-Z][A-Z0-9]*-\d+)\]/m.exec(body);
  if (marker) return marker[1];
  const title = typeof pr?.title === "string" ? pr.title : "";
  const titleMatch = /\b([A-Z][A-Z0-9]*-\d+)\b/.exec(title);
  return titleMatch ? titleMatch[1] : "";
}

/** Production runner for the base-branch GitHub Actions job (pull_request_target style).
 * Uses LINEAR_READ_KEY from environment "proofs" and GH_TOKEN (read-only) for GitHub API.
 * Never checks out or executes PR head code.
 * @param {{env:NodeJS.ProcessEnv}} context
 * @param {{readFile?:typeof import('node:fs/promises').readFile, api?:any, readLinear?:any, loadProofs?:any, verifyRecord?:any, now?:number}} [deps] */
export async function runContractGate(context, deps = {}) {
  const { readFile } = await import("node:fs/promises");
  const reader = deps.readFile || readFile;
  const event = JSON.parse(await reader(context.env.GITHUB_EVENT_PATH || "", "utf8"));
  const pr = event.pull_request;
  if (!pr || !Number.isSafeInteger(pr.number)) {
    return {
      ok: false,
      exitCode: 1,
      checks: [{ name: "contract", status: "fail", message: "missing pull_request event payload" }],
    };
  }
  const repo = pr.base?.repo?.full_name || context.env.GITHUB_REPOSITORY || "";
  const api = deps.api || githubContractAPI(context.env.GH_TOKEN || "");
  const live = await api(`/repos/${repo}/pulls/${pr.number}`);
  const files = await pages(api, `/repos/${repo}/pulls/${pr.number}/files`);
  const ticket = extractPrTicket(live);
  return evaluateContractGate(
    {
      repo,
      ticket,
      prNumber: live.number,
      baseSha: live.base.sha,
      headSha: live.head.sha,
      files,
      now: deps.now,
    },
    {
      readLinear:
        deps.readLinear ||
        ((id) => readLinearContract(id, context.env.LINEAR_READ_KEY || "")),
      authority: (r, opts) => contractAuthority(r, { api, ...opts }),
      loadProofs: deps.loadProofs,
      verifyRecord: deps.verifyRecord,
    },
  );
}
