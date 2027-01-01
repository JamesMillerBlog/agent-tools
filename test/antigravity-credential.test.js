// @ts-check
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  dockerRunArgs,
  credentialPlan,
  ANTIGRAVITY_WRITE,
  restoreRuntimeSecrets,
} from "../src/commands/recipe.js";
import { ANTIGRAVITY_BOOTSTRAP_WRITE } from "../src/lib/antigravity-provider.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const REPO = "JamesMillerBlog/agent-tools";
const WS_INSTANCE = "ws-jam-396-a1b2c3d4";
const WS_CONTAINER = `orca-mac-docker-${WS_INSTANCE}`;

const cleanups = [];

afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

describe("REQ-AGB-1: dedicated 64m tmpfs and exclusive credentialPlan for antigravity workspace placements", () => {
  it("REQ-AGB-1 mounts 64m tmpfs /run/sdlc/antigravity only for antigravity workspace placements and grants antigravityKey without providerKey", () => {
    const agArgs = dockerRunArgs({
      name: WS_CONTAINER,
      instance: WS_INSTANCE,
      repo: REPO,
      image: "img",
      publicKey: "k",
      ticket: "JAM-396",
      harness: "antigravity",
    });
    const agTmpfsIdx = agArgs.findIndex(
      (arg, i) => arg === "--tmpfs" && agArgs[i + 1]?.startsWith("/run/sdlc/antigravity:"),
    );
    expect(agTmpfsIdx).toBeGreaterThanOrEqual(0);
    const agTmpfsSpec = agArgs[agTmpfsIdx + 1];
    expect(agTmpfsSpec).toContain("size=64m");
    const agTmpfsOpts = new Set(agTmpfsSpec.slice("/run/sdlc/antigravity:".length).split(","));
    expect(agTmpfsOpts.has("uid=1001")).toBe(true);
    expect(agTmpfsOpts.has("gid=1001")).toBe(true);
    expect(agTmpfsOpts.has("mode=0700")).toBe(true);
    expect(agTmpfsOpts.has("noexec")).toBe(true);
    expect(agTmpfsOpts.has("nosuid")).toBe(true);
    expect(agTmpfsOpts.has("nodev")).toBe(true);

    const piWsArgs = dockerRunArgs({
      name: WS_CONTAINER,
      instance: WS_INSTANCE,
      repo: REPO,
      image: "img",
      publicKey: "k",
      ticket: "JAM-396",
    });
    expect(piWsArgs.join(" ")).not.toContain("/run/sdlc/antigravity");

    expect(credentialPlan(WS_INSTANCE, { harness: "antigravity" })).toEqual({
      providerKey: false,
      antigravityKey: true,
      gitHelper: true,
    });

    const defaultPlan = credentialPlan(WS_INSTANCE);
    expect(defaultPlan).toEqual({ providerKey: true, gitHelper: true });
    expect("antigravityKey" in defaultPlan).toBe(false);

    const keithPlan = credentialPlan("keith-computer");
    expect(keithPlan).toEqual({ providerKey: false, gitHelper: true });
    expect("antigravityKey" in keithPlan).toBe(false);

    const authtestPlan = credentialPlan("authtest-computer");
    expect(authtestPlan).toEqual({ providerKey: false, gitHelper: false });
    expect("antigravityKey" in authtestPlan).toBe(false);
  });
});

describe("REQ-AGB-2: stdin-only tmpfs-checked ANTIGRAVITY_WRITE and Keychain isolation", () => {
  it("REQ-AGB-2 reads sdlc-antigravity-credential (never opencode key), pipes over stdin via ANTIGRAVITY_WRITE, and fails closed when empty", async () => {
    expect(typeof ANTIGRAVITY_WRITE).toBe("string");
    expect(ANTIGRAVITY_WRITE).toMatch(/tmpfs/);
    expect(ANTIGRAVITY_WRITE).toContain("0400");
    expect(ANTIGRAVITY_WRITE).toContain("1001:1001");

    const secret = JSON.stringify({
      token: { refresh_token: "fixture-ag-token-value-1234", token_type: "Bearer" },
      auth_method: "consumer",
    });
    const calls = [];
    const processRunner = vi.fn(async (cmd, args, stdin) => {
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
        expect(args).toContain("sdlc-antigravity-credential");
        expect(args).not.toContain("sdlc-opencode-api-key");
        return secret;
      }
      return "";
    });

    const cfgDir = mkdtempSync(join(tmpdir(), "agb2-cfg-"));
    cleanups.push(cfgDir);
    const instDir = join(cfgDir, "sdlc/ssh/instances");
    execFileSync("mkdir", ["-p", instDir]);
    writeFileSync(
      join(instDir, `${WS_CONTAINER}.json`),
      JSON.stringify({ id: "a".repeat(64), repo: REPO }),
    );

    await restoreRuntimeSecrets(
      WS_CONTAINER,
      REPO,
      { HOME: "/h", ORCA_VM_INSTANCE_ID: WS_INSTANCE, SDLC_AGENT_HARNESS: "antigravity", XDG_CONFIG_HOME: cfgDir },
      { processRunner, loadDenylist: async () => {}, readTerms: async () => "terms" },
    );

    const writeCall = calls.find((c) => c.stdin === secret);
    expect(writeCall).toBeTruthy();
    expect(writeCall.args).toContain("-u");
    expect(writeCall.args[writeCall.args.indexOf("-u") + 1]).toBe("agent");
    expect(writeCall.args).not.toContain("root");
    expect(JSON.stringify(writeCall.args)).not.toContain(secret);

    const emptyRunner = vi.fn(async (cmd, args) => {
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
      if (cmd === "/usr/bin/security") return "   ";
      return "";
    });
    await expect(
      restoreRuntimeSecrets(
        WS_CONTAINER,
        REPO,
        { HOME: "/h", ORCA_VM_INSTANCE_ID: WS_INSTANCE, SDLC_AGENT_HARNESS: "antigravity", XDG_CONFIG_HOME: cfgDir },
        { processRunner: emptyRunner, loadDenylist: async () => {}, readTerms: async () => "terms" },
      ),
    ).rejects.toThrow(/antigravity|keychain|missing/i);
  });
});

