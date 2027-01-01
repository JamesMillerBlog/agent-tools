// @ts-check
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  ANTIGRAVITY_TMPFS_MOUNT,
  ANTIGRAVITY_BOOTSTRAP_WRITE,
  renderAntigravityWrapper,
} from "../src/lib/antigravity-provider.js";
import {
  ANTIGRAVITY_KEYCHAIN_SERVICE,
  parseAntigravityCredential,
  readAntigravityCredential,
} from "../bin/lib/antigravity-provider.mjs";
import {
  ANTIGRAVITY_WRITE,
  restoreRuntimeSecrets,
} from "../src/commands/recipe.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const REPO = "JamesMillerBlog/agent-tools";
const WS_INSTANCE = "ws-jam-452-a1b2c3d4";
const WS_CONTAINER = `orca-mac-docker-${WS_INSTANCE}`;

const cleanups = [];
afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

const VALID_STORED_TOKEN_OBJ = {
  token: {
    access_token: "synthetic-access-token-fixture-0001",
    token_type: "Bearer",
    refresh_token: "synthetic-refresh-token-fixture-0001",
    expiry: "2099-01-01T00:00:00Z",
  },
  auth_method: "consumer",
};
const VALID_COMPACT_JSON = JSON.stringify(VALID_STORED_TOKEN_OBJ);
const VALID_PRETTY_JSON = JSON.stringify(VALID_STORED_TOKEN_OBJ, null, 2);
const VALID_HEX_JSON = Buffer.from(`${VALID_PRETTY_JSON}\n`, "utf8").toString("hex");

function runShSyntaxCheck(script, label) {
  const res = spawnSync("sh", ["-n"], { input: script, encoding: "utf8" });
  expect(res.status, `${label} failed sh -n: ${res.stderr}`).toBe(0);
}

describe("REQ-AGP-1: parseAntigravityCredential validates StoredToken JSON (single-line, multi-line, hex) and fails closed without echoing secrets", () => {
  it("REQ-AGP-1 normalizes valid single-line, pretty-printed, and Keychain hex-encoded StoredToken JSON and rejects raw or malformed values safely", () => {
    expect(parseAntigravityCredential(VALID_COMPACT_JSON)).toBe(VALID_COMPACT_JSON);
    expect(parseAntigravityCredential(`  ${VALID_PRETTY_JSON}\n`)).toBe(VALID_COMPACT_JSON);
    expect(parseAntigravityCredential(VALID_HEX_JSON)).toBe(VALID_COMPACT_JSON);

    // Refresh-only StoredToken JSON (without access_token/expiry) is valid because agy refreshes via oauth2.googleapis.com
    const refreshOnly = JSON.stringify({
      token: { refresh_token: "synthetic-refresh-only-fixture-0002", token_type: "Bearer" },
      auth_method: "consumer",
    });
    expect(parseAntigravityCredential(refreshOnly)).toBe(refreshOnly);

    // Business auth_method is also structurally accepted
    const businessToken = JSON.stringify({
      token: { refresh_token: "synthetic-biz-refresh-fixture-0003", token_type: "Bearer" },
      auth_method: "business",
      project_id: "demo-project",
    });
    expect(parseAntigravityCredential(businessToken)).toBe(businessToken);

    // Reject raw tokens, missing refresh_token, missing/unknown auth_method, malformed JSON — never echo secret
    const badInputs = [
      { label: "raw refresh token", value: "1//0synthetic-raw-secret-never-echo-9999", needle: "never-echo-9999" },
      { label: "raw access token", value: "ya29.synthetic-access-never-echo-8888", needle: "never-echo-8888" },
      { label: "plain non-JSON", value: "plain-non-json-secret-never-echo-7777", needle: "never-echo-7777" },
      { label: "malformed JSON", value: '{"token":{"refresh_token":"never-echo-6666"', needle: "never-echo-6666" },
      {
        label: "missing auth_method",
        value: JSON.stringify({ token: { refresh_token: "never-echo-5555" } }),
        needle: "never-echo-5555",
      },
      {
        label: "missing refresh_token",
        value: JSON.stringify({ token: { access_token: "never-echo-4444" }, auth_method: "consumer" }),
        needle: "never-echo-4444",
      },
      {
        label: "unsupported auth_method",
        value: JSON.stringify({ token: { refresh_token: "never-echo-3333" }, auth_method: "unknown" }),
        needle: "never-echo-3333",
      },
      { label: "empty string", value: "   ", needle: null },
    ];
    for (const { label, value, needle } of badInputs) {
      let caught = null;
      try {
        parseAntigravityCredential(value);
      } catch (err) {
        caught = err instanceof Error ? err.message : String(err);
      }
      expect(caught, `expected failure for ${label}`).toBeTruthy();
      if (needle) {
        expect(caught, `secret leaked in error for ${label}`).not.toContain(needle);
      }
    }
  });
});

