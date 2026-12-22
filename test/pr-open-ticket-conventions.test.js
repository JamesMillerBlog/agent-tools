// @ts-check
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  run as runPr,
  validateTicketConventions,
} from "../src/commands/pr.js";
import { resolveTrustedTicket } from "../src/lib/contract-binding.js";
import { sectionArgs } from "./fixtures/pr-body.js";

const TICKET = "JAM-359";
const missingToken = async () => {
  throw Object.assign(new Error("not found"), { code: "ENOENT" });
};

/** @param {unknown} data @param {number} [status] */
const reply = (data, status = 200) =>
  new Response(JSON.stringify(data), { status });

/** Create a real temporary git repo with template, feature branch, and commit.
 * @param {{branch: string, message: string, staged?: Record<string, string>}} opts */
async function makeRepo({ branch, message, staged = {} }) {
  const dir = await mkdtemp(join(tmpdir(), "sdlc-pr-open-ticket-"));
  const g = (/** @type {string[]} */ args) =>
    execFileSync("git", args, {
      cwd: dir,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "Test",
        GIT_AUTHOR_EMAIL: "test@example.com",
        GIT_COMMITTER_NAME: "Test",
        GIT_COMMITTER_EMAIL: "test@example.com",
      },
    }).trim();

  g(["init", "-b", "main"]);
  g(["remote", "add", "origin", "git@github.com:owner/repo.git"]);
  await mkdir(join(dir, ".github"), { recursive: true });
  await writeFile(
    join(dir, ".github/pull_request_template.md"),
    "## Summary\n\n## Verification\n\n## Risks\n",
  );
  g(["add", ".github/pull_request_template.md"]);
  g(["commit", "-m", "chore: init"]);

  g(["checkout", "-b", branch]);
  await writeFile(join(dir, "change.txt"), "hello\n");
  g(["add", "change.txt"]);
  g(["commit", "-m", message]);

  for (const [name, content] of Object.entries(staged)) {
    await writeFile(join(dir, name), content);
    g(["add", name]);
  }

  return { dir, g };
}

/** Fake GitHub network tracking PR creation/patch calls.
 * @param {{existing?: any[]}} [opts] */
function fakeGitHub({ existing = [] } = {}) {
  const calls = /** @type {{method: string, path: string, body: any}[]} */ ([]);
  const fetchImpl = vi.fn(
    async (/** @type {any} */ url, /** @type {any} */ init) => {
      const parsed = new URL(String(url));
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(init.body) : undefined;
      calls.push({ method, path: parsed.pathname, body });

      if (parsed.pathname === "/repos/owner/repo" && method === "GET")
        return reply({ default_branch: "main" });
      if (parsed.pathname === "/repos/owner/repo/pulls" && method === "GET")
        return reply(existing);
      if (parsed.pathname === "/repos/owner/repo/pulls" && method === "POST")
        return reply({ number: 42, body: body.body }, 201);
      if (parsed.pathname === "/repos/owner/repo/pulls/42" && method === "PATCH")
        return reply({ number: 42, body: body.body });
      throw new Error(`Unexpected ${method} ${parsed.pathname}`);
    },
  );
  return { fetchImpl, calls };
}

/** Wrapper that lets all real git commands run EXCEPT `git push`.
 * @param {string[]} pushes */
function interceptPush(pushes) {
  return async (
    /** @type {string[]} */ args,
    /** @type {import('../src/cli.js').CommandContext} */ ctx,
  ) => {
    if (args[0] === "push") {
      pushes.push(args.join(" "));
      return "";
    }
    return execFileSync("git", args, {
      cwd: ctx.cwd,
      encoding: "utf8",
      env: {
        ...ctx.env,
        GIT_AUTHOR_NAME: "Test",
        GIT_AUTHOR_EMAIL: "test@example.com",
        GIT_COMMITTER_NAME: "Test",
        GIT_COMMITTER_EMAIL: "test@example.com",
      },
    }).trim();
  };
}

