import {
  CONTRACT_GRANT_PREFIX,
  CONTRACT_BATCH_PREFIX,
  PLAN_RECORD_PREFIX,
  parseContractGrant,
  verifyContractGrant,
  verifyContractBatchGrant,
  materializeBatchEntryGrant,
  parsePlanRecord,
  verifyPlanRecord,
  verifyScopedAmendment,
} from "../src/lib/contract-grant.js";
// Store is injected for tests. Production resolves designated issue from trusted main,
// then uses the existing App transport. No repository-file grant storage or author trust.
export const CONTRACT_DELIVERY_VERSION = 1;

const inFlightPosts = new Map();

export async function relayContractGrant(line, credential, store, now) {
  let grant;
  try {
    grant = parseContractGrant(line);
  } catch {
    return {
      status: "refused",
      approved: false,
      repo: null,
      ticket: null,
      hash: null,
      reason: "invalid_contract_approval",
    };
  }
  if (
    !verifyContractGrant(line, credential, grant, now, { enforceExpiry: true })
      .valid
  ) {
    return {
      status: "refused",
      approved: false,
      repo: grant?.repo ?? null,
      ticket: grant?.ticket ?? null,
      hash: grant?.hash ?? null,
      reason: "invalid_contract_approval",
    };
  }
  if (inFlightPosts.has(line)) return inFlightPosts.get(line);
  const work = (async () => {
    try {
      const ledger = await store.resolve(grant.repo);
      if (
        !Number.isSafeInteger(ledger?.issue) ||
        ledger.issue < 1 ||
        !Array.isArray(ledger.comments)
      ) {
        const err = new Error("ledger_config_invalid");
        err.code = "ledger_config_invalid";
        throw err;
      }
      const existing = ledger.comments.find(
        (comment) =>
          typeof comment?.body === "string" &&
          comment.body.split("\n").includes(line),
      );
      if (existing) {
        if (Number.isSafeInteger(existing.id) && existing.id >= 1) {
          return {
            status: "skipped",
            approved: true,
            repo: grant.repo,
            ticket: grant.ticket,
            hash: grant.hash,
            commentId: existing.id,
          };
        }
        return {
          status: "skipped",
          approved: false,
          repo: grant.repo,
          ticket: grant.ticket,
          hash: grant.hash,
          reason: "comment_not_confirmed",
        };
      }
      const mergeGrantLine = grant.mergeGrant === true
        ? "Merge grant: opted-in."
        : "Merge grant: per-PR passkey required.";
      const body = `Contract ${grant.ticket}: ${grant.hash}\nApproved by James at ${grant.approvedAt} (valid until contract hash changes; link expires ${grant.exp}).\n${mergeGrantLine}\n\n${line}`;
      const result = await store.post(grant.repo, ledger.issue, body);
      if (!Number.isSafeInteger(result?.id) || result.id < 1) {
        return {
          status: "failed",
          approved: false,
          repo: grant.repo,
          ticket: grant.ticket,
          hash: grant.hash,
          reason: "comment_not_confirmed",
        };
      }
      return {
        status: "posted",
        approved: true,
        repo: grant.repo,
        ticket: grant.ticket,
        hash: grant.hash,
        commentId: result.id,
      };
    } catch (err) {
      return {
        status: "failed",
        approved: false,
        repo: grant.repo,
        ticket: grant.ticket,
        hash: grant.hash,
        reason: err?.code || "trusted_contract_ledger_unavailable",
        ...(Number.isFinite(err?.retryAfter) && err.retryAfter > 0
          ? { retryAfter: err.retryAfter }
          : {}),
      };
    } finally {
      inFlightPosts.delete(line);
    }
  })();
  inFlightPosts.set(line, work);
  return work;
}

export async function relayContractBatchGrant(line, credential, store, now) {
  const verdict = verifyContractBatchGrant(line, credential, now);
  if (!verdict.valid) {
    return {
      ok: false,
      status: "refused",
      reason: "invalid_contract_batch_approval",
      posted: [],
      failed: [],
      results: [],
    };
  }
  const { batch, batchHash } = verdict;
  const materialized = [];
  try {
    for (const entry of batch.entries) {
      const { line: entryLine } = materializeBatchEntryGrant(batch, entry);
      materialized.push({ entry, entryLine });
    }
  } catch {
    return {
      ok: false,
      status: "refused",
      reason: "materialized_grant_oversized",
      batchHash,
      posted: [],
      failed: [],
      results: [],
    };
  }
  const uniqueRepos = [...new Set(batch.entries.map((e) => e.repo))];
  const ledgers = new Map();
  try {
    for (const repo of uniqueRepos) {
      const ledger = await store.resolve(repo);
      if (
        !Number.isSafeInteger(ledger?.issue) ||
        ledger.issue < 1 ||
        !Array.isArray(ledger.comments)
      ) {
        throw new Error("invalid ledger");
      }
      ledgers.set(repo, ledger);
    }
  } catch {
    return {
      ok: false,
      status: "failed",
      reason: "trusted_contract_ledger_unavailable",
      batchHash,
      posted: [],
      failed: batch.entries.map((e) => e.ticket),
      results: [],
    };
  }
  const posted = [];
  const failed = [];
  const results = [];
  for (const { entry, entryLine } of materialized) {
    const ledger = ledgers.get(entry.repo);
    if (
      ledger.comments.some(
        (comment) =>
          typeof comment?.body === "string" &&
          comment.body.split("\n").includes(entryLine),
      )
    ) {
      posted.push(entry.ticket);
      results.push({
        repo: entry.repo,
        ticket: entry.ticket,
        status: "skipped",
      });
      continue;
    }
    const body = `Contract ${entry.ticket}: ${entry.hash}\nApproved by James at ${batch.approvedAt}; expires ${batch.exp}.\n\n${entryLine}`;
    try {
      const result = await store.post(entry.repo, ledger.issue, body);
      posted.push(entry.ticket);
      results.push({
        repo: entry.repo,
        ticket: entry.ticket,
        status: "posted",
        commentId: result.id,
      });
    } catch {
      failed.push(entry.ticket);
      results.push({
        repo: entry.repo,
        ticket: entry.ticket,
        status: "failed",
        reason: "comment_post_failed",
      });
    }
  }
  const ok = failed.length === 0;
  return {
    ok,
    status: ok ? "posted" : "failed",
    batchHash,
    posted,
    failed,
    results,
  };
}

