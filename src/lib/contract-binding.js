// @ts-check
// Single shared contract-binding module used by BOTH the PR 98 contract gate
// (src/lib/contract-gate.js) and PR 108 trusted CI proof replay.
//
// Ticket authority comes ONLY from a valid domain-separated v3 merge grant
// (`sdlc-grant-v3`) binding (repo, pr, sha, ticket, contractHash, approvedAt, exp).
// Head-only `sdlc-grant-v2` grants do NOT satisfy ticket binding.
// PR body `Ticket:` line and `sdlc/<TICKET>/...` branch name are HINTS only:
// they must agree with the signed grant ticket (disagreement fails closed).
import {
  createHash,
  createPublicKey,
  timingSafeEqual,
  verify,
} from "node:crypto";
import { ALLOWED_REPOS, MAX_GRANT_LIFETIME_MS } from "./grant.js";
import { canonicalContract, contractJSON, TICKET } from "./contract-format.js";
import { canonical } from "./proof-record.js";
import { parseContract, preworkMessage } from "./proof-contract.js";
import { approvedContract } from "./contract-grant.js";
import {
  contractAuthority,
  githubContractAPI,
  readLinearContract,
} from "./contract-authority.js";

const SHA40 = /^[a-f0-9]{40}$/;
export const STRICT_ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
export const TICKET_GRANT_PREFIX = "sdlc-grant-v3";
export const TICKET_GRANT_WAITING = "waiting for grant to bind ticket";

const digest = (bytes) => createHash("sha256").update(bytes).digest();

/** Strict canonical millisecond ISO-8601 UTC timestamp check.
 * @param {any} value @returns {boolean} */
export function isStrictIso(value) {
  return (
    typeof value === "string" &&
    STRICT_ISO.test(value) &&
    new Date(value).toISOString() === value
  );
}

const decodeB64Url = (value) => {
  if (
    typeof value !== "string" ||
    !/^[A-Za-z0-9_-]+$/.test(value) ||
    value.length % 4 === 1
  )
    throw new Error("invalid assertion encoding");
  const bytes = Buffer.from(value, "base64url");
  if (bytes.toString("base64url") !== value)
    throw new Error("noncanonical assertion encoding");
  return bytes;
};

/** Domain-separated payload for a v3 ticket-binding merge grant.
 * @param {any} grant */
export function ticketGrantPayload(grant) {
  return `${TICKET_GRANT_PREFIX}\n${canonicalContract({
    kind: grant.kind,
    repo: grant.repo,
    pr: grant.pr,
    sha: grant.sha,
    ticket: grant.ticket,
    contractHash: grant.contractHash,
    approvedAt: grant.approvedAt,
    exp: grant.exp,
  })}`;
}

/** @param {any} grant */
export function ticketGrantChallenge(grant) {
  return digest(ticketGrantPayload(grant)).toString("base64url");
}

/** Test/signing helper producing an encoded `sdlc-grant-v3` line.
 * @param {any} payload @param {{assert:Function}} authenticator */
export function encodeTicketGrant(payload, authenticator) {
  const challenge = ticketGrantChallenge(payload);
  const assertion = authenticator.assert({
    entries: [{ repo: payload.repo, pr: payload.pr, sha: payload.sha }],
    exp: payload.exp,
    challenge,
  });
  const full = {
    kind: "grant-v3",
    repo: payload.repo,
    pr: payload.pr,
    sha: payload.sha,
    ticket: payload.ticket,
    contractHash: payload.contractHash,
    approvedAt: payload.approvedAt,
    exp: payload.exp,
    credId: assertion.credId,
    authenticatorData: assertion.authenticatorData,
    clientDataJSON: assertion.clientDataJSON,
    signature: assertion.signature,
  };
  return `${TICKET_GRANT_PREFIX} ${Buffer.from(JSON.stringify(full)).toString("base64url")}`;
}

const V3_KEYS = [
  "kind",
  "repo",
  "pr",
  "sha",
  "ticket",
  "contractHash",
  "approvedAt",
  "exp",
  "credId",
  "authenticatorData",
  "clientDataJSON",
  "signature",
]
  .sort()
  .join(",");

