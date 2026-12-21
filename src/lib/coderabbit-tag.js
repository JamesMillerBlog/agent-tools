// @ts-check
// JAM-362: tag CodeRabbit on agent PRs. CodeRabbit skips bot-authored PRs ("Bot user detected")
// until invoked, so `sdlc pr open` posts one `@coderabbitai review` comment per PR.
import { readFile } from "node:fs/promises";

/** @typedef {{enabled: boolean, repos: string[], comment: string, marker: string}} TagConfig */

/** Config ships with the tool (src/lib/coderabbit-tag.json): allowlist, command and idempotency marker.
 * @returns {Promise<TagConfig>} */
export async function loadTagConfig() {
  let raw;
  try {
    raw = JSON.parse(
      await readFile(new URL("./coderabbit-tag.json", import.meta.url), "utf8"),
    );
  } catch {
    throw new Error("Invalid coderabbit-tag config");
  }
  if (
    typeof raw?.enabled !== "boolean" ||
    !Array.isArray(raw.repos) ||
    typeof raw.comment !== "string" ||
    !raw.comment.startsWith("@coderabbitai") ||
    typeof raw.marker !== "string" ||
    !raw.marker
  )
    throw new Error("Invalid coderabbit-tag config");
  return raw;
}

/** Shared marker lookup. Review replies additionally require exact body and App attribution.
 * @param {any[]} comments @param {string} marker
 * @param {{author?: string, body?: string}} [expected]
 */
export function findMarkedComment(comments, marker, expected = {}) {
  return comments.find((comment) => typeof comment?.body === "string" &&
    comment.body.includes(marker) &&
    (expected.author === undefined || comment.author?.login === expected.author) &&
    (expected.body === undefined || comment.body === expected.body));
}

/**
 * Post the review command once per PR. Idempotent: any existing comment holding the marker
 * ends the run, so head pushes and re-runs never duplicate. Never throws: tagging is best
 * effort and must not fail PR creation.
 * @param {{api: {pages: (path: string) => Promise<any[]>, request: (m: string, p: string, b?: unknown) => Promise<any>},
 *   repo: string, number: number, config: TagConfig,
 *   post?: (path: string, body: {body: string}) => Promise<unknown>}} input
 * @returns {Promise<{status: "skipped" | "exists" | "posted" | "failed"}>}
 */
export async function tagCoderabbit({ api, repo, number, config, post }) {
  const wanted = repo.toLowerCase();
  if (!config.enabled || !config.repos.some((r) => r.toLowerCase() === wanted)) return { status: "skipped" };
  const path = `/repos/${repo}/issues/${number}/comments`;
  try {
    const comments = await api.pages(path);
    if (findMarkedComment(comments, config.marker))
      return { status: "exists" };
    const send = post ?? ((p, b) => api.request("POST", p, b));
    await send(path, { body: `${config.comment}\n\n${config.marker}` });
    return { status: "posted" };
  } catch {
    return { status: "failed" };
  }
}
