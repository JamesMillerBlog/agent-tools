// @ts-check
// JAM-362: automatic "@coderabbitai review" comment from `sdlc pr open` (deterministic, in-process).
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  loadTagConfig,
  tagCoderabbit,
} from "../src/lib/coderabbit-tag.js";
import { run as runPr } from "../src/commands/pr.js";
import { sectionArgs } from "./fixtures/pr-body.js";

const config = {
  enabled: true,
  repos: ["Org/allowed"],
  comment: "@coderabbitai review",
  marker: "<!-- sdlc:coderabbit-tag v1 -->",
};
/** @param {any[]} existing */
function fakeApi(existing) {
  return {
    pages: vi.fn(async (/** @type {string} */ _path) => existing),
    request: vi.fn(async () => ({ id: 1 })),
  };
}

describe("tagCoderabbit", () => {
  it("posts once with the review command first and a hidden marker", async () => {
    const api = fakeApi([{ body: "unrelated" }]);
    const post = vi.fn(async () => ({}));
    const result = await tagCoderabbit({ api, repo: "Org/allowed", number: 5, config, post });
    expect(result).toEqual({ status: "posted" });
    expect(post).toHaveBeenCalledTimes(1);
    const [path, body] = /** @type {any} */ (post.mock.calls[0]);
    expect(path).toBe("/repos/Org/allowed/issues/5/comments");
    expect(body.body.startsWith("@coderabbitai review")).toBe(true);
    expect(body.body).toContain(config.marker);
  });

  it("is idempotent: skips when a marker comment already exists", async () => {
    const api = fakeApi([{ body: `@coderabbitai review\n\n${config.marker}` }]);
    const post = vi.fn();
    const result = await tagCoderabbit({ api, repo: "Org/allowed", number: 5, config, post });
    expect(result).toEqual({ status: "exists" });
    expect(post).not.toHaveBeenCalled();
  });

  it("skips repos outside the allowlist without any request", async () => {
    const api = fakeApi([]);
    const post = vi.fn();
    const result = await tagCoderabbit({ api, repo: "Org/other", number: 5, config, post });
    expect(result).toEqual({ status: "skipped" });
    expect(api.pages).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });

  it("matches the allowlist case-insensitively", async () => {
    const api = fakeApi([]);
    const post = vi.fn(async () => ({}));
    const result = await tagCoderabbit({ api, repo: "org/ALLOWED", number: 5, config, post });
    expect(result).toEqual({ status: "posted" });
  });

  it("skips everything when disabled", async () => {
    const api = fakeApi([]);
    const post = vi.fn();
    const result = await tagCoderabbit({
      api, repo: "Org/allowed", number: 5, config: { ...config, enabled: false }, post,
    });
    expect(result).toEqual({ status: "skipped" });
    expect(post).not.toHaveBeenCalled();
  });

  it("reports failure instead of throwing", async () => {
    const api = fakeApi([]);
    const post = vi.fn(async () => {
      throw new Error("HTTP 403");
    });
    const result = await tagCoderabbit({ api, repo: "Org/allowed", number: 5, config, post });
    expect(result).toEqual({ status: "failed" });
  });

  it("shipped config allows exactly agent-tools and blog", async () => {
    const loaded = await loadTagConfig();
    expect(loaded.enabled).toBe(true);
    expect([...loaded.repos].sort()).toEqual([
      "JamesMillerBlog/agent-tools",
      "JamesMillerBlog/blog",
    ]);
    expect(loaded.comment).toBe("@coderabbitai review");
    const raw = JSON.parse(
      await readFile(new URL("../src/lib/coderabbit-tag.json", import.meta.url), "utf8"),
    );
    expect(raw.marker).toMatch(/^<!-- sdlc:coderabbit-tag/);
  });
});