/** Strict parser for `sdlc-grant-v3` lines (rejects duplicate keys).
 * @param {string} line */
export function parseTicketGrantLine(line) {
  if (
    typeof line !== "string" ||
    Buffer.byteLength(line) > 16384 ||
    !line.startsWith(`${TICKET_GRANT_PREFIX} `)
  )
    throw new Error("invalid v3 ticket grant line");
  let grant;
  try {
    grant = contractJSON(
      decodeB64Url(line.slice(TICKET_GRANT_PREFIX.length + 1).trim()).toString(
        "utf8",
      ),
    );
  } catch (error) {
    throw new Error(
      error instanceof Error && /duplicate/.test(error.message)
        ? "duplicate v3 grant JSON key"
        : "malformed v3 ticket grant",
    );
  }
  if (
    !grant ||
    Object.keys(grant).sort().join(",") !== V3_KEYS ||
    grant.kind !== "grant-v3" ||
    !ALLOWED_REPOS.includes(grant.repo) ||
    !Number.isSafeInteger(grant.pr) ||
    grant.pr < 1 ||
    !SHA40.test(grant.sha ?? "") ||
    !TICKET.test(grant.ticket ?? "") ||
    !/^[a-f0-9]{64}$/.test(grant.contractHash ?? "")
  )
    throw new Error("invalid v3 ticket grant schema");
  return grant;
}

/** Verify a `sdlc-grant-v3` signature bound to (repo, pr, sha).
 * @param {string} line @param {any} credential
 * @param {{repo:string, pr:number, sha:string}} expected @param {number} now */
export function verifyTicketGrant(line, credential, expected, now) {
  try {
    const grant = parseTicketGrantLine(line);
    if (!Number.isFinite(now)) throw new Error("clock unavailable");
    if (
      grant.repo !== expected.repo ||
      grant.pr !== expected.pr ||
      grant.sha !== expected.sha
    )
      throw new Error("v3 grant head identity mismatch");
    if (!isStrictIso(grant.approvedAt) || !isStrictIso(grant.exp))
      throw new Error("invalid v3 grant timestamp");
    const approved = Date.parse(grant.approvedAt);
    const exp = Date.parse(grant.exp);
    if (
      approved > now ||
      exp <= now ||
      exp <= approved ||
      exp - approved > MAX_GRANT_LIFETIME_MS
    )
      throw new Error("v3 grant expired or time invalid");
    if (grant.credId !== credential?.credentialId)
      throw new Error("unregistered passkey");
    const jwk = credential?.publicKeyJwk;
    if (
      jwk?.kty !== "EC" ||
      jwk.crv !== "P-256" ||
      jwk.d !== undefined ||
      (jwk.alg !== undefined && jwk.alg !== "ES256")
    )
      throw new Error("unsupported passkey");
    const key = createPublicKey({ key: jwk, format: "jwk" });
    const auth = decodeB64Url(grant.authenticatorData);
    const client = decodeB64Url(grant.clientDataJSON);
    const signature = decodeB64Url(grant.signature);
    if (
      auth.length < 37 ||
      !verify("sha256", Buffer.concat([auth, digest(client)]), key, signature)
    )
      throw new Error("invalid passkey signature");
    const cd = JSON.parse(client.toString("utf8"));
    const want = Buffer.from(ticketGrantChallenge(grant));
    const got = Buffer.from(typeof cd?.challenge === "string" ? cd.challenge : "");
    if (
      cd.type !== "webauthn.get" ||
      cd.crossOrigin === true ||
      cd.origin !== credential.origin ||
      want.length !== got.length ||
      !timingSafeEqual(want, got)
    )
      throw new Error("WebAuthn context mismatch");
    if (
      typeof credential.rpId !== "string" ||
      !auth.subarray(0, 32).equals(digest(credential.rpId)) ||
      (auth[32] & 5) !== 5
    )
      throw new Error("passkey RP, presence or verification mismatch");
    return {
      valid: true,
      ticket: grant.ticket,
      contractHash: grant.contractHash,
      approvedAt: grant.approvedAt,
      grant,
    };
  } catch {
    return {
      valid: false,
      reason: "invalid, mismatched or expired v3 ticket grant",
    };
  }
}

