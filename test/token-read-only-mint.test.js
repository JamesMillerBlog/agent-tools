// @ts-check
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { generateKeyPairSync } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  PERMISSIONS,
  READ_ONLY_PERMISSIONS,
  mintInstallationToken,
  run as tokenRun,
} from "../src/commands/token.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const REPO = "JamesMillerBlog/agent-tools";
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PEM = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const NOW = Date.parse("2027-01-01T20:00:00Z");
const EXP = "2027-01-01T21:00:00Z";
const cleanups = [];

afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

function makeConfigEnv() {
  const dir = mkdtempSync(join(tmpdir(), "jam455-tok-"));
  cleanups.push(dir);
  writeFileSync(
    join(dir, "config.json"),
    JSON.stringify({
      app_id: "123",
      installation_id: "456",
      allowed_repos: [REPO],
    }),
  );
  return { SDLC_CONFIG: join(dir, "config.json"), XDG_CONFIG_HOME: dir };
}

function makeFakeFetch(returnedPermissions, calls) {
  return async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method, body: init.body ? JSON.parse(init.body) : null });
    if (String(url).endsWith("/app/installations/456")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ account: { login: "JamesMillerBlog" }, app_id: 123 }),
      };
    }
    if (String(url).endsWith("/app/installations/456/access_tokens")) {
      return {
        ok: true,
        status: 201,
        json: async () => ({
          token: "ghs_READ_ONLY_TEST_TOKEN_455",
          expires_at: EXP,
          permissions: returnedPermissions,
          repositories: [{ full_name: REPO }],
        }),
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
}

describe("REQ-TROM-1: READ_ONLY_PERMISSIONS constant and --read-only mint mode", () => {
  it("REQ-TROM-1 keeps PERMISSIONS intact, exports READ_ONLY_PERMISSIONS, and requests only read scopes with --read-only", async () => {
    expect(PERMISSIONS).toEqual({
      contents: "write",
      pull_requests: "write",
      metadata: "read",
      checks: "read",
      statuses: "read",
      actions: "read",
    });
    expect(READ_ONLY_PERMISSIONS).toEqual({
      contents: "read",
      pull_requests: "read",
      metadata: "read",
    });

    const env = makeConfigEnv();
    const calls = [];
    const out = [];
    const res = await tokenRun(
      ["mint", "--repo", REPO, "--raw", "--read-only"],
      { env, stdout: (t) => out.push(t), stderr: () => {} },
      {
        platform: "darwin",
        now: () => NOW,
        processRunner: async () => PEM,
        fetchImpl: makeFakeFetch({ ...READ_ONLY_PERMISSIONS }, calls),
      },
    );
    expect(res.exitCode).toBe(0);
    expect(out.join("").trim()).toBe("ghs_READ_ONLY_TEST_TOKEN_455");
    const mintReq = calls.find((c) => c.url.endsWith("/access_tokens"));
    expect(mintReq).toBeTruthy();
    expect(mintReq.body).toEqual({
      repositories: ["agent-tools"],
      permissions: { contents: "read", pull_requests: "read", metadata: "read" },
    });
  });
});

describe("REQ-TROM-2: read-only mint fails closed if GitHub returns write or extra permissions", () => {
  it("REQ-TROM-2 rejects overbroad token metadata when readOnly is true", async () => {
    const env = makeConfigEnv();
    const calls = [];
    await expect(
      mintInstallationToken(REPO, {
        env,
        readOnly: true,
        platform: "darwin",
        now: () => NOW,
        processRunner: async () => PEM,
        fetchImpl: makeFakeFetch({ ...PERMISSIONS }, calls),
      }),
    ).rejects.toThrow(/invalid|overbroad|permission/i);
  });
});

describe("REQ-TROM-3: src/lib/github-read-auth.js passes --read-only when minting", () => {
  it("REQ-TROM-3 passes --read-only to sdlc token mint in defaultMintToken", () => {
    const src = readFileSync(join(REPO_ROOT, "src/lib/github-read-auth.js"), "utf8");
    expect(src).toContain('"--read-only"');
    expect(src).toContain('"mint"');
  });
});
