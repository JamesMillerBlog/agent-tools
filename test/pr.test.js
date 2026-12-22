// @ts-check
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  APP_LOGIN,
  createAttestation,
  generateKeyPair,
  issueCert,
  verifyAttestation,
} from "../src/lib/attest.js";
import { run as runPr, renderBody } from "../src/commands/pr.js";
import { checkBody } from "../src/lib/pr-body.js";
import { createGitHub, readToken } from "../src/lib/github.js";
import { runCli } from "../src/cli.js";
import { goodBody, goodSections, sectionArgs } from "./fixtures/pr-body.js";

// Existing suites exercise PR flow only; privacy has its own suite (privacy.test.js)
// plus the pr integration cases at the end of this file.
const run = (
  /** @type {any} */ args,
  /** @type {any} */ context,
  /** @type {any} */ deps = {},
) => runPr(args, context, { privacy: async () => {}, ...deps });
const cwd = fileURLToPath(new URL("./fixtures/repo", import.meta.url));
const head = "a".repeat(40);
const other = "b".repeat(40);
const ctx = {
  cwd,
  env: { GH_TOKEN: "stub-token" },
  json: true,
  stdout: vi.fn(),
  stderr: vi.fn(),
};
const missingToken = async () => {
  throw Object.assign(new Error("not found"), { code: "ENOENT" });
};
/** @typedef {{path:string,search:URLSearchParams,method:string,body:any}} Request */
/** @typedef {{request?:(request:Request)=>Response|undefined}} Overrides */
/** @template T @param {T|null|undefined} value @returns {T} */
function required(value) {
  if (value == null) throw new Error("Expected fixture value");
  return value;
}

const git = vi.fn(
  async (
    /** @type {string[]} */ args,
    /** @type {import('../src/cli.js').CommandContext} */ _context,
  ) => {
    if (args[0] === "remote") return "git@github.com:owner/repo.git";
    if (args[0] === "symbolic-ref") return "sdlc/JAM-335/demo";
    if (args[0] === "log" && args[2] === "--format=%B")
      return "feat: example\n\nTicket: JAM-335";
    if (args[0] === "log") return "feat: example";
    if (args[0] === "push") return "";
    if (args[0] === "rev-parse" && args[1] === "HEAD") return head;
    throw new Error(`Unexpected git ${args}`);
  },
);
/** @param {unknown} data @param {number} [status] */
const reply = (data, status = 200) =>
  new Response(JSON.stringify(data), { status });

/** Request-boundary fake. Unknown requests throw; no real network fallback.
 * @param {(request:Request)=>Response} handler
 */
function network(handler) {
  return vi.fn(async (/** @type {any} */ url, /** @type {any} */ options) => {
    expect(String(url).startsWith("https://api.github.com/")).toBe(true);
    expect(options.headers.Authorization).toBe("Bearer stub-token");
    expect(options.redirect).toBe("error");
    expect(options.headers["X-GitHub-Api-Version"]).toBe("2022-11-28");
    const parsed = new URL(url);
    return handler({
      path: parsed.pathname,
      search: parsed.searchParams,
      method: options.method,
      body: options.body ? JSON.parse(options.body) : undefined,
    });
  });
}

/** @param {string} state */
async function fixture(state) {
  return JSON.parse(
    await readFile(
      new URL(`./fixtures/github/pr-${state}.json`, import.meta.url),
      "utf8",
    ),
  );
}

/** @param {Record<string, unknown>} [extra] */
const openPr = (extra = {}) => ({
  state: "open",
  head: { sha: head },
  mergeable: true,
  mergeable_state: "clean",
  user: { login: "author" },
  ...extra,
});
/** Review thread as GitHub returns it: opened by a reviewer, optionally replied to.
 * @param {boolean} resolved @param {string[]} [repliers] */
const thread = (resolved, repliers = ["author"], id = 1) => ({
  isResolved: resolved,
  comments: {
    nodes: [
      {
        url: `https://github.com/owner/repo/pull/7#discussion_r${id}`,
        author: { login: "reviewer" },
      },
      ...repliers.map((login) => ({
        url: `https://github.com/owner/repo/pull/7#discussion_r${id}0`,
        author: { login },
      })),
    ],
  },
});

/** @param {any} state @param {Overrides} [overrides] */
function waitNetwork(state, overrides = {}) {
  return network((request) => {
    const { path, method, body, search } = request;
    if (overrides.request) {
      const response = overrides.request(request);
      if (response) return response;
    }
    if (method === "GET" && path === "/repos/owner/repo/pulls/7")
      return reply(openPr());
    if (path.endsWith("/pulls/7/reviews")) return reply([]);
    if (path.endsWith("/check-runs")) {
      expect(search.get("filter")).toBe("latest");
      expect(search.get("per_page")).toBe("100");
      return reply({ check_runs: state.check_runs });
    }
    if (path.endsWith("/statuses")) return reply([]);
    if (path === "/graphql") {
      expect(body.variables).toMatchObject({
        owner: "owner",
        name: "repo",
        number: 7,
      });
      expect(body.query).toContain("isResolved");
      return reply({
        data: {
          repository: {
            pullRequest: {
              reviewThreads: {
                nodes: [thread(state.resolved)],
                pageInfo: { hasNextPage: false, endCursor: null },
              },
            },
          },
        },
      });
    }
    throw new Error(`Unexpected ${method} ${path}`);
  });
}

/** @param {string[]} args @param {typeof fetch} fetchImpl @param {Parameters<typeof run>[2]} [extra] */
function invoke(args, fetchImpl, extra = {}) {
  return run(args, ctx, {
    fetchImpl,
    git,
    readTokenFile: missingToken,
    readAttestFile: missingToken,
    ...extra,
  });
}