describe("REQ-AGB-3: credential-free POSIX agy wrapper", () => {
  it("REQ-AGB-3 renders a POSIX agy wrapper failing closed on missing credential, redirecting XDG under tmpfs, and never exporting secrets", async () => {
    const mod = await import("../src/lib/antigravity-provider.js");
    const script = mod.renderAntigravityWrapper();
    expect(script).toMatch(/^#!\/bin\/sh/);
    expect(script).toContain("/run/sdlc/antigravity/credential");
    expect(script).toContain("XDG_CONFIG_HOME=/run/sdlc/antigravity");
    expect(script).not.toMatch(/export\s+(GEMINI_API_KEY|GOOGLE_API_KEY|ANTIGRAVITY_TOKEN)/);
  });
});

describe("REQ-AGB-4: bin/lib/antigravity-provider.mjs re-exports wrapper directly", () => {
  it("REQ-AGB-4 exposes bin/lib/antigravity-provider.mjs directly in repo", async () => {
    const modPath = join(REPO_ROOT, "bin/lib/antigravity-provider.mjs");
    expect(existsSync(modPath)).toBe(true);
    const prov = await import(pathToFileURL(modPath).href);
    expect(typeof prov.renderAntigravityWrapper).toBe("function");
    expect(prov.renderAntigravityWrapper()).toContain("/run/sdlc/antigravity/credential");
  });
});

describe("REQ-AGB-5: scanBotHome rejects exact credential filename and Google/Antigravity token shapes", () => {
  it("REQ-AGB-5 returns false on filename credential or AIza/ya29 token shapes and true on clean directories", async () => {
    const { scanBotHome } = await import("../bin/lib/keith-host.mjs");
    const bot = mkdtempSync(join(tmpdir(), "agb5-bot-"));
    cleanups.push(bot);
    writeFileSync(join(bot, "notes.md"), "plain text");
    expect(await scanBotHome(bot)).toBe(true);

    writeFileSync(join(bot, "credential"), "x");
    expect(await scanBotHome(bot)).toBe(false);
    rmSync(join(bot, "credential"));

    writeFileSync(join(bot, "leak.txt"), `AIza${"A".repeat(35)}`);
    expect(await scanBotHome(bot)).toBe(false);
    rmSync(join(bot, "leak.txt"));

    writeFileSync(join(bot, "oauth.txt"), `ya29.${"a".repeat(40)}`);
    expect(await scanBotHome(bot)).toBe(false);
  });
});

describe("REQ-AGB-6: ANTIGRAVITY_WRITE and ANTIGRAVITY_BOOTSTRAP_WRITE run unprivileged with exclusive staging", () => {
  it("REQ-AGB-6 passes sh -n, uses mktemp instead of $$, avoids install -o/-g, and runs both docker exec sites as agent", () => {
    for (const [label, script] of [
      ["ANTIGRAVITY_WRITE", ANTIGRAVITY_WRITE],
      ["ANTIGRAVITY_BOOTSTRAP_WRITE", ANTIGRAVITY_BOOTSTRAP_WRITE],
    ]) {
      const check = spawnSync("sh", ["-n"], { input: script, encoding: "utf8" });
      expect(check.status, `${label} failed sh -n: ${check.stderr}`).toBe(0);
      expect(script, label).toMatch(/mktemp\s+"?\$?\{?mountpoint\}?\/antigravity-cli\/\.antigravity-oauth-token\.XXXXXX"?/);
      expect(script, label).not.toContain("$$");
      expect(script, label).toContain("0400");
      expect(script, label).toContain("1001:1001");
      expect(script, label).not.toMatch(/install\s+-d\s+.*-o\s+1001/);
      expect(script, label).not.toMatch(/install\s+-d\s+.*-g\s+1001/);
    }

    const recipeSrc = readFileSync(join(REPO_ROOT, "src/commands/recipe.js"), "utf8");
    const execLines = recipeSrc
      .split("\n")
      .filter((line) => line.includes("ANTIGRAVITY_WRITE") && line.includes('"exec"'));
    expect(execLines).toHaveLength(2);
    for (const line of execLines) {
      expect(line).toContain('"-u", "agent"');
      expect(line).not.toContain('"-u", "root"');
    }
  });
});