describe("REQ-AGP-2: tmpfs-verified ANTIGRAVITY_WRITE and ANTIGRAVITY_BOOTSTRAP_WRITE provision antigravity-oauth-token (0400) and symlink ~/.gemini/antigravity-cli", () => {
  it("REQ-AGP-2 enforces tmpfs, 0400, 1001:1001, hardlinks credential, symlinks /home/agent/.gemini/antigravity-cli, and passes sh -n", () => {
    for (const [label, script] of [
      ["ANTIGRAVITY_WRITE", ANTIGRAVITY_WRITE],
      ["ANTIGRAVITY_BOOTSTRAP_WRITE", ANTIGRAVITY_BOOTSTRAP_WRITE],
    ]) {
      expect(typeof script, label).toBe("string");
      runShSyntaxCheck(script, label);
      expect(script, label).toMatch(/tmpfs/);
      expect(script, label).toContain("0400");
      expect(script, label).toContain("1001:1001");
      expect(script, label).toContain("antigravity-cli");
      expect(script, label).toContain("antigravity-oauth-token");
      expect(script, label).toContain("/run/sdlc/antigravity");
      expect(script, label).toContain("credential");
      expect(script, label).toContain("/home/agent/.gemini");
      expect(script, label).not.toMatch(/export\s+(GEMINI_API_KEY|GOOGLE_API_KEY|ANTIGRAVITY_TOKEN)/);
    }
  });
});