/** Find the latest valid unexpired `sdlc-grant-v3` comment for (repo, pr, sha).
 * Comment authorship is ignored; only the passkey signature counts.
 * Head-only `sdlc-grant-v2` lines are ignored.
 * @param {any[]} comments @param {any} credential
 * @param {{repo:string, pr:number, sha:string}} expected @param {number} now */
export function findValidTicketGrant(comments, credential, expected, now) {
  const valid = [];
  for (const comment of Array.isArray(comments) ? comments : []) {
    const lines =
      typeof comment?.body === "string"
        ? comment.body
            .split("\n")
            .filter((line) => line.startsWith(`${TICKET_GRANT_PREFIX} `))
        : [];
    if (lines.length !== 1) continue;
    const verdict = verifyTicketGrant(lines[0], credential, expected, now);
    if (verdict.valid) valid.push(verdict);
  }
  return (
    valid.sort(
      (a, b) => Date.parse(b.approvedAt) - Date.parse(a.approvedAt),
    )[0] ?? null
  );
}

/** 1. Trusted ticket binding.
 * When `options.comments` and `options.credential` are supplied, ticket authority
 * comes ONLY from a valid `sdlc-grant-v3` merge grant for (repo, pr, sha).
 * PR body `Ticket:` line and `sdlc/<TICKET>/...` branch name are HINTS that must
 * agree with the signed grant ticket (disagreement fails closed).
 * Without a v3 grant, fails closed with `TICKET_GRANT_WAITING`.
 * @param {any} pr
 * @param {{comments?:any[], credential?:any, now?:number}} [options]
 * @returns {{ok:true, ticket:string, contractHash?:string, grant?:any} | {ok:false, reason:string}} */
export function resolveTrustedTicket(pr, options) {
  const body = typeof pr?.body === "string" ? pr.body : "";
  const markers = [...body.matchAll(/^Ticket:\s*\[([A-Z][A-Z0-9]*-\d+)\]/gm)];
  if (markers.length !== 1) {
    return {
      ok: false,
      reason:
        markers.length === 0
          ? "PR body must contain exactly one Ticket: [JAM-xxx] line"
          : `PR body contains ${markers.length} Ticket: lines; expected exactly one`,
    };
  }
  const bodyTicket = markers[0][1];
  const ref = typeof pr?.head?.ref === "string" ? pr.head.ref : "";
  const branchMatch = /^sdlc\/([A-Z][A-Z0-9]*-\d+)\//.exec(ref);
  if (!branchMatch) {
    return {
      ok: false,
      reason: `PR head branch '${ref}' must bind ticket hint via sdlc/<TICKET>/...`,
    };
  }
  if (branchMatch[1] !== bodyTicket) {
    return {
      ok: false,
      reason: `PR body ticket ${bodyTicket} does not match branch ticket ${branchMatch[1]}`,
    };
  }

  // Merge-grant authority check (MUST-3): head-only v2 grants never satisfy this.
  if (options && ("comments" in options || "credential" in options)) {
    const repo = pr?.base?.repo?.full_name ?? "";
    const prNumber = pr?.number;
    const sha = pr?.head?.sha ?? "";
    const grant = findValidTicketGrant(
      options.comments ?? [],
      options.credential,
      { repo, pr: prNumber, sha },
      options.now ?? Date.now(),
    );
    if (!grant) {
      return { ok: false, reason: TICKET_GRANT_WAITING };
    }
    if (grant.ticket !== bodyTicket) {
      return {
        ok: false,
        reason: `PR body/branch hint ticket ${bodyTicket} disagrees with merge grant ticket ${grant.ticket}`,
      };
    }
    return {
      ok: true,
      ticket: grant.ticket,
      contractHash: grant.contractHash,
      grant: grant.grant,
    };
  }

  return { ok: true, ticket: bodyTicket };
}