export async function relayPlanRecord(line, passkeyCredential, store, now) {
  let record;
  try {
    record = parsePlanRecord(line);
  } catch {
    return {
      status: "refused",
      posted: false,
      repo: null,
      ticket: null,
      prevHash: null,
      hash: null,
      reason: "invalid_plan_record",
    };
  }
  if (record.prevHash === record.hash) {
    return {
      status: "refused",
      posted: false,
      repo: record.repo,
      ticket: record.ticket,
      prevHash: record.prevHash,
      hash: record.hash,
      reason: "invalid_plan_record",
    };
  }
  if (inFlightPosts.has(line)) return inFlightPosts.get(line);
  const work = (async () => {
    try {
      const ledger = await store.resolve(record.repo, {
        includePlannerCredential: true,
      });
      if (
        !Number.isSafeInteger(ledger?.issue) ||
        ledger.issue < 1 ||
        !Array.isArray(ledger.comments)
      ) {
        const err = new Error("ledger_config_invalid");
        err.code = "ledger_config_invalid";
        throw err;
      }
      if (!ledger.plannerCredential) {
        const err = new Error("planner_credential_unavailable");
        err.code = "planner_credential_unavailable";
        throw err;
      }
      const planVerdict = verifyPlanRecord(
        line,
        ledger.plannerCredential,
        {
          repo: record.repo,
          ticket: record.ticket,
          prevHash: record.prevHash,
          hash: record.hash,
        },
        now,
      );
      if (!planVerdict.valid) {
        return {
          status: "refused",
          posted: false,
          repo: record.repo,
          ticket: record.ticket,
          prevHash: record.prevHash,
          hash: record.hash,
          reason: "invalid_plan_record",
        };
      }
      const scopeLines = [];
      for (const comment of ledger.comments) {
        if (typeof comment?.body !== "string") continue;
        const grants = comment.body
          .split("\n")
          .filter(
            (l) =>
              l.startsWith(`${CONTRACT_GRANT_PREFIX} `) ||
              l.startsWith(`${CONTRACT_BATCH_PREFIX} `),
          );
        if (grants.length === 1) scopeLines.push(grants[0]);
      }
      const authorized = scopeLines.some(
        (scopeGrantLine) =>
          verifyScopedAmendment({
            scopeGrantLine,
            planRecordLine: line,
            passkeyCredential,
            plannerCredential: ledger.plannerCredential,
            expected: {
              repo: record.repo,
              ticket: record.ticket,
              hash: record.hash,
            },
            now,
          }).valid,
      );
      if (!authorized) {
        return {
          status: "refused",
          posted: false,
          repo: record.repo,
          ticket: record.ticket,
          prevHash: record.prevHash,
          hash: record.hash,
          reason: "missing_amendment_scope_grant",
        };
      }
      const existing = ledger.comments.find((comment) => {
        if (typeof comment?.body !== "string") return false;
        const plans = comment.body
          .split("\n")
          .filter((l) => l.startsWith(`${PLAN_RECORD_PREFIX} `));
        return plans.length === 1 && plans[0] === line;
      });
      if (existing) {
        if (Number.isSafeInteger(existing.id) && existing.id >= 1) {
          return {
            status: "skipped",
            posted: true,
            repo: record.repo,
            ticket: record.ticket,
            prevHash: record.prevHash,
            hash: record.hash,
            ledgerIssue: ledger.issue,
            commentId: existing.id,
          };
        }
        return {
          status: "skipped",
          posted: false,
          repo: record.repo,
          ticket: record.ticket,
          prevHash: record.prevHash,
          hash: record.hash,
          ledgerIssue: ledger.issue,
          reason: "comment_not_confirmed",
        };
      }
      const body = `Planner amendment ${record.ticket}: ${record.prevHash.slice(0, 12)} -> ${record.hash.slice(0, 12)}\n\n${line}`;
      const result = await store.post(record.repo, ledger.issue, body);
      if (!Number.isSafeInteger(result?.id) || result.id < 1) {
        return {
          status: "failed",
          posted: false,
          repo: record.repo,
          ticket: record.ticket,
          prevHash: record.prevHash,
          hash: record.hash,
          ledgerIssue: ledger.issue,
          reason: "comment_not_confirmed",
        };
      }
      return {
        status: "posted",
        posted: true,
        repo: record.repo,
        ticket: record.ticket,
        prevHash: record.prevHash,
        hash: record.hash,
        ledgerIssue: ledger.issue,
        commentId: result.id,
      };
    } catch (err) {
      return {
        status: "failed",
        posted: false,
        repo: record.repo,
        ticket: record.ticket,
        prevHash: record.prevHash,
        hash: record.hash,
        reason: err?.code || "trusted_contract_ledger_unavailable",
        ...(Number.isFinite(err?.retryAfter) && err.retryAfter > 0
          ? { retryAfter: err.retryAfter }
          : {}),
      };
    } finally {
      inFlightPosts.delete(line);
    }
  })();
  inFlightPosts.set(line, work);
  return work;
}
