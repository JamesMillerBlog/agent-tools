// @ts-check
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { publicApi } from "../bin/grant-request.mjs";
import { main as rateLimitMain } from "../bin/rate-limit-check.mjs";
import { authenticatedReadApi } from "../src/lib/github-read-auth.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");

describe("REQ-GRA-1: authenticated GitHub reads via app token only (no anonymous calls)", () => {
  it("REQ-GRA-1 sends Bearer token from SDLC_GH_TOKEN or mintToken, refuses anonymous publicApi, and keeps grant-request static invariants", async () => {
    const secret = "ghs_APP_READ_ONLY_TOKEN_451";
    const calls = [];
    const okFetch = async (url, init) => {
      calls.push({ url, init });
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true }),
        text: async () => '{"ok":true}',
      };
    };

    const apiEnv = authenticatedReadApi({
      env: { SDLC_GH_TOKEN: secret },
      fetchImpl: okFetch,
    });
    await apiEnv("/repos/JamesMillerBlog/agent-tools/pulls/1");
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://api.github.com/repos/JamesMillerBlog/agent-tools/pulls/1");
    expect(calls[0].init.headers.Authorization).toBe(`Bearer ${secret}`);

    const callsMint = [];
    const apiMint = authenticatedReadApi({
      env: {},
      repo: "JamesMillerBlog/agent-tools",
      mintToken: async () => secret,
      fetchImpl: async (url, init) => {
        callsMint.push({ url, init });
        return { ok: true, status: 200, json: async () => ({}), text: async () => "{}" };
      },
    });
    await apiMint("/repos/JamesMillerBlog/agent-tools/pulls/2");
    expect(callsMint).toHaveLength(1);
    expect(callsMint[0].init.headers.Authorization).toBe(`Bearer ${secret}`);

    // Missing token fails closed without calling fetch
    let anonCalled = false;
    const apiNone = authenticatedReadApi({
      env: {},
      fetchImpl: async () => {
        anonCalled = true;
        return { ok: true, status: 200, json: async () => ({}), text: async () => "{}" };
      },
    });
    await expect(apiNone("/repos/JamesMillerBlog/agent-tools/pulls/3")).rejects.toThrow(
      /token|SDLC_GH_TOKEN|auth/i,
    );
    expect(anonCalled).toBe(false);

    // Error messages never leak the token
    const apiFail = authenticatedReadApi({
      env: { SDLC_GH_TOKEN: secret },
      fetchImpl: async () => ({
        ok: false,
        status: 403,
        json: async () => ({}),
        text: async () => secret,
      }),
    });
    await expect(apiFail("/repos/JamesMillerBlog/agent-tools/pulls/4")).rejects.toThrow(
      /HTTP 403/,
    );
    try {
      await apiFail("/repos/JamesMillerBlog/agent-tools/pulls/4");
    } catch (e) {
      expect(String(e)).not.toContain(secret);
    }

    // publicApi refuses anonymous calls
    let pubFetched = false;
    const pub = publicApi(async () => {
      pubFetched = true;
      return { ok: true, status: 200, json: async () => ({}), text: async () => "{}" };
    });
    await expect(pub("/repos/JamesMillerBlog/agent-tools/pulls/5")).rejects.toThrow(
      /anonymous|token|auth|JAM-451/i,
    );
    expect(pubFetched).toBe(false);

    // Preserve grant-flow.test.js static invariants on bin/grant-request.mjs
    const grSrc = readFileSync(join(REPO_ROOT, "bin/grant-request.mjs"), "utf8");
    expect(grSrc).not.toMatch(/process\.env\.(GH_TOKEN|GITHUB_TOKEN)/);
    expect(grSrc).not.toMatch(/['"`]gh['"`]/);
    expect(grSrc).not.toMatch(/security find-generic-password|keychain/i);
    expect(grSrc).not.toMatch(/Authorization/);
  });
});

describe("REQ-GRA-2: sdlc prework fails closed without SDLC_GH_TOKEN", () => {
  it("REQ-GRA-2 rejects unauthenticated prework metadata calls in src/commands/prework.js", () => {
    const src = readFileSync(join(REPO_ROOT, "src/commands/prework.js"), "utf8");
    expect(src).toContain("ghTokenFromEnv");
    expect(src).toMatch(/SDLC_GH_TOKEN[\s\S]{0,200}(required|missing|unavailable)/i);
  });
});

describe("REQ-GRA-3: bin/rate-limit-check.mjs alerts below threshold without counting", () => {
  it("REQ-GRA-3 returns 0 at/above threshold, returns 1 below threshold, and fails closed on HTTP/JSON errors", async () => {
    const run = async (argv, fetchImpl) => {
      const out = [];
      const err = [];
      const code = await rateLimitMain(argv, {
        fetchImpl,
        stdout: (s) => out.push(s),
        stderr: (s) => err.push(s),
      });
      return { code, out: out.join("\n"), err: err.join("\n") };
    };

    const ok = await run([], async (url) => {
      expect(String(url)).toBe("https://api.github.com/rate_limit");
      return {
        ok: true,
        status: 200,
        json: async () => ({ resources: { core: { remaining: 20, limit: 60 } } }),
      };
    });
    expect(ok.code).toBe(0);

    const low = await run([], async () => ({
      ok: true,
      status: 200,
      json: async () => ({ resources: { core: { remaining: 19, limit: 60 } } }),
    }));
    expect(low.code).toBe(1);
    expect(low.err).toMatch(/19|threshold|20|rate/i);

    const customOk = await run(["--threshold", "5"], async () => ({
      ok: true,
      status: 200,
      json: async () => ({ resources: { core: { remaining: 5, limit: 60 } } }),
    }));
    expect(customOk.code).toBe(0);

    const badHttp = await run([], async () => ({
      ok: false,
      status: 500,
      json: async () => ({}),
    }));
    expect(badHttp.code).toBe(1);

    const badJson = await run([], async () => ({
      ok: true,
      status: 200,
      json: async () => ({ unexpected: true }),
    }));
    expect(badJson.code).toBe(1);
  });
});