const openArgs = [
  "open",
  "--ticket",
  "JAM-335",
  "--reqs",
  "REQ-TOOLS-02",
  "REQ-SDLC-07",
  ...sectionArgs,
];
/** @param {Overrides} [overrides] */
function openNetwork(overrides = {}) {
  return network((request) => {
    const { path, method, body } = request;
    if (overrides.request) {
      const response = overrides.request(request);
      if (response) return response;
    }
    if (path === "/repos/owner/repo" && method === "GET")
      return reply({ default_branch: "main" });
    if (path === "/repos/owner/repo/pulls" && method === "GET")
      return reply([]);
    if (path === "/repos/owner/repo/pulls" && method === "POST")
      return reply({ number: 7, body: body.body }, 201);
    if (path === "/repos/owner/repo/pulls/7" && method === "PATCH")
      return reply({ number: 7 });
    if (path.endsWith("/git/ref/heads/sdlc-proofs"))
      return reply({ message: "Not Found" }, 404);
    if (
      path.endsWith("/git/blobs") ||
      path.endsWith("/git/trees") ||
      path.endsWith("/git/commits")
    )
      return reply({ sha: other }, 201);
    if (path.endsWith("/git/refs") && method === "POST")
      return reply({ ref: body.ref }, 201);
    throw new Error(`Unexpected ${method} ${path}`);
  });
}

