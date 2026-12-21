import {
  parseContractGrant,
  verifyContractGrant,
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