/** 2. Trusted base ref check.
 * @param {{baseRef?:string, defaultBranch?:string, baseSha?:string}} input
 * @returns {{ok:true, baseRef:string, baseSha:string} | {ok:false, reason:string}} */
export function verifyTrustedBase({ baseRef, defaultBranch, baseSha }) {
  if (!defaultBranch || typeof defaultBranch !== "string") {
    return { ok: false, reason: "repository default branch unavailable" };
  }
  if (baseRef !== defaultBranch) {
    return {
      ok: false,
      reason: `PR base ref '${baseRef ?? ""}' is not default branch '${defaultBranch}'`,
    };
  }
  if (!SHA40.test(baseSha ?? "")) {
    return { ok: false, reason: "trusted base SHA is not a 40-hex commit SHA" };
  }
  return { ok: true, baseRef, baseSha: /** @type {string} */ (baseSha) };
}

/** 3. Contract reader (Linear + trusted base authority + passkey grant verification).
 * @param {{repo:string, ticket:string, trustedSha:string, baseRef?:string, defaultBranch?:string, linearKey?:string, githubToken?:string, now?:number}} input
 * @param {{readLinear?:(ticket:string, token:string)=>Promise<string>, authority?:(repo:string, opts:{base:string, api?:any})=>Promise<any>, fetcher?:typeof fetch}} [deps] */
export async function loadApprovedContract(input, deps = {}) {
  const {
    repo,
    ticket,
    trustedSha,
    baseRef,
    defaultBranch,
    linearKey = "",
    githubToken = "",
    now = Date.now(),
  } = input ?? {};
  if (!TICKET.test(ticket ?? "")) {
    throw new Error(
      `invalid ticket identifier (${preworkMessage(ticket || "JAM-xxx")})`,
    );
  }
  if (baseRef !== undefined || defaultBranch !== undefined) {
    const baseCheck = verifyTrustedBase({
      baseRef,
      defaultBranch,
      baseSha: trustedSha,
    });
    if (!baseCheck.ok) {
      throw new Error(`${baseCheck.reason} (${preworkMessage(ticket)})`);
    }
  } else if (!SHA40.test(trustedSha ?? "")) {
    throw new Error(`trusted base SHA invalid (${preworkMessage(ticket)})`);
  }

  let description;
  try {
    const reader =
      deps.readLinear ||
      ((id, token) => readLinearContract(id, token, deps.fetcher));
    description = await reader(ticket, linearKey);
  } catch {
    throw new Error(`contract unavailable (${preworkMessage(ticket)})`);
  }

  let authority;
  try {
    const api = githubContractAPI(githubToken, deps.fetcher);
    const loadAuth =
      deps.authority || ((r, opts) => contractAuthority(r, { ...opts, api }));
    authority = await loadAuth(repo, { base: trustedSha, api });
  } catch {
    throw new Error(
      `trusted contract authority unavailable (${preworkMessage(ticket)})`,
    );
  }

  let parsed;
  try {
    parsed = parseContract(ticket, description, authority.locked);
  } catch (error) {
    const reason =
      error instanceof Error ? error.message : "contract block invalid";
    throw new Error(`${reason} (${preworkMessage(ticket)})`);
  }

  const approval = approvedContract(
    authority.comments,
    authority.credential,
    { repo, ticket, hash: parsed.hash },
    now,
  );
  if (!approval) {
    throw new Error(preworkMessage(ticket));
  }

  return {
    ok: true,
    repo,
    ticket,
    trustedSha,
    hash: parsed.hash,
    canonical: parsed.canonical,
    contract: parsed.contract,
    requirements: parsed.contract.requirements,
    allowedFiles: parsed.contract["allowed-files"],
    approvedAt: approval.approvedAt,
    approval,
    authority,
  };
}

/** 4. Record-to-contract binding.
 * @param {{repo?:string, ticket:string, hash:string, approvedAt:string, requirements:Array<{id:string, claim:string, check:string[]}>}} contractResult
 * @param {any[]} records
 * @param {{headSha?:string, verifyRecord?:(record:any, expected:any)=>Promise<{ok:boolean,message?:string}>}} [options] */