describe("REQ-TOOLS-02 AC-1 PR open and proofs", () => {
  it("preserves every template heading, pushes feature branch, opens REST PR and uploads binary proof to an orphan branch", async () => {
    const api = openNetwork();
    const result = await invoke(
      [
        ...openArgs,
        "--proof",
        ".github/pull_request_template.md",
        "--base",
        "s0/token",
      ],
      api,
    );
    expect(result.exitCode).toBe(0);
    const requests = api.mock.calls.map(([url, options]) => ({
      url,
      method: options.method,
      body: options.body && JSON.parse(options.body),
    }));
    const created = required(
      requests.find(
        (req) => req.url.endsWith("/pulls") && req.method === "POST",
      ),
    );
    expect(created.body).toMatchObject({
      title: "feat: example",
      head: "sdlc/JAM-335/demo",
      base: "s0/token",
    });
    const filled = required(requests.find((req) => req.method === "PATCH")).body
      .body;
    const template = await readFile(
      `${cwd}/.github/pull_request_template.md`,
      "utf8",
    );
    for (const heading of required(template.match(/^#+ .+$/gm)))
      expect(filled).toContain(heading);
    expect(filled).toContain("<!-- sdlc:pr v1 -->");
    expect(filled).toContain("https://linear.app/issue/JAM-335");
    expect(filled).toContain("REQ-TOOLS-02, REQ-SDLC-07");
    expect(filled).toContain(
      `https://github.com/owner/repo/blob/${other}/7/pull_request_template.md`,
    );
    expect(git).toHaveBeenCalledWith(
      ["push", "--", "origin", "HEAD:refs/heads/sdlc/JAM-335/demo"],
      ctx,
    );
    expect(
      required(requests.find((req) => req.url.endsWith("/git/commits"))).body
        .parents,
    ).toEqual([]);
    expect(
      required(requests.find((req) => req.url.endsWith("/git/refs"))).body.ref,
    ).toBe("refs/heads/sdlc-proofs");
    expect(
      required(requests.find((req) => req.url.endsWith("/git/trees"))).body
        .tree[0].path,
    ).toBe("7/pull_request_template.md");
    const blob = required(
      requests.find((req) => req.url.endsWith("/git/blobs")),
    ).body;
    expect(blob.encoding).toBe("base64");
    expect(Buffer.from(blob.content, "base64").toString()).toBe(template);
  });

  it("keeps legacy containment JSON supplementary without manufacturing requirement evidence", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sdlc-json-attachment-"));
    try {
      const path = join(dir, "containment.json");
      await writeFile(
        path,
        JSON.stringify({ schemaVersion: 1, kind: "containment" }, null, 2),
      );
      const api = openNetwork();
      const result = await invoke([...openArgs, "--proof", path], api);
      expect(result.exitCode).toBe(0);
      const updates = api.mock.calls.map(([, options]) =>
        options.body ? JSON.parse(options.body) : null,
      );
      const filled = updates.findLast(
        (body) => typeof body?.body === "string",
      )?.body;
      expect(filled).toContain(`/7/containment.json`);
      expect(filled).not.toContain("### PR Artifacts");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("scopes an explicit lease to this existing PR branch only", async () => {
    const api = openNetwork({
      request: ({ path, method }) => {
        if (path === "/repos/owner/repo/pulls" && method === "GET")
          return reply([{ number: 7, head: { sha: other }, body: goodBody }]);
      },
    });
    expect((await invoke([...openArgs, "--lease", other], api)).exitCode).toBe(
      0,
    );
    expect(git).toHaveBeenCalledWith(
      [
        "push",
        `--force-with-lease=refs/heads/sdlc/JAM-335/demo:${other}`,
        "--",
        "origin",
        "HEAD:refs/heads/sdlc/JAM-335/demo",
      ],
      ctx,
    );
  });
  it("refuses a stale or malformed lease before any push", async () => {
    const before = git.mock.calls.filter(([args]) => args[0] === "push").length;
    const api = openNetwork({
      request: ({ path, method }) => {
        if (path === "/repos/owner/repo/pulls" && method === "GET")
          return reply([{ number: 7, head: { sha: other }, body: goodBody }]);
      },
    });
    const result = await invoke([...openArgs, "--lease", head], api);
    expect(result.exitCode).toBe(2);
    expect(result.errors).toContain(
      "Lease does not match the existing PR branch head",
    );
    expect(
      (await invoke([...openArgs, "--lease", "refs/heads/main"], api)).exitCode,
    ).toBe(2);
    expect(git.mock.calls.filter(([args]) => args[0] === "push")).toHaveLength(
      before,
    );
  });
  it("replaces this PR's earlier proof files and leaves other PRs alone", async () => {
    const api = openNetwork({
      request: ({ path, method }) => {
        if (path.endsWith("/git/ref/heads/sdlc-proofs"))
          return reply({ object: { sha: head } });
        if (path.endsWith(`/git/commits/${head}`))
          return reply({ tree: { sha: head } });
        if (path.endsWith(`/git/trees/${head}`))
          return reply({
            tree: [
              { path: "7", type: "tree", sha: other },
              { path: "8", type: "tree", sha: head },
            ],
          });
        if (path.endsWith(`/git/trees/${other}`))
          return reply({
            tree: [
              { path: "old-record.json", type: "blob", sha: head },
              { path: "pull_request_template.md", type: "blob", sha: head },
            ],
          });
        if (path.endsWith("/git/refs/heads/sdlc-proofs") && method === "PATCH")
          return reply({});
      },
    });
    expect(
      (
        await invoke(
          [...openArgs, "--proof", ".github/pull_request_template.md"],
          api,
        )
      ).exitCode,
    ).toBe(0);
    const tree = JSON.parse(
      required(
        api.mock.calls.find(
          ([url, options]) =>
            url.endsWith("/git/trees") && options.method === "POST",
        ),
      )[1].body,
    ).tree;
    expect(tree.map((/** @type {any} */ entry) => entry.path)).toEqual([
      "7/pull_request_template.md",
      "7/old-record.json",
    ]);
    expect(tree[1].sha).toBeNull();
  });

  it("updates proof branch without force and preserves other proof files through base_tree", async () => {
    const api = openNetwork({
      request: ({ path, method }) => {
        if (path.endsWith("/git/ref/heads/sdlc-proofs"))
          return reply({ object: { sha: head } });
        if (path.endsWith(`/git/commits/${head}`))
          return reply({ tree: { sha: head } });
        if (path.includes("/git/trees/")) return reply({ tree: [] });
        if (path.endsWith("/git/refs/heads/sdlc-proofs") && method === "PATCH")
          return reply({});
      },
    });
    expect(
      (
        await invoke(
          [...openArgs, "--proof", ".github/pull_request_template.md"],
          api,
        )
      ).exitCode,
    ).toBe(0);
    const payload = (/** @type {string} */ suffix) =>
      JSON.parse(
        required(
          api.mock.calls.find(
            ([url, options]) =>
              url.endsWith(suffix) && options.method === "POST",
          ),
        )[1].body,
      );
    expect(payload("/git/trees").base_tree).toBe(head);
    expect(payload("/git/commits").parents).toEqual([head]);
    const update = required(
      api.mock.calls.find(([url]) =>
        url.endsWith("/git/refs/heads/sdlc-proofs"),
      ),
    );
    expect(JSON.parse(update[1].body)).toEqual({ sha: other, force: false });
  });

  it.each([409, 422])(
    "fails safely when orphan ref creation races (HTTP %i)",
    async (status) => {
      const api = openNetwork({
        request: ({ path, method }) =>
          path.endsWith("/git/refs") && method === "POST"
            ? reply({}, status)
            : undefined,
      });
      const result = await invoke(
        [...openArgs, "--proof", ".github/pull_request_template.md"],
        api,
      );
      expect(result.exitCode).toBe(1);
      expect(result.data).toMatchObject({ number: 7 });
      expect(
        api.mock.calls.some(([, options]) => options.method === "PATCH"),
      ).toBe(false);
    },
  );

  it("does not treat missing existing proof commit as absent proof branch", async () => {
    const api = openNetwork({
      request: ({ path }) => {
        if (path.endsWith("/git/ref/heads/sdlc-proofs"))
          return reply({ object: { sha: head } });
        if (path.endsWith(`/git/commits/${head}`)) return reply({}, 404);
      },
    });
    expect(
      (
        await invoke(
          [...openArgs, "--proof", ".github/pull_request_template.md"],
          api,
        )
      ).exitCode,
    ).toBe(1);
    expect(
      api.mock.calls.some(
        ([url, options]) =>
          url.endsWith("/git/refs") && options.method === "POST",
      ),
    ).toBe(false);
  });

  it("reuses existing PR and keeps author prose instead of recreating it", async () => {
    const api = openNetwork({
      request: ({ path, method }) =>
        path.endsWith("/pulls") && method === "GET"
          ? reply([
              {
                number: 7,
                body: "Human summary\n\n<!-- sdlc:pr v1 -->old<!-- /sdlc:pr -->\nHuman footer",
              },
            ])
          : undefined,
    });
    expect((await invoke(openArgs, api)).exitCode).toBe(0);
    expect(
      api.mock.calls.some(
        ([url, options]) => url.endsWith("/pulls") && options.method === "POST",
      ),
    ).toBe(false);
    const body = JSON.parse(
      required(
        api.mock.calls.find(([, options]) => options.method === "PATCH"),
      )[1].body,
    ).body;
    expect(body.startsWith("Human summary")).toBe(true);
    expect(body).toContain("\nHuman footer");
    expect(body.endsWith(`${sectionArgs[5]}\n`)).toBe(true);
    expect(body).not.toContain("old");
  });

  it("recovers a duplicate-create race using matching head/base lookup", async () => {
    let lookups = 0;
    const api = openNetwork({
      request: ({ path, method }) => {
        if (path.endsWith("/pulls") && method === "GET")
          return reply(
            ++lookups === 1 ? [] : [{ number: 7, body: "Concurrent PR" }],
          );
        if (path.endsWith("/pulls") && method === "POST") return reply({}, 422);
      },
    });
    expect((await invoke(openArgs, api)).exitCode).toBe(0);
    expect(lookups).toBe(2);
  });

  it("fails closed on proof upload error, reports opened PR and never echoes upstream body", async () => {
    const api = openNetwork({
      request: ({ path }) =>
        path.endsWith("/git/blobs")
          ? reply({ message: "SENSITIVE_SENTINEL" }, 403)
          : undefined,
    });
    const result = await invoke(
      [...openArgs, "--proof", ".github/pull_request_template.md"],
      api,
    );
    expect(result.exitCode).toBe(1);
    expect(result.data).toMatchObject({ number: 7 });
    expect(JSON.stringify(result)).not.toContain("SENSITIVE_SENTINEL");
    expect(
      api.mock.calls.some(([, options]) => options.method === "PATCH"),
    ).toBe(false);
  });

  it.each(["main", "master", "sdlc-proofs", ""])(
    "refuses unsafe/detached branch %j before any push",
    async (branch) => {
      const runGit = vi.fn(async (args, context) =>
        args[0] === "symbolic-ref" ? branch : git(args, context),
      );
      expect(
        (await invoke(openArgs, openNetwork(), { git: runGit })).exitCode,
      ).toBe(2);
      expect(runGit.mock.calls.some(([args]) => args[0] === "push")).toBe(
        false,
      );
    },
  );

  it("rejects duplicate proof names before pushing", async () => {
    const runGit = vi.fn(git);
    expect(
      (
        await invoke(
          [
            ...openArgs,
            "--proof",
            ".github/pull_request_template.md",
            ".github/pull_request_template.md",
          ],
          openNetwork(),
          { git: runGit },
        )
      ).exitCode,
    ).toBe(2);
    expect(runGit.mock.calls.some(([args]) => args[0] === "push")).toBe(false);
  });

  it("supports --wait after opening", async () => {
    const open = openNetwork();
    const wait = waitNetwork(await fixture("green-resolved"));
    const api = async (/** @type {any} */ url, /** @type {any} */ options) =>
      (/\/pulls\/7$/.test(url) && options.method === "GET") ||
      url.includes("/check-runs") ||
      url.includes("/statuses") ||
      url.includes("/reviews") ||
      url.endsWith("/graphql")
        ? wait(url, options)
        : open(url, options);
    expect((await invoke([...openArgs, "--wait"], api)).exitCode).toBe(0);
  });
});

describe("template section safety", () => {
  it.each([
    "## Summary\n",
    "## Summary\n<!-- sdlc:pr v1 -->\n### Proof links\n",
    "Before\n<!-- sdlc:pr v1 -->old<!-- /sdlc:pr -->\nAfter",
  ])("is idempotent and preserves external prose", (template) => {
    const first = renderBody(template, "JAM-335", ["REQ-TOOLS-02"], []);
    expect(renderBody(first, "JAM-335", ["REQ-TOOLS-02"], [])).toBe(first);
    expect(first.match(/<!-- sdlc:pr v1 -->/g)).toHaveLength(1);
    if (template.includes("### Proof links"))
      expect(first).toContain("### Proof links");
  });
  it.each([
    "<!-- /sdlc:pr -->",
    "<!-- sdlc:pr v1 --><!-- sdlc:pr v1 -->",
    "<!-- /sdlc:pr --><!-- sdlc:pr v1 -->",
  ])("rejects malformed marker pairs", (template) => {
    expect(() => renderBody(template, "JAM-335", ["REQ-TOOLS-02"], [])).toThrow(
      "template markers",
    );
  });
});

describe("REQ-TOOLS-03 AC-1 fail-closed shepherd", () => {
  it.each([
    ["pending", 3],
    ["red", 1],
    ["green-unresolved", 1],
    ["green-resolved", 0],
  ])("%s returns %i", async (state, code) => {
    const result = await invoke(
      ["shepherd", "7", "--timeout", "0"],
      waitNetwork(await fixture(state)),
    );
    expect(result.exitCode).toBe(code);
    expect(/** @type {{checks:unknown[]}} */ (result.data).checks).toHaveLength(
      1,
    );
  });

  it.each([
    "cancelled",
    "timed_out",
    "stale",
    "action_required",
    "startup_failure",
    "unknown",
    null,
  ])("does not pass conclusion %j", async (conclusion) => {
    const state = await fixture("green-resolved");
    state.check_runs[0].conclusion = conclusion;
    expect(
      (await invoke(["shepherd", "7", "--timeout", "0"], waitNetwork(state)))
        .exitCode,
    ).toBe(1);
  });
  it.each(["success", "neutral", "skipped"])(
    "accepts conclusion %s",
    async (conclusion) => {
      const state = await fixture("green-resolved");
      state.check_runs[0].conclusion = conclusion;
      expect(
        (await invoke(["shepherd", "7"], waitNetwork(state))).exitCode,
      ).toBe(0);
    },
  );

  it("does not pass zero checks", async () => {
    expect(
      (
        await invoke(
          ["shepherd", "7", "--timeout", "0"],
          waitNetwork({ check_runs: [], resolved: true }),
        )
      ).exitCode,
    ).toBe(3);
  });

  it("polls deterministically from pending to green", async () => {
    let now = 0;
    let polls = 0;
    const api = waitNetwork(await fixture("green-resolved"), {
      request: ({ path }) => {
        if (path.endsWith("/check-runs") && ++polls === 1)
          return reply({
            check_runs: [{ name: "gate", status: "queued", conclusion: null }],
          });
      },
    });
    const sleep = vi.fn(async (ms) => {
      now += ms;
    });
    expect(
      (
        await invoke(
          ["shepherd", "7", "--timeout", "2", "--interval", "1"],
          api,
          { now: () => now, sleep },
        )
      ).exitCode,
    ).toBe(0);
    expect(sleep).toHaveBeenCalledExactlyOnceWith(1000);
  });

  it("does not certify a changed head", async () => {
    let gets = 0;
    const api = waitNetwork(await fixture("green-resolved"), {
      request: ({ path }) =>
        path.endsWith("/pulls/7")
          ? reply(openPr({ head: { sha: ++gets % 2 ? head : other } }))
          : undefined,
    });
    expect(
      (await invoke(["shepherd", "7", "--timeout", "0"], api)).exitCode,
    ).toBe(3);
  });

  it("paginates check runs and fails on a red check on page 2", async () => {
    const api = waitNetwork(await fixture("green-resolved"), {
      request: ({ path, search }) => {
        if (path.endsWith("/check-runs"))
          return reply({
            check_runs:
              search.get("page") === "1"
                ? Array.from({ length: 100 }, (_, i) => ({
                    name: `check-${i}`,
                    status: "completed",
                    conclusion: "success",
                  }))
                : [{ name: "red", status: "completed", conclusion: "failure" }],
          });
      },
    });
    const result = await invoke(["shepherd", "7"], api);
    expect(result.exitCode).toBe(1);
    expect(/** @type {{checks:unknown[]}} */ (result.data).checks).toHaveLength(
      101,
    );
  });

  it("paginates review threads and fails on an unresolved thread on page 2", async () => {
    const api = waitNetwork(await fixture("green-resolved"), {
      request: ({ path, body }) => {
        if (path === "/graphql")
          return reply({
            data: {
              repository: {
                pullRequest: {
                  reviewThreads: body.variables.cursor
                    ? {
                        nodes: [thread(false)],
                        pageInfo: { hasNextPage: false },
                      }
                    : {
                        nodes: [thread(true)],
                        pageInfo: { hasNextPage: true, endCursor: "next" },
                      },
                },
              },
            },
          });
      },
    });
    expect((await invoke(["shepherd", "7"], api)).exitCode).toBe(1);
    expect(
      api.mock.calls.filter(([url]) => url.endsWith("/graphql")),
    ).toHaveLength(2);
  });

  it.each([
    { errors: [{ message: "SECRET" }] },
    { data: {} },
    { data: { repository: { pullRequest: null } } },
  ])("fails closed on partial/error GraphQL payload", async (payload) => {
    const api = waitNetwork(await fixture("green-resolved"), {
      request: ({ path }) => (path === "/graphql" ? reply(payload) : undefined),
    });
    const result = await invoke(["shepherd", "7"], api);
    expect(result.exitCode).toBe(1);
    expect(JSON.stringify(result)).not.toContain("SECRET");
  });

  it("READY names status and empty outstanding list", async () => {
    const result = await invoke(
      ["shepherd", "7"],
      waitNetwork(await fixture("green-resolved")),
    );
    expect(result.data).toMatchObject({
      status: "READY",
      outstanding: {
        failedChecks: [],
        pendingChecks: [],
        threads: [],
        conflict: false,
        changesRequested: [],
      },
    });
  });

  it("names failed checks", async () => {
    const result = await invoke(
      ["shepherd", "7"],
      waitNetwork(await fixture("red")),
    );
    expect(result.exitCode).toBe(1);
    expect(result.errors[0]).toContain("failed checks: gate");
    expect(result.data).toMatchObject({
      status: "NOT READY",
      outstanding: { failedChecks: ["gate"] },
    });
  });

  it("links unresolved threads", async () => {
    const result = await invoke(
      ["shepherd", "7"],
      waitNetwork(await fixture("green-unresolved")),
    );
    expect(result.exitCode).toBe(1);
    expect(result.errors[0]).toContain(
      "https://github.com/owner/repo/pull/7#discussion_r1 (unresolved)",
    );
  });

  it("fails a resolved thread nobody replied to, but accepts one the author opened", async () => {
    const unreplied = waitNetwork(await fixture("green-resolved"), {
      request: ({ path }) =>
        path === "/graphql"
          ? reply({
              data: {
                repository: {
                  pullRequest: {
                    reviewThreads: {
                      nodes: [thread(true, [], 3)],
                      pageInfo: { hasNextPage: false },
                    },
                  },
                },
              },
            })
          : undefined,
    });
    const result = await invoke(["shepherd", "7"], unreplied);
    expect(result.exitCode).toBe(1);
    expect(result.errors[0]).toContain("discussion_r3 (no reply)");
    const own = {
      isResolved: true,
      comments: {
        nodes: [
          {
            url: "https://github.com/owner/repo/pull/7#discussion_r4",
            author: { login: "author" },
          },
        ],
      },
    };
    const authored = waitNetwork(await fixture("green-resolved"), {
      request: ({ path }) =>
        path === "/graphql"
          ? reply({
              data: {
                repository: {
                  pullRequest: {
                    reviewThreads: {
                      nodes: [own],
                      pageInfo: { hasNextPage: false },
                    },
                  },
                },
              },
            })
          : undefined,
    });
    expect((await invoke(["shepherd", "7"], authored)).exitCode).toBe(0);
  });

  it.each([
    [{ mergeable: false, mergeable_state: "dirty" }],
    [{ mergeable: null, mergeable_state: "dirty" }],
  ])("reports merge conflict %j", async (extra) => {
    const result = await invoke(
      ["shepherd", "7"],
      waitNetwork(await fixture("green-resolved"), {
        request: ({ path }) =>
          path.endsWith("/pulls/7") ? reply(openPr(extra)) : undefined,
      }),
    );
    expect(result.exitCode).toBe(1);
    expect(result.errors[0]).toContain("merge conflict");
    expect(result.data).toMatchObject({ outstanding: { conflict: true } });
  });

  it("treats unknown mergeability as pending, then READY once computed", async () => {
    expect(
      (
        await invoke(
          ["shepherd", "7", "--timeout", "0"],
          waitNetwork(await fixture("green-resolved"), {
            request: ({ path }) =>
              path.endsWith("/pulls/7")
                ? reply(openPr({ mergeable: null, mergeable_state: "unknown" }))
                : undefined,
          }),
        )
      ).exitCode,
    ).toBe(3);
    let now = 0;
    let gets = 0;
    const api = waitNetwork(await fixture("green-resolved"), {
      request: ({ path }) =>
        path.endsWith("/pulls/7")
          ? reply(openPr(++gets <= 2 ? { mergeable: null } : {}))
          : undefined,
    });
    expect(
      (
        await invoke(
          ["shepherd", "7", "--timeout", "5", "--interval", "1"],
          api,
          {
            now: () => now,
            sleep: async (ms) => {
              now += ms;
            },
          },
        )
      ).exitCode,
    ).toBe(0);
  });

  const review = (
    /** @type {string} */ login,
    /** @type {string} */ state,
  ) => ({ user: { login }, state });
  it("reports reviewers with changes requested", async () => {
    const api = waitNetwork(await fixture("green-resolved"), {
      request: ({ path }) =>
        path.endsWith("/reviews")
          ? reply([
              review("alice", "CHANGES_REQUESTED"),
              review("bob", "APPROVED"),
              review("carol", "COMMENTED"),
            ])
          : undefined,
    });
    const result = await invoke(["shepherd", "7"], api);
    expect(result.exitCode).toBe(1);
    expect(result.errors[0]).toContain("changes requested by: alice");
    expect(result.errors[0]).not.toContain("bob");
  });

  it.each([["APPROVED"], ["DISMISSED"]])(
    "later %s clears an earlier changes-requested review; COMMENTED does not",
    async (state) => {
      const clear = waitNetwork(await fixture("green-resolved"), {
        request: ({ path }) =>
          path.endsWith("/reviews")
            ? reply([
                review("alice", "CHANGES_REQUESTED"),
                review("alice", state),
              ])
            : undefined,
      });
      expect((await invoke(["shepherd", "7"], clear)).exitCode).toBe(0);
      const kept = waitNetwork(await fixture("green-resolved"), {
        request: ({ path }) =>
          path.endsWith("/reviews")
            ? reply([
                review("alice", "CHANGES_REQUESTED"),
                review("alice", "COMMENTED"),
              ])
            : undefined,
      });
      expect((await invoke(["shepherd", "7"], kept)).exitCode).toBe(1);
    },
  );

  it("reports every outstanding reason together", async () => {
    const api = waitNetwork(await fixture("red"), {
      request: ({ path }) =>
        path.endsWith("/pulls/7")
          ? reply(openPr({ mergeable: false, mergeable_state: "dirty" }))
          : path.endsWith("/reviews")
            ? reply([review("alice", "CHANGES_REQUESTED")])
            : path === "/graphql"
              ? reply({
                  data: {
                    repository: {
                      pullRequest: {
                        reviewThreads: {
                          nodes: [thread(false)],
                          pageInfo: { hasNextPage: false },
                        },
                      },
                    },
                  },
                })
              : undefined,
    });
    const result = await invoke(["shepherd", "7"], api);
    for (const part of [
      "failed checks: gate",
      "merge conflict",
      "discussion_r1 (unresolved)",
      "changes requested by: alice",
    ])
      expect(result.errors[0]).toContain(part);
  });

  it("paginates reviews", async () => {
    const api = waitNetwork(await fixture("green-resolved"), {
      request: ({ path, search }) =>
        path.endsWith("/reviews")
          ? reply(
              search.get("page") === "1"
                ? Array.from({ length: 100 }, () => review("bob", "APPROVED"))
                : [review("alice", "CHANGES_REQUESTED")],
            )
          : undefined,
    });
    expect((await invoke(["shepherd", "7"], api)).exitCode).toBe(1);
  });

  it("the old wait subcommand is gone: usage error, no I/O", async () => {
    const api = network(() => {
      throw new Error("must not request");
    });
    expect((await invoke(["wait", "7"], api)).exitCode).toBe(2);
    expect(api).not.toHaveBeenCalled();
  });

  it("honors latest legacy commit status, not historical failures", async () => {
    const api = waitNetwork(await fixture("green-resolved"), {
      request: ({ path }) =>
        path.endsWith("/statuses")
          ? reply([
              { context: "legacy", state: "success" },
              { context: "legacy", state: "failure" },
            ])
          : undefined,
    });
    const result = await invoke(["shepherd", "7"], api);
    expect(result.exitCode).toBe(0);
    expect(/** @type {{checks:unknown[]}} */ (result.data).checks).toHaveLength(
      2,
    );
  });

  it.each(["pending", "failure", "error"])(
    "honors non-green legacy commit status %s",
    async (state) => {
      const api = waitNetwork(await fixture("green-resolved"), {
        request: ({ path }) =>
          path.endsWith("/statuses")
            ? reply([{ context: "legacy", state }])
            : undefined,
      });
      expect(
        (await invoke(["shepherd", "7", "--timeout", "0"], api)).exitCode,
      ).toBe(state === "pending" ? 3 : 1);
    },
  );
});

describe("REQ-SDLC-07 AC-2 PR contract, credentials and errors", () => {
  const bare = ["open", "--ticket", "JAM-335", "--reqs", "REQ-TOOLS-02"];
  it.each([
    [
      [],
      /Summary: not provided.*Verification: not provided.*Risks: not provided/s,
    ],
    [
      ["--summary", "TBD", "--verification", "None", "--risks", "N/A"],
      /Summary: "TBD" is a placeholder.*Verification: "None" is a placeholder.*Risks: "None" needs a reason/s,
    ],
    [
      [
        "--summary",
        "<!-- x -->",
        "--verification",
        sectionArgs[3],
        "--risks",
        sectionArgs[5],
      ],
      /Summary: section is empty/,
    ],
    [
      ["--summary", sectionArgs[1], "--verification", sectionArgs[3]],
      /Risks: not provided/,
    ],
  ])(
    "refuses to open with empty or placeholder body text %j",
    async (flags, message) => {
      const api = network(() => {
        throw new Error("must not request");
      });
      const result = await invoke([...bare, ...flags], api);
      expect(result.exitCode).toBe(2);
      expect([result.errors].flat().join()).toMatch(message);
      expect(api).not.toHaveBeenCalled();
    },
  );
  it("writes --summary/--verification/--risks into the created PR body, which passes the gate rules", async () => {
    const api = openNetwork();
    expect((await invoke(openArgs, api)).exitCode).toBe(0);
    const created = JSON.parse(
      required(
        api.mock.calls.find(
          ([url, options]) =>
            url.endsWith("/pulls") && options.method === "POST",
        ),
      )[1].body,
    ).body;
    expect(checkBody(created)).toEqual({ ok: true, problems: [] });
    expect(created).toContain(sectionArgs[1]);
    expect(created).toContain(sectionArgs[3]);
  });
  it("reads sections from --body-file and lets flags win", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sdlc-bodyfile-"));
    try {
      const file = join(dir, "body.md");
      await writeFile(
        file,
        `## Summary\n\nSummary written only in the body file.\n\n## Verification\n\n${sectionArgs[3]}\n\n## Risks\n\n${sectionArgs[5]}\n`,
      );
      const api = openNetwork();
      expect(
        (
          await invoke(
            [
              ...bare,
              "--body-file",
              file,
              "--risks",
              "Rollout needs a restart of the worker.",
            ],
            api,
          )
        ).exitCode,
      ).toBe(0);
      const created = JSON.parse(
        required(
          api.mock.calls.find(
            ([url, options]) =>
              url.endsWith("/pulls") && options.method === "POST",
          ),
        )[1].body,
      ).body;
      expect(created).toContain("Summary written only in the body file.");
      expect(created).toContain("Rollout needs a restart of the worker.");
      expect(created).not.toContain(sectionArgs[5]);
      await writeFile(file, "## Summary\n\n## Verification\n\n## Risks\n");
      expect(
        (
          await invoke(
            [...bare, "--body-file", file],
            network(() => {
              throw new Error("must not request");
            }),
          )
        ).exitCode,
      ).toBe(2);
      expect(
        (
          await invoke(
            [...bare, "--body-file", join(dir, "missing.md")],
            network(() => {
              throw new Error("must not request");
            }),
          )
        ).exitCode,
      ).toBe(2);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  it("repairs the sections of an existing PR whose body is empty (PR 52 shape)", async () => {
    const empty =
      "<!-- sdlc:pr v1 -->\n### SDLC\n<!-- /sdlc:pr -->\n\n## Summary\n\n## Verification\n\n## Risks and follow-up\n\n";
    const api = openNetwork({
      request: ({ path, method }) =>
        path.endsWith("/pulls") && method === "GET"
          ? reply([{ number: 7, body: empty }])
          : undefined,
    });
    expect((await invoke(openArgs, api)).exitCode).toBe(0);
    const patched = JSON.parse(
      required(
        api.mock.calls.find(([, options]) => options.method === "PATCH"),
      )[1].body,
    ).body;
    expect(checkBody(patched)).toEqual({ ok: true, problems: [] });
  });
  it.each([
    [],
    ["merge"],
    ["shepherd"],
    ["shepherd", "0"],
    ["shepherd", "7", "--timeout", "-1"],
    ["shepherd", "7", "--interval", "0"],
    ["open"],
    [...openArgs, "--wat"],
    [...openArgs, "--base"],
    [...openArgs, "--ticket", "JAM-1"],
  ])("rejects usage %j before I/O", async (...args) => {
    const api = network(() => {
      throw new Error("must not request");
    });
    expect((await invoke(args, api)).exitCode).toBe(2);
    expect(api).not.toHaveBeenCalled();
  });

  it.each([
    ["green-resolved", 0],
    ["pending", 3],
    ["red", 1],
  ])("router emits one JSON envelope for %s", async (state, code) => {
    let stdout = "";
    let stderr = "";
    const api = waitNetwork(await fixture(state));
    const exit = await runCli(
      ["pr", "shepherd", "7", "--timeout", "0", "--json"],
      {
        cwd,
        env: ctx.env,
        stdout: (text) => {
          stdout += text;
        },
        stderr: (text) => {
          stderr += text;
        },
        loadCommand: async () => ({
          run: (args, context) =>
            run(args, context, {
              git,
              fetchImpl: api,
              readTokenFile: missingToken,
            }),
        }),
      },
    );
    expect(exit).toBe(code);
    expect(stdout.trim().split("\n")).toHaveLength(1);
    expect(JSON.parse(stdout)).toMatchObject({
      ok: code === 0,
      command: "pr",
      data: { number: 7 },
    });
    expect(stderr).toBe("");
    expect(stdout).not.toContain("stub-token");
  });

  it("human output includes per-check table and pending diagnostic", async () => {
    let stdout = "";
    let stderr = "";
    const api = waitNetwork(await fixture("pending"));
    const exit = await runCli(["pr", "shepherd", "7", "--timeout", "0"], {
      cwd,
      env: ctx.env,
      stdout: (text) => {
        stdout += text;
      },
      stderr: (text) => {
        stderr += text;
      },
      loadCommand: async () => ({
        run: (args, context) =>
          run(args, context, {
            git,
            fetchImpl: api,
            readTokenFile: missingToken,
          }),
      }),
    });
    expect(exit).toBe(3);
    expect(JSON.parse(stdout).checks[0].name).toBe("gate");
    expect(stderr).toContain("pending at timeout");
  });

  it("uses token file ahead of GH_TOKEN, fallback only when absent", async () => {
    expect(await readToken(ctx.env, async () => "file-token\n")).toBe(
      "file-token",
    );
    expect(await readToken(ctx.env, missingToken)).toBe("stub-token");
    await expect(readToken(ctx.env, async () => "")).rejects.toThrow(
      "required",
    );
    await expect(
      readToken(ctx.env, async () => {
        throw new Error("SECRET");
      }),
    ).rejects.toThrow("Cannot read worker token");
    await expect(readToken({}, missingToken)).rejects.toThrow("required");
  });

  it("sanitizes API transport errors, HTTP error payloads and malformed JSON", async () => {
    for (const fetchImpl of [
      async () => {
        throw new Error("SECRET");
      },
      async () => reply({ message: "SECRET" }, 401),
      async () => new Response("SECRET"),
    ]) {
      const result = await invoke(["shepherd", "7"], fetchImpl);
      expect(result.exitCode).toBe(1);
      expect(JSON.stringify(result)).not.toContain("SECRET");
    }
  });

  it("rejects caller-controlled API origins before fetching", async () => {
    const fetchImpl = vi.fn();
    const api = createGitHub({ token: "stub-token", fetchImpl });
    await expect(api.request("GET", "//evil.invalid")).rejects.toThrow(
      "Invalid GitHub API path",
    );
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("JAM-355 container attestation in sdlc pr", () => {
  const ca = generateKeyPair();
  const container = generateKeyPair();
  const cid = "c".repeat(64);
  const cert = issueCert({
    caPem: ca.privatePem,
    repo: "owner/repo",
    cid,
    pub: container.publicB64,
    now: Date.now(),
  });
  /** @param {string} path */
  const readAttestFile = async (path) =>
    path.endsWith("attest.key") ? container.privatePem : JSON.stringify(cert);
  const verify = (/** @type {string} */ body, headSha = head) =>
    verifyAttestation({
      body,
      repo: "owner/repo",
      head: headSha,
      author: APP_LOGIN,
      at: Date.now(),
      anchor: ca.publicB64,
    });

  it("open embeds an attestation bound to the pushed HEAD inside the managed section", async () => {
    const api = openNetwork();
    const result = await invoke(openArgs, api, { readAttestFile });
    expect(result.exitCode).toBe(0);
    expect(result.data).toMatchObject({ attested: true });
    const created = api.mock.calls
      .map(([, options]) => options)
      .find(
        (options) =>
          options.method === "POST" &&
          options.body.includes('"head":"sdlc/JAM-335/demo"'),
      );
    const body = JSON.parse(created.body).body;
    expect(verify(body)).toMatchObject({ ok: true });
    expect(body.indexOf("sdlc:attest")).toBeLessThan(
      body.indexOf("<!-- /sdlc:pr -->"),
    );
  });

  it("open outside a container has no attestation (gate will fail it)", async () => {
    const result = await invoke(openArgs, openNetwork());
    expect(result.data).toMatchObject({ attested: false });
  });

  it("attest re-signs the new head and replaces the stale block", async () => {
    const old = createAttestation({
      keyPem: container.privatePem,
      cert,
      repo: "owner/repo",
      head: "f".repeat(40),
    });
    const api = network(({ path, method, body }) => {
      if (path === "/repos/owner/repo/pulls/7" && method === "GET")
        return reply(
          openPr({
            body: `x\n<!-- sdlc:pr v1 -->\n${old}\n<!-- /sdlc:pr -->\n`,
          }),
        );
      if (path === "/repos/owner/repo/pulls/7" && method === "PATCH")
        return reply({ body: body.body });
      throw new Error(`Unexpected ${method} ${path}`);
    });
    const result = await invoke(["attest", "7"], api, { readAttestFile });
    expect(result.exitCode).toBe(0);
    const sent = JSON.parse(
      api.mock.calls.find(([, options]) => options.method === "PATCH")[1].body,
    ).body;
    expect(sent.match(/sdlc:attest/g)).toHaveLength(1);
    expect(verify(sent)).toMatchObject({ ok: true });
    expect(verify(sent, "f".repeat(40)).ok).toBe(false);
  });

  it("attest refuses when local HEAD is not the PR head (no laundering host commits)", async () => {
    const api = network(({ path, method }) => {
      if (path === "/repos/owner/repo/pulls/7" && method === "GET")
        return reply(
          openPr({
            head: { sha: "e".repeat(40) },
            body: "<!-- sdlc:pr v1 -->\n<!-- /sdlc:pr -->",
          }),
        );
      throw new Error(`Unexpected ${method} ${path}`);
    });
    const result = await invoke(["attest", "7"], api, { readAttestFile });
    expect(result.exitCode).toBe(2);
    expect(result.errors.join()).toContain("Local HEAD is not the PR head");
  });

  it("attest without a container key fails", async () => {
    const api = network(({ path, method }) =>
      reply(openPr({ body: "<!-- sdlc:pr v1 -->\n<!-- /sdlc:pr -->" })),
    );
    expect((await invoke(["attest", "7"], api)).exitCode).toBe(2);
  });

  it("attestation block passes the real secrets scan (no gitleaks false positive)", async () => {
    const block = createAttestation({
      keyPem: container.privatePem,
      cert,
      repo: "owner/repo",
      head,
    });
    const { privacyScan } = await import("../src/commands/pr.js");
    const dir = await mkdtemp(join(tmpdir(), "sdlc-terms-"));
    await writeFile(join(dir, "terms"), "zzz-synthetic-term\n", {
      mode: 0o600,
    });
    await expect(
      privacyScan(
        {
          ...ctx,
          env: { ...process.env, SDLC_PRIVATE_TERMS: join(dir, "terms") },
        },
        { body: `Ticket\n${block}\n` },
      ),
    ).resolves.toBeUndefined();
  });
});