describe("validateTicketConventions strict final-paragraph rules", () => {
  it("accepts valid branch and final-paragraph Ticket trailer", () => {
    expect(
      validateTicketConventions(
        TICKET,
        `sdlc/${TICKET}/fix`,
        `feat: add check\n\nTicket: ${TICKET}\n`,
      ),
    ).toEqual({ ok: true });
  });

  it("rejects Ticket trailer placed outside the final paragraph", () => {
    const res = validateTicketConventions(
      TICKET,
      `sdlc/${TICKET}/fix`,
      `feat: add check\n\nTicket: ${TICKET}\n\nAdditional trailing prose\n`,
    );
    expect(res.ok).toBe(false);
  });

  it("rejects duplicate Ticket trailers in the final paragraph", () => {
    const res = validateTicketConventions(
      TICKET,
      `sdlc/${TICKET}/fix`,
      `feat: add check\n\nTicket: ${TICKET}\nTicket: ${TICKET}\n`,
    );
    expect(res.ok).toBe(false);
  });

  it("rejects two different Ticket trailers in the final paragraph", () => {
    const res = validateTicketConventions(
      TICKET,
      `sdlc/${TICKET}/fix`,
      `feat: add check\n\nTicket: ${TICKET}\nTicket: JAM-999\n`,
    );
    expect(res.ok).toBe(false);
  });

  it("rejects mismatched Ticket trailer in the final paragraph", () => {
    const res = validateTicketConventions(
      TICKET,
      `sdlc/${TICKET}/fix`,
      "feat: add check\n\nTicket: JAM-999\n",
    );
    expect(res.ok).toBe(false);
  });

  it("rejects branch with wrong ticket or missing slug", () => {
    expect(
      validateTicketConventions(
        TICKET,
        "sdlc/JAM-999/fix",
        `feat: x\n\nTicket: ${TICKET}\n`,
      ).ok,
    ).toBe(false);
    expect(
      validateTicketConventions(
        TICKET,
        `sdlc/${TICKET}/`,
        `feat: x\n\nTicket: ${TICKET}\n`,
      ).ok,
    ).toBe(false);
  });
});