describe("REQ-AGP-3: renderAntigravityWrapper verifies tmpfs token and symlink, scrubs env vars, and runs cleanly offline", () => {
  it("REQ-AGP-3 fails closed on missing token or non-tmpfs antigravity-cli dir, and executes stub agy cleanly with tmpfs symlink", () => {
    const rawWrapper = renderAntigravityWrapper("/usr/local/libexec/agy");
    runShSyntaxCheck(rawWrapper, "renderAntigravityWrapper");
    expect(rawWrapper).toContain("/run/sdlc/antigravity/credential");
    expect(rawWrapper).toContain("/run/sdlc/antigravity/antigravity-cli/antigravity-oauth-token");
    expect(rawWrapper).toContain("XDG_CONFIG_HOME=/run/sdlc/antigravity");
    expect(rawWrapper).toMatch(/unset\s+GEMINI_API_KEY\s+GOOGLE_API_KEY\s+ANTIGRAVITY_TOKEN/);

    // Execute wrapper in an unprivileged temp sandbox by redirecting /run/sdlc/antigravity -> tmpMount
    const sandbox = mkdtempSync(join(tmpdir(), "agp3-wrap-"));
    cleanups.push(sandbox);
    const tmpMount = join(sandbox, "tmpfs-ag");
    const tmpHome = join(sandbox, "home");
    const stubBin = join(sandbox, "stub-agy");
    const wrapperBin = join(sandbox, "agy-wrapper");

    mkdirSync(join(tmpMount, "antigravity-cli"), { recursive: true });
    mkdirSync(tmpHome, { recursive: true });
    writeFileSync(
      stubBin,
      [
        "#!/bin/sh",
        "set -eu",
        'printf "ARGS=%s\\n" "$*"',
        'printf "XDG=%s\\n" "${XDG_CONFIG_HOME:-}"',
        'printf "ENV_SECRETS=%s|%s|%s\\n" "${GEMINI_API_KEY:-}" "${GOOGLE_API_KEY:-}" "${ANTIGRAVITY_TOKEN:-}"',
        'test -r "$HOME/.gemini/antigravity-cli/antigravity-oauth-token"',
        'printf "TOKEN_OK=yes\\n"',
      ].join("\n") + "\n",
      { mode: 0o755 },
    );
    chmodSync(stubBin, 0o755);

    const sandboxedWrapper = renderAntigravityWrapper(stubBin).replaceAll(
      "/run/sdlc/antigravity",
      tmpMount,
    );
    writeFileSync(wrapperBin, sandboxedWrapper, { mode: 0o755 });
    chmodSync(wrapperBin, 0o755);

    // 1. Missing token fails closed
    const missing = spawnSync(wrapperBin, ["--version"], {
      env: { PATH: process.env.PATH, HOME: tmpHome },
      encoding: "utf8",
    });
    expect(missing.status).not.toBe(0);

    // 2. Non-symlink directory at $HOME/.gemini/antigravity-cli fails closed
    const tokFile = join(tmpMount, "antigravity-cli", "antigravity-oauth-token");
    const credFile = join(tmpMount, "credential");
    writeFileSync(tokFile, VALID_COMPACT_JSON, { mode: 0o400 });
    writeFileSync(credFile, VALID_COMPACT_JSON, { mode: 0o400 });
    mkdirSync(join(tmpHome, ".gemini", "antigravity-cli"), { recursive: true });
    const realDirFail = spawnSync(wrapperBin, ["--model", "gemini-neon"], {
      env: { PATH: process.env.PATH, HOME: tmpHome },
      encoding: "utf8",
    });
    expect(realDirFail.status).not.toBe(0);
    rmSync(join(tmpHome, ".gemini"), { recursive: true, force: true });

    // 3. Symlink pointing elsewhere fails closed
    mkdirSync(join(tmpHome, ".gemini"), { recursive: true });
    symlinkSync(sandbox, join(tmpHome, ".gemini", "antigravity-cli"));
    const wrongTargetFail = spawnSync(wrapperBin, ["--model", "gemini-neon"], {
      env: { PATH: process.env.PATH, HOME: tmpHome },
      encoding: "utf8",
    });
    expect(wrongTargetFail.status).not.toBe(0);
    rmSync(join(tmpHome, ".gemini"), { recursive: true, force: true });

    // 4. Clean invocation: creates/validates symlink onto tmpfs, scrubs secrets, forwards args
    const ok = spawnSync(wrapperBin, ["--model", "gemini-neon", "--print"], {
      env: {
        PATH: process.env.PATH,
        HOME: tmpHome,
        GEMINI_API_KEY: "should-be-unset-1",
        GOOGLE_API_KEY: "should-be-unset-2",
        ANTIGRAVITY_TOKEN: "should-be-unset-3",
      },
      encoding: "utf8",
    });
    expect(ok.status, ok.stderr).toBe(0);
    expect(ok.stdout).toContain("ARGS=--model gemini-neon --print");
    expect(ok.stdout).toContain(`XDG=${tmpMount}`);
    expect(ok.stdout).toContain("ENV_SECRETS=||");
    expect(ok.stdout).toContain("TOKEN_OK=yes");
    const linkPath = join(tmpHome, ".gemini", "antigravity-cli");
    expect(lstatSync(linkPath).isSymbolicLink()).toBe(true);
    expect(readlinkSync(linkPath)).toBe(join(tmpMount, "antigravity-cli"));
  });
});

