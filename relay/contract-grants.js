import {
  parseContractGrant,
  verifyContractGrant,
  verifyContractBatchGrant,
  materializeBatchEntryGrant,
} from "../src/lib/contract-grant.js";
// Store is injected for tests. Production resolves designated issue from trusted main,
// then uses the existing App transport. No repository-file grant storage or author trust.
export async function relayContractGrant(line, credential, store, now) {
  let grant;
  try {
    grant = parseContractGrant(line);
  } catch {
    return { status: "refused", reason: "invalid_contract_approval" };
  }
  if (!verifyContractGrant(line, credential, grant, now).valid)
    return { status: "refused", reason: "invalid_contract_approval" };
  try {
    const ledger = await store.resolve(grant.repo);
    if (
      !Number.isSafeInteger(ledger?.issue) ||
      ledger.issue < 1 ||
      !Array.isArray(ledger.comments)
    )
      throw new Error();
    if (
      ledger.comments.some(
        (comment) =>
          typeof comment?.body === "string" &&
          comment.body.split("\n").includes(line),
      )
    )
      return { status: "skipped", repo: grant.repo, ticket: grant.ticket };
    const body = `Contract ${grant.ticket}: ${grant.hash}\nApproved by James at ${grant.approvedAt}; expires ${grant.exp}.\n\n${line}`;
    const result = await store.post(grant.repo, ledger.issue, body);
    return {
      status: "posted",
      repo: grant.repo,
      ticket: grant.ticket,
      commentId: result.id,
    };
  } catch {
    return { status: "failed", reason: "trusted_contract_ledger_unavailable" };
  }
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