describe("sdlc pr open end-to-end ticket conventions", () => {
  const baseArgs = [
    "open",
    "--ticket",
    TICKET,
    "--reqs",
    "REQ-TOOLS-02",
    ...sectionArgs,
  ];

  it("renames non-sdlc branch, amends missing Ticket trailer without touching staged files, and satisfies resolveTrustedTicket", async () => {
    const { dir, g } = await makeRepo({
      branch: "feature/demo-fix",
      message: "feat: wire ticket conventions",
      staged: { "staged.txt": "keep staged\n" },
    });
    const beforeSha = g(["rev-parse", "HEAD"]);
    const pushes = /** @type {string[]} */ ([]);
    const { fetchImpl, calls } = fakeGitHub();
    try {
      const result = await runPr(
        baseArgs,
        {
          cwd: dir,
          env: { ...process.env, GH_TOKEN: "stub-token" },
          json: true,
          stdout: vi.fn(),
          stderr: vi.fn(),
        },
        {
          privacy: async () => {},
          fetchImpl,
          git: interceptPush(pushes),
          readTokenFile: missingToken,
          readAttestFile: missingToken,
        },
      );
      expect(result.exitCode).toBe(0);
      const afterSha = g(["rev-parse", "HEAD"]);
      expect(afterSha).not.toBe(beforeSha);
      const branch = g(["symbolic-ref", "--quiet", "--short", "HEAD"]);
      expect(branch).toBe(`sdlc/${TICKET}/demo-fix`);
      const commitMsg = g(["log", "-1", "--format=%B"]);
      expect(commitMsg.trimEnd().endsWith(`Ticket: ${TICKET}`)).toBe(true);
      // Staged file was not accidentally folded into the amended commit.
      expect(g(["diff", "--cached", "--name-only"])).toBe("staged.txt");
      expect(pushes).toEqual([
        `push -- origin HEAD:refs/heads/sdlc/${TICKET}/demo-fix`,
      ]);
      const created = calls.find(
        (c) => c.method === "POST" && c.path === "/repos/owner/repo/pulls",
      );
      expect(created?.body?.head).toBe(`sdlc/${TICKET}/demo-fix`);
      const patched = calls.find(
        (c) => c.method === "PATCH" && c.path === "/repos/owner/repo/pulls/42",
      );
      const finalBody = patched?.body?.body ?? created?.body?.body ?? "";
      expect(
        resolveTrustedTicket(
          { body: finalBody, head: { ref: branch } },
          { headCommitMessage: commitMsg },
        ),
      ).toEqual({ ok: true, ticket: TICKET });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("keeps HEAD SHA unchanged when final-paragraph Ticket trailer is already present", async () => {
    const { dir, g } = await makeRepo({
      branch: `sdlc/${TICKET}/already-good`,
      message: `feat: already good\n\nTicket: ${TICKET}`,
    });
    const beforeSha = g(["rev-parse", "HEAD"]);
    const pushes = /** @type {string[]} */ ([]);
    const { fetchImpl } = fakeGitHub();
    try {
      const result = await runPr(
        baseArgs,
        {
          cwd: dir,
          env: { ...process.env, GH_TOKEN: "stub-token" },
          json: true,
          stdout: vi.fn(),
          stderr: vi.fn(),
        },
        {
          privacy: async () => {},
          fetchImpl,
          git: interceptPush(pushes),
          readTokenFile: missingToken,
          readAttestFile: missingToken,
        },
      );
      expect(result.exitCode).toBe(0);
      expect(g(["rev-parse", "HEAD"])).toBe(beforeSha);
      expect(pushes).toEqual([
        `push -- origin HEAD:refs/heads/sdlc/${TICKET}/already-good`,
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("fails closed on duplicate Ticket trailers without pushing or opening PR", async () => {
    const { dir } = await makeRepo({
      branch: `sdlc/${TICKET}/dup`,
      message: `feat: dup\n\nTicket: ${TICKET}\nTicket: ${TICKET}`,
    });
    const pushes = /** @type {string[]} */ ([]);
    const { fetchImpl, calls } = fakeGitHub();
    try {
      const result = await runPr(
        baseArgs,
        {
          cwd: dir,
          env: { ...process.env, GH_TOKEN: "stub-token" },
          json: true,
          stdout: vi.fn(),
          stderr: vi.fn(),
        },
        {
          privacy: async () => {},
          fetchImpl,
          git: interceptPush(pushes),
          readTokenFile: missingToken,
          readAttestFile: missingToken,
        },
      );
      expect(result.exitCode).not.toBe(0);
      expect(pushes).toHaveLength(0);
      expect(calls.some((c) => c.method === "POST")).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("fails closed on mismatched commit trailer ticket without pushing", async () => {
    const { dir } = await makeRepo({
      branch: `sdlc/${TICKET}/mismatch`,
      message: "feat: mismatch\n\nTicket: JAM-999",
    });
    const pushes = /** @type {string[]} */ ([]);
    const { fetchImpl, calls } = fakeGitHub();
    try {
      const result = await runPr(
        baseArgs,
        {
          cwd: dir,
          env: { ...process.env, GH_TOKEN: "stub-token" },
          json: true,
          stdout: vi.fn(),
          stderr: vi.fn(),
        },
        {
          privacy: async () => {},
          fetchImpl,
          git: interceptPush(pushes),
          readTokenFile: missingToken,
          readAttestFile: missingToken,
        },
      );
      expect(result.exitCode).not.toBe(0);
      expect(pushes).toHaveLength(0);
      expect(calls.some((c) => c.method === "POST")).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("fails closed on branch with a different ticket without renaming or pushing", async () => {
    const { dir, g } = await makeRepo({
      branch: "sdlc/JAM-999/wrong-ticket",
      message: `feat: wrong branch\n\nTicket: ${TICKET}`,
    });
    const pushes = /** @type {string[]} */ ([]);
    const { fetchImpl, calls } = fakeGitHub();
    try {
      const result = await runPr(
        baseArgs,
        {
          cwd: dir,
          env: { ...process.env, GH_TOKEN: "stub-token" },
          json: true,
          stdout: vi.fn(),
          stderr: vi.fn(),
        },
        {
          privacy: async () => {},
          fetchImpl,
          git: interceptPush(pushes),
          readTokenFile: missingToken,
          readAttestFile: missingToken,
        },
      );
      expect(result.exitCode).not.toBe(0);
      expect(g(["symbolic-ref", "--quiet", "--short", "HEAD"])).toBe(
        "sdlc/JAM-999/wrong-ticket",
      );
      expect(pushes).toHaveLength(0);
      expect(calls.some((c) => c.method === "POST")).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("fails closed when existing PR body already has a conflicting Ticket: line", async () => {
    const { dir } = await makeRepo({
      branch: `sdlc/${TICKET}/conflict-body`,
      message: `feat: conflict\n\nTicket: ${TICKET}`,
    });
    const pushes = /** @type {string[]} */ ([]);
    const { fetchImpl, calls } = fakeGitHub({
      existing: [
        {
          number: 42,
          body: "Ticket: [JAM-999](https://linear.app/issue/JAM-999)\n\n## Summary\n\nExisting\n",
        },
      ],
    });
    try {
      const result = await runPr(
        baseArgs,
        {
          cwd: dir,
          env: { ...process.env, GH_TOKEN: "stub-token" },
          json: true,
          stdout: vi.fn(),
          stderr: vi.fn(),
        },
        {
          privacy: async () => {},
          fetchImpl,
          git: interceptPush(pushes),
          readTokenFile: missingToken,
          readAttestFile: missingToken,
        },
      );
      expect(result.exitCode).not.toBe(0);
      expect(calls.some((c) => c.method === "PATCH")).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