describe("REQ-AGP-4: restoreRuntimeSecrets normalizes Keychain StoredToken JSON, pipes via stdin only, and fails closed on raw tokens", () => {
  it("REQ-AGP-4 pipes normalized single-line StoredToken JSON over stdin via ANTIGRAVITY_WRITE and rejects raw Keychain values before docker exec", async () => {
    const cfgDir = mkdtempSync(join(tmpdir(), "agp4-cfg-"));
    cleanups.push(cfgDir);
    const instDir = join(cfgDir, "sdlc/ssh/instances");
    execFileSync("mkdir", ["-p", instDir]);
    writeFileSync(
      join(instDir, `${WS_CONTAINER}.json`),
      JSON.stringify({ id: "b".repeat(64), repo: REPO }),
    );

    const calls = [];
    const hexRunner = vi.fn(async (cmd, args, stdin) => {
      calls.push({ cmd, args, stdin });
      if (cmd === "docker" && args[0] === "inspect") {
        return JSON.stringify([
          {
            Name: `/${WS_CONTAINER}`,
            Config: {
              Labels: {
                "dev.sdlc.recipe": "mac-docker",
                "dev.sdlc.instance": WS_INSTANCE,
                "dev.sdlc.repo": REPO,
                "dev.sdlc.harness": "antigravity",
              },
            },
          },
        ]);
      }
      if (cmd === "/usr/bin/security") {
        expect(args).toContain(ANTIGRAVITY_KEYCHAIN_SERVICE);
        return VALID_HEX_JSON;
      }
      return "";
    });

    await restoreRuntimeSecrets(
      WS_CONTAINER,
      REPO,
      {
        HOME: "/h",
        ORCA_VM_INSTANCE_ID: WS_INSTANCE,
        SDLC_AGENT_HARNESS: "antigravity",
        XDG_CONFIG_HOME: cfgDir,
      },
      { processRunner: hexRunner, loadDenylist: async () => {}, readTerms: async () => "terms" },
    );

    const writeCall = calls.find(
      (c) => c.cmd === "docker" && c.args[0] === "exec" && c.args.includes(ANTIGRAVITY_WRITE),
    );
    expect(writeCall).toBeTruthy();
    expect(writeCall.stdin).toBe(VALID_COMPACT_JSON);
    expect(JSON.stringify(writeCall.args)).not.toContain("synthetic-refresh-token");
    expect(JSON.stringify(writeCall.args)).not.toContain("synthetic-access-token");

    // Raw non-JSON credential in Keychain fails closed BEFORE any docker exec write and never leaks the secret
    const badCalls = [];
    const rawRunner = vi.fn(async (cmd, args) => {
      badCalls.push({ cmd, args });
      if (cmd === "docker" && args[0] === "inspect") {
        return JSON.stringify([
          {
            Name: `/${WS_CONTAINER}`,
            Config: {
              Labels: {
                "dev.sdlc.recipe": "mac-docker",
                "dev.sdlc.instance": WS_INSTANCE,
                "dev.sdlc.repo": REPO,
                "dev.sdlc.harness": "antigravity",
              },
            },
          },
        ]);
      }
      if (cmd === "/usr/bin/security") return "1//0raw-secret-must-not-leak-54321";
      return "";
    });

    let errMsg = "";
    try {
      await restoreRuntimeSecrets(
        WS_CONTAINER,
        REPO,
        {
          HOME: "/h",
          ORCA_VM_INSTANCE_ID: WS_INSTANCE,
          SDLC_AGENT_HARNESS: "antigravity",
          XDG_CONFIG_HOME: cfgDir,
        },
        { processRunner: rawRunner, loadDenylist: async () => {}, readTerms: async () => "terms" },
      );
    } catch (err) {
      errMsg = err instanceof Error ? err.message : String(err);
    }
    expect(errMsg).toMatch(/JSON|StoredToken/i);
    expect(errMsg).not.toContain("must-not-leak-54321");
    expect(badCalls.some((c) => c.cmd === "docker" && c.args[0] === "exec")).toBe(false);

    // readAntigravityCredential helper also decodes hex directly
    const direct = await readAntigravityCredential(
      {},
      { processRunner: async () => VALID_HEX_JSON },
    );
    expect(direct).toBe(VALID_COMPACT_JSON);
  });
});

describe("REQ-AGP-5: provider exports and antigravity tmpfs/egress isolation remain intact", () => {
  it("REQ-AGP-5 exports tmpfs CLI/token paths and keeps antigravity egress allowlist free of wildcards and unrelated hosts", async () => {
    const prov = /** @type {any} */ (await import("../src/lib/antigravity-provider.js"));
    expect(prov.ANTIGRAVITY_CLI_DIR).toBe("/run/sdlc/antigravity/antigravity-cli");
    expect(prov.ANTIGRAVITY_TOKEN_PATH).toBe(
      "/run/sdlc/antigravity/antigravity-cli/antigravity-oauth-token",
    );
    expect(ANTIGRAVITY_TMPFS_MOUNT).toMatch(/\/run\/sdlc\/antigravity:.*size=64m/);

    const egress = readFileSync(join(REPO_ROOT, "image/egress-allow-antigravity"), "utf8");
    expect(egress).not.toContain("*");
    expect(egress).not.toContain("opencode.ai");
    expect(egress).not.toContain("storage.googleapis.com");
  });
});