describe("sdlc pr open wiring", () => {
  const cwd = fileURLToPath(new URL("./fixtures/repo", import.meta.url));
  const head = "a".repeat(40);
  const git = async (/** @type {string[]} */ args) => {
    if (args[0] === "remote") return "git@github.com:owner/repo.git";
    if (args[0] === "symbolic-ref") return "sdlc/JAM-362/demo";
    if (args[0] === "log" && args[2] === "--format=%B")
      return "feat: example\n\nTicket: JAM-362";
    if (args[0] === "log") return "feat: example";
    if (args[0] === "push") return "";
    if (args[0] === "rev-parse" && args[1] === "HEAD") return head;
    throw new Error(`Unexpected git ${args}`);
  };
  const json = (/** @type {unknown} */ data, status = 200) =>
    new Response(JSON.stringify(data), { status });
  /** @param {any} comments */
  const fetchImpl = (comments) =>
    vi.fn(async (/** @type {any} */ url, /** @type {any} */ options) => {
      const { pathname } = new URL(url);
      const body = options.body ? JSON.parse(options.body) : undefined;
      if (pathname === "/repos/owner/repo") return json({ default_branch: "main" });
      if (pathname === "/repos/owner/repo/pulls" && options.method === "GET") return json([]);
      if (pathname === "/repos/owner/repo/pulls") return json({ number: 7, body: body.body }, 201);
      if (pathname === "/repos/owner/repo/pulls/7") return json({ number: 7 });
      if (pathname === "/repos/owner/repo/issues/7/comments") return json(comments);
      if (pathname.endsWith("/git/ref/heads/sdlc-proofs")) return json({ message: "Not Found" }, 404);
      if (/\/git\/(blobs|trees|commits)$/.test(pathname)) return json({ sha: "b".repeat(40) }, 201);
      if (pathname.endsWith("/git/refs")) return json({ ref: "x" }, 201);
      throw new Error(`Unexpected ${options.method} ${pathname}`);
    });
  const missing = async () => {
    throw Object.assign(new Error("nf"), { code: "ENOENT" });
  };
  const args = ["open", "--ticket", "JAM-362", "--reqs", "REQ-TOOLS-01", ...sectionArgs];
  const ctx = { cwd, env: { GH_TOKEN: "stub-token" }, json: true, stdout: vi.fn(), stderr: vi.fn() };
  const deps = (/** @type {any} */ extra) => ({
    git, readTokenFile: missing, readAttestFile: missing, privacy: async () => {}, ...extra,
  });

  it("posts through the injected poster after the PR opens", async () => {
    const postComment = vi.fn(async () => ({}));
    const result = await runPr(args, ctx, deps({
      fetchImpl: fetchImpl([]), postComment,
      coderabbitConfig: { ...config, repos: ["owner/repo"] },
    }));
    expect(result.exitCode).toBe(0);
    expect((/** @type {any} */ (result.data)).coderabbit).toBe("posted");
    expect(postComment).toHaveBeenCalledTimes(1);
    expect(/** @type {any} */ (postComment.mock.calls[0])[0]).toBe("/repos/owner/repo/issues/7/comments");
  });

  it("does not post twice when the marker comment exists (head push re-run)", async () => {
    const postComment = vi.fn();
    const result = await runPr(args, ctx, deps({
      fetchImpl: fetchImpl([{ body: `@coderabbitai review\n${config.marker}` }]), postComment,
      coderabbitConfig: { ...config, repos: ["owner/repo"] },
    }));
    expect(result.exitCode).toBe(0);
    expect((/** @type {any} */ (result.data)).coderabbit).toBe("exists");
    expect(postComment).not.toHaveBeenCalled();
  });

  it("a failing comment never fails the PR open", async () => {
    const postComment = vi.fn(async () => {
      throw new Error("403");
    });
    const result = await runPr(args, ctx, deps({
      fetchImpl: fetchImpl([]), postComment,
      coderabbitConfig: { ...config, repos: ["owner/repo"] },
    }));
    expect(result.exitCode).toBe(0);
    expect((/** @type {any} */ (result.data)).coderabbit).toBe("failed");
  });

  it("leaves non-allowlisted repos untouched (no comment request, no field)", async () => {
    const postComment = vi.fn();
    const result = await runPr(args, ctx, deps({
      fetchImpl: fetchImpl([]), postComment, coderabbitConfig: config,
    }));
    expect(result.exitCode).toBe(0);
    expect((/** @type {any} */ (result.data)).coderabbit).toBeUndefined();
    expect(postComment).not.toHaveBeenCalled();
  });

  it("keeps the tag status in the --wait result", async () => {
    const postComment = vi.fn(async () => ({}));
    const base = fetchImpl([]);
    const wait = vi.fn(async (/** @type {any} */ url, /** @type {any} */ options) => {
      const { pathname } = new URL(url);
      if (pathname === "/repos/owner/repo/pulls/7" && options.method === "GET")
        return json({ state: "open", head: { sha: head }, mergeable: true, mergeable_state: "clean", user: { login: "a" } });
      if (pathname.endsWith("/check-runs")) return json({ check_runs: [{ name: "t", status: "completed", conclusion: "success" }] });
      if (pathname.endsWith("/statuses") || pathname.endsWith("/reviews")) return json([]);
      if (pathname === "/graphql")
        return json({ data: { repository: { pullRequest: { reviewThreads: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } } } });
      return base(url, options);
    });
    const result = await runPr([...args, "--wait"], ctx, deps({
      fetchImpl: wait, postComment, sleep: async () => {}, now: () => 0,
      coderabbitConfig: { ...config, repos: ["owner/repo"] },
    }));
    expect((/** @type {any} */ (result.data)).coderabbit).toBe("posted");
  });
});
