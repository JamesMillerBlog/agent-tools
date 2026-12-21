// GitHub issue comments, same durable transport as merge-head grants. The issue number
// is configured at trusted default-branch commit, never supplied by browser/request.
export function contractGrantStore(api) {
  return {
    async resolve(repo) {
      const root = `/repos/${repo}`;
      const repository = await api(repo, root);
      if (repository.full_name !== repo || !repository.default_branch)
        throw new Error("repository unavailable");
      const commit = await api(
        repo,
        `${root}/commits/${encodeURIComponent(repository.default_branch)}`,
      );
      if (!/^[a-f0-9]{40}$/.test(commit.sha ?? ""))
        throw new Error("trusted base unavailable");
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
        throw new Error("ledger configuration unavailable");
      let config;
      try {
        config = JSON.parse(
          Buffer.from(file.content, "base64").toString("utf8"),
        );
      } catch {
        throw new Error("ledger configuration malformed");
      }
      if (
        Object.keys(config ?? {})
          .sort()
          .join(",") !== "ledgerIssue,v" ||
        config.v !== 1 ||
        !Number.isSafeInteger(config.ledgerIssue) ||
        config.ledgerIssue < 1
      )
        throw new Error("ledger not provisioned");
      const issue = await api(repo, `${root}/issues/${config.ledgerIssue}`);
      if (issue.number !== config.ledgerIssue || issue.pull_request)
        throw new Error("ledger is not an issue");
      const comments = [];
      for (let page = 1; page <= 10; page++) {
        const list = await api(
          repo,
          `${root}/issues/${config.ledgerIssue}/comments?per_page=100&page=${page}`,
        );
        if (!Array.isArray(list) || list.length > 100)
          throw new Error("ledger comments invalid");
        comments.push(...list);
        if (list.length < 100) return { issue: config.ledgerIssue, comments };
      }
      throw new Error("ledger pagination incomplete");
    },
    async post(repo, issue, body) {
      const result = await api(
        repo,
        `/repos/${repo}/issues/${issue}/comments`,
        "POST",
        { body },
      );
      if (!Number.isSafeInteger(result?.id) || result.id < 1)
        throw new Error("ledger comment not confirmed");
      return result;
    },
  };
}