export async function bindRecordsToContract(
  contractResult,
  records,
  options = {},
) {
  if (
    !contractResult ||
    typeof contractResult !== "object" ||
    !Array.isArray(contractResult.requirements) ||
    !contractResult.requirements.length ||
    contractResult.requirements.some(
      (req) =>
        !req ||
        typeof req.id !== "string" ||
        !Array.isArray(req.check) ||
        !req.check.length,
    )
  ) {
    throw new Error(
      "contractResult.requirements must be a non-empty array of {id, claim, check: string[]}",
    );
  }
  if (!Array.isArray(records)) {
    throw new Error("proof records must be an array");
  }

  const { ticket, hash, approvedAt, requirements, repo } = contractResult;
  const reqIds = new Set(requirements.map((req) => req.id));
  /** @type {Array<{name:string, status:string, message:string}>} */
  const checks = [];
  /** @type {Array<{req:any, record:any}>} */
  const verified = [];
  let failures = 0;

  for (const record of records) {
    const id = record?.requirement?.id;
    if (typeof id !== "string" || !reqIds.has(id)) {
      failures++;
      checks.push({
        name: `proof:${typeof id === "string" && id ? id : "unknown"}`,
        status: "fail",
        message: "extra proof record not declared in approved contract",
      });
    }
  }

  for (const req of requirements) {
    const matches = records.filter(
      (record) => record?.requirement?.id === req.id,
    );
    if (matches.length !== 1) {
      failures++;
      checks.push({
        name: `proof:${req.id}`,
        status: "fail",
        message: matches.length
          ? "duplicate proof records for requirement"
          : "missing proof record",
      });
      continue;
    }
    const record = matches[0];
    if (record?.contract?.ticket !== ticket) {
      failures++;
      checks.push({
        name: `proof:${req.id}`,
        status: "fail",
        message: "proof contract ticket mismatch",
      });
      continue;
    }
    if (
      record?.enrollment?.ticket !== undefined &&
      record.enrollment.ticket !== ticket
    ) {
      failures++;
      checks.push({
        name: `proof:${req.id}`,
        status: "fail",
        message: "proof enrollment ticket mismatch",
      });
      continue;
    }
    if (record?.contract?.hash !== hash) {
      failures++;
      checks.push({
        name: `proof:${req.id}`,
        status: "fail",
        message: "proof contract hash mismatch",
      });
      continue;
    }
    if (
      !isStrictIso(record?.contract?.approvedAt) ||
      record.contract.approvedAt !== approvedAt
    ) {
      failures++;
      checks.push({
        name: `proof:${req.id}`,
        status: "fail",
        message: "proof contract approvedAt mismatch",
      });
      continue;
    }
    if (canonical(record?.command?.argv) !== canonical(req.check)) {
      failures++;
      checks.push({
        name: `proof:${req.id}`,
        status: "fail",
        message: "proof command argv differs from contract check",
      });
      continue;
    }
    if (record?.result?.status !== "PASS") {
      failures++;
      checks.push({
        name: `proof:${req.id}`,
        status: "fail",
        message: "proof result is not PASS",
      });
      continue;
    }
    if (options.verifyRecord) {
      let verdict;
      try {
        verdict = await options.verifyRecord(record, {
          repo,
          head: options.headSha,
          ticket,
          contractHash: hash,
          approvedAt,
          req,
        });
      } catch {
        verdict = {
          ok: false,
          message: "proof signature verification unavailable",
        };
      }
      if (!verdict?.ok) {
        failures++;
        checks.push({
          name: `proof:${req.id}`,
          status: "fail",
          message: verdict?.message || "proof signature invalid",
        });
        continue;
      }
    }
    verified.push({ req, record });
    checks.push({
      name: `proof:${req.id}`,
      status: "pass",
      message: "signed proof matches approved contract hash",
    });
  }

  checks.push({
    name: "proofs-required",
    status: failures ? "fail" : "pass",
    message: failures
      ? `${failures} contract requirement proof(s) missing or invalid`
      : `all ${requirements.length} contract requirement proof(s) verified`,
  });

  return {
    ok: failures === 0,
    requirements,
    verified,
    checks,
  };
}
