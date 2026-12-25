// GitHub issue comments, same durable transport as merge-head grants. The issue number
// is configured at trusted default-branch commit, never supplied by browser/request.
export class ContractStoreError extends Error {
  constructor(code, { retryAfter } = {}) {
    super(code);
    this.name = "ContractStoreError";
    this.code = code;
    if (Number.isFinite(retryAfter) && retryAfter > 0) {
      this.retryAfter = retryAfter;
    }
  }
}

export function classifyGithubError(result) {
  if (result?.fail === "timeout") return new ContractStoreError("github_timeout");
  if (result?.fail === "network") return new ContractStoreError("github_network_error");
  const status = result?.res?.status;
  const retryAfterRaw = result?.res?.headers?.get?.("retry-after");
  const parsedRetryAfter = retryAfterRaw != null ? Number(retryAfterRaw) : NaN;
  const retryAfter =
    Number.isFinite(parsedRetryAfter) && parsedRetryAfter > 0
      ? parsedRetryAfter
      : undefined;
  const remaining = result?.res?.headers?.get?.("x-ratelimit-remaining");
  if (
    status === 429 ||
    (status === 403 && (remaining === "0" || retryAfterRaw != null))
  ) {
    return new ContractStoreError("github_rate_limited", { retryAfter });
  }
  if (status === 401 || status === 403) {
    return new ContractStoreError("github_auth_failed");
  }
  if (status === 422) {
    return new ContractStoreError("github_validation_failed");
  }
  if (status >= 500) {
    return new ContractStoreError("github_server_error");
  }
  return new ContractStoreError("github_unavailable");
}

export function contractGrantStore(api) {
  return {
    async resolve(repo) {
      const root = `/repos/${repo}`;
      const repository = await api(repo, root);
      if (repository.full_name !== repo || !repository.default_branch)
        throw new ContractStoreError("ledger_config_invalid");
      const commit = await api(
        repo,
        `${root}/commits/${encodeURIComponent(repository.default_branch)}`,
      );
      if (!/^[a-f0-9]{40}$/.test(commit.sha ?? ""))
        throw new ContractStoreError("ledger_config_invalid");
      const file = await api(
        repo,
        `${root}/contents/rules/contract-grants.json?ref=${commit.sha}`,
      );
      if (
        file.type !== "file" ||
        file.encoding !== "base64" ||
        typeof file.content !== "string" ||
        file.content.length > 4096
      )
        throw new ContractStoreError("ledger_config_invalid");
      let config;
      try {
        config = JSON.parse(
          Buffer.from(file.content, "base64").toString("utf8"),
        );
      } catch {
        throw new ContractStoreError("ledger_config_invalid");
      }
      if (
        Object.keys(config ?? {})
          .sort()
          .join(",") !== "ledgerIssue,v" ||
        config.v !== 1 ||
        !Number.isSafeInteger(config.ledgerIssue) ||
        config.ledgerIssue < 1
      )
        throw new ContractStoreError("ledger_config_invalid");
      const issue = await api(repo, `${root}/issues/${config.ledgerIssue}`);
      if (issue.number !== config.ledgerIssue || issue.pull_request)
        throw new ContractStoreError("ledger_config_invalid");
      const comments = [];
      for (let page = 1; page <= 20; page++) {
        const list = await api(
          repo,
          `${root}/issues/${config.ledgerIssue}/comments?per_page=100&page=${page}`,
        );
        if (!Array.isArray(list) || list.length > 100)
          throw new ContractStoreError("ledger_config_invalid");
        comments.push(...list);
        if (list.length < 100) return { issue: config.ledgerIssue, comments };
      }
      throw new ContractStoreError("ledger_pagination_incomplete");
    },
    async post(repo, issue, body) {
      const result = await api(
        repo,
        `/repos/${repo}/issues/${issue}/comments`,
        "POST",
        { body },
      );
      if (!Number.isSafeInteger(result?.id) || result.id < 1)
        throw new ContractStoreError("comment_not_confirmed");
      return { id: result.id, body: result.body };
    },
  };
}
