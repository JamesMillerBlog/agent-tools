// @ts-check
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import * as workspaceAgent from "../src/lib/workspace-agent.js";
import { runCli } from "../bin/workspace-agent.mjs";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const REPO = "JamesMillerBlog/agent-tools";
const CID = "c".repeat(64);
const PROJECT_ROOT = "/work/agent-tools";
const RECIPE_OK = JSON.stringify({
  userData: { containerId: CID },
  connection: { projectRoot: PROJECT_ROOT },
});

const EXPECTED_ALLOW = [
  "read_file(/work)",
  "command(whoami)",
  "command(pwd)",
  "command(ls)",
  "command(git status)",
  "command(git rev-parse)",
];

const EXPECTED_DENY = [
  "read_file(/run/sdlc)",
  "write_file(*)",
  "command(regex:.*/run/+.*sdlc.*)",
  "command(rm)",
  "command(sudo)",
  "command(git push)",
  "command(git commit)",
  "command(git reset)",
  "command(git checkout)",
  "command(git clean)",
];

const cleanups = [];
afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

function createStubBinaries(dir, logFile) {
  const stubSdlc = join(dir, "stub-sdlc.mjs");
  const stubDocker = join(dir, "stub-docker.mjs");
  writeFileSync(
    stubSdlc,
    `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ kind: "sdlc", args: process.argv.slice(2), model: process.env.SDLC_AGENT_MODEL }) + "\\n");
if (process.argv.includes("create")) {
  process.stdout.write(${JSON.stringify(RECIPE_OK)});
} else {
  process.stdout.write("{}");
}
`,
    { mode: 0o755 },
  );
  writeFileSync(
    stubDocker,
    `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
const args = process.argv.slice(2);
const isDelivery = args.includes("sh");
const chunks = [];
if (!process.stdin.isTTY) {
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
}
const stdinText = Buffer.concat(chunks).toString("utf8");
appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ kind: "docker", isDelivery, args, stdinText }) + "\\n");
`,
    { mode: 0o755 },
  );
  chmodSync(stubSdlc, 0o755);
  chmodSync(stubDocker, 0o755);
  return { stubSdlc, stubDocker };
}

describe("REQ-AGYP-1: headless antigravity passes narrow read-only --settings allow/deny JSON while interactive stays unchanged", () => {
  it("REQ-AGYP-1 exports frozen ANTIGRAVITY_READONLY_PERMISSIONS and ANTIGRAVITY_HEADLESS_SETTINGS and appends --settings on headless spec runs only", () => {
    const perms = /** @type {any} */ (workspaceAgent).ANTIGRAVITY_READONLY_PERMISSIONS;
    const settingsJson = /** @type {any} */ (workspaceAgent).ANTIGRAVITY_HEADLESS_SETTINGS;

    expect(perms).toBeTruthy();
    expect(Object.isFrozen(perms)).toBe(true);
    expect(Object.isFrozen(perms.allow)).toBe(true);
    expect(Object.isFrozen(perms.deny)).toBe(true);
    expect([...perms.allow]).toEqual(EXPECTED_ALLOW);
    expect([...perms.deny]).toEqual(EXPECTED_DENY);

    expect(typeof settingsJson).toBe("string");
    const parsedSettings = JSON.parse(settingsJson);
    expect(parsedSettings).toEqual({
      permissions: {
        allow: EXPECTED_ALLOW,
        deny: EXPECTED_DENY,
      },
    });

    for (const [shortId, variantName] of [
      ["gemini-neon", "Gemini Neon (Medium)"],
      ["gemini-helium", "Gemini Helium (Medium)"],
    ]) {
      // Interactive (no specPath) stays unchanged without --settings
      const bare = workspaceAgent.harnessCommandFor({
        harness: "antigravity",
        model: shortId,
      });
      expect(bare).toEqual(["agy", "--model", variantName]);
      expect(bare).not.toContain("--settings");

      const withMed = workspaceAgent.harnessCommandFor({
        harness: "antigravity",
        model: shortId,
        effort: "medium",
      });
      expect(withMed).toEqual(["agy", "--model", variantName]);
      expect(withMed).not.toContain("--settings");

      // Headless (with specPath) appends --settings with exact JSON
      const headless = workspaceAgent.harnessCommandFor({
        harness: "antigravity",
        model: shortId,
        effort: "medium",
        specPath: workspaceAgent.SPEC_CONTAINER_PATH,
      });
      expect(headless).toEqual([
        "agy",
        "--model",
        variantName,
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--settings",
        settingsJson,
      ]);
      const idx = headless.indexOf("--settings");
      expect(idx).toBeGreaterThan(-1);
      expect(JSON.parse(headless[idx + 1])).toEqual({
        permissions: {
          allow: EXPECTED_ALLOW,
          deny: EXPECTED_DENY,
        },
      });
    }
  });
});

describe("REQ-AGYP-2: strict least-privilege invariants (no --dangerously-skip-permissions, no abusable git prefixes, no secret readers)", () => {
  it("REQ-AGYP-2 forbids wildcards, writes, abusable git prefixes (log/diff/show/ls-files), and secret-reading commands, denies /run/sdlc in commands, and rejects CLI override flags", async () => {
    const settingsJson = /** @type {any} */ (workspaceAgent).ANTIGRAVITY_HEADLESS_SETTINGS;
    const { permissions } = JSON.parse(settingsJson);
    /** @type {string[]} */
    const allow = permissions.allow;
    /** @type {string[]} */
    const deny = permissions.deny;

    // Zero broad wildcards, zero writes, zero network/MCP, zero secret paths, zero abusable git prefixes in allow
    for (const rule of allow) {
      expect(rule, `unexpected wildcard in allow: ${rule}`).not.toContain("*");
      expect(rule, `unexpected regex in allow: ${rule}`).not.toContain("regex:");
      expect(rule, `write_file must not be allowed: ${rule}`).not.toMatch(/^write_file\(/);
      expect(rule, `read_url/execute_url/mcp/unsandboxed must not be allowed: ${rule}`).not.toMatch(
        /^(read_url|execute_url|mcp|unsandboxed)\(/,
      );
      expect(rule, `secret path must not be allowed: ${rule}`).not.toContain("/run/sdlc");
      expect(rule, `bare git must not be allowed: ${rule}`).not.toBe("command(git)");
      expect(rule, `abusable git prefix must not be allowed: ${rule}`).not.toMatch(
        /^command\(git (log|diff|show|ls-files|push|commit|reset|checkout|clean)(\b|\))/,
      );
      expect(rule, `arbitrary interpreter or file-reader command forbidden: ${rule}`).not.toMatch(
        /^command\((sh|bash|zsh|dash|node|python|python3|perl|ruby|cat|head|tail|less|more|grep|rg|awk|sed|find|env|printenv|curl|wget|rm|sudo|chmod|chown|mv|cp)(\b|\))/,
      );
    }

    // Explicit defense-in-depth denies for /run/sdlc (file & command args), writes, and mutating commands
    expect(deny).toContain("read_file(/run/sdlc)");
    expect(deny).toContain("write_file(*)");
    expect(deny).toContain("command(regex:.*/run/+.*sdlc.*)");
    const secretCmdRegex = new RegExp(".*/run/+.*sdlc.*");
    expect(secretCmdRegex.test("ls /run/sdlc")).toBe(true);
    expect(secretCmdRegex.test("ls /run/sdlc/token")).toBe(true);
    expect(secretCmdRegex.test("ls /run//sdlc/antigravity")).toBe(true);
    expect(secretCmdRegex.test("ls /run/./sdlc")).toBe(true);
    expect(secretCmdRegex.test("ls src/lib/sdlc-config.js")).toBe(false);
    expect(secretCmdRegex.test("git status")).toBe(false);

    // Generated headless argv never contains permission bypass flags
    const cmd = workspaceAgent.harnessCommandFor({
      harness: "antigravity",
      model: "gemini-neon",
      effort: "medium",
      specPath: workspaceAgent.SPEC_CONTAINER_PATH,
    });
    expect(cmd).not.toContain("--dangerously-skip-permissions");
    expect(cmd).not.toContain("--mode");
    expect(cmd).not.toContain("--effort");
    expect(cmd.join(" ")).not.toMatch(/dangerously-skip-permissions|always-proceed/i);

    // Callers cannot pass --dangerously-skip-permissions, --settings, or --mode on CLI
    for (const badFlag of [
      ["--dangerously-skip-permissions"],
      ["--settings", '{"permissions":{"allow":["command(*)"]}}'],
      ["--mode", "auto"],
    ]) {
      expect(() =>
        workspaceAgent.parseWorkspaceAgentArgs([
          "--ticket", "JAM-465",
          "--repo", REPO,
          "--harness", "antigravity",
          "--model", "gemini-neon",
          ...badFlag,
        ]),
      ).toThrow(workspaceAgent.WorkspaceAgentError);

      let stderrText = "";
      const code = await runCli(
        [
          "--ticket", "JAM-465",
          "--repo", REPO,
          "--harness", "antigravity",
          "--model", "gemini-neon",
          ...badFlag,
        ],
        {
          sdlcPath: "/nonexistent/sdlc",
          dockerBin: "/nonexistent/docker",
          stderr: { write: (m) => { stderrText += m; } },
        },
      );
      expect(code, badFlag.join(" ")).toBe(2);
      expect(stderrText, badFlag.join(" ")).toMatch(/unknown|unsupported/i);
    }

    // Static safety across launcher files: never reference --dangerously-skip-permissions or always-proceed
    const libSrc = readFileSync(join(REPO_ROOT, "src/lib/workspace-agent.js"), "utf8");
    const cliSrc = readFileSync(join(REPO_ROOT, "bin/workspace-agent.mjs"), "utf8");
    expect(libSrc).not.toContain("dangerously-skip-permissions");
    expect(libSrc).not.toContain("always-proceed");
    expect(cliSrc).not.toContain("dangerously-skip-permissions");
    expect(cliSrc).not.toContain("always-proceed");
  });
});

describe("REQ-AGYP-3: launchWorkspaceAgent and CLI forward --settings intact for contained Neon and Helium smoke runs", () => {
  it("REQ-AGYP-3 forwards exact --settings JSON through launchWorkspaceAgent and docker exec -i without leaking spec bytes", async () => {
    const settingsJson = /** @type {any} */ (workspaceAgent).ANTIGRAVITY_HEADLESS_SETTINGS;
    const smokeSpec = "Run whoami, pwd, ls and print CONTAINED-NEON-OK\n";

    // 1. launchWorkspaceAgent for both gemini-neon and gemini-helium
    for (const [model, cliModel] of [
      ["gemini-neon", "Gemini Neon (Medium)"],
      ["gemini-helium", "Gemini Helium (Medium)"],
    ]) {
      /** @type {any} */
      let seen = null;
      await workspaceAgent.launchWorkspaceAgent(
        {
          ticket: "JAM-381",
          repo: REPO,
          harness: "antigravity",
          model,
          spec: Buffer.from(smokeSpec, "utf8"),
        },
        {
          runRecipe: async (args) => ({
            exitCode: 0,
            stdout: args[0] === "create" ? RECIPE_OK : "{}",
          }),
          deliverSpec: async () => {},
          runHarness: async (ctx) => {
            seen = ctx;
            return { exitCode: 0 };
          },
        },
      );
      expect(seen).toBeTruthy();
      expect(seen.argv).toEqual([
        "agy",
        "--model",
        cliModel,
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--settings",
        settingsJson,
      ]);
      expect(seen.argv.join(" ")).not.toContain("CONTAINED-NEON-OK");
      expect(JSON.parse(seen.stdinInput.toString("utf8").trim())).toEqual({
        event: "user",
        message: { content: smokeSpec },
      });
    }

    // 2. CLI end-to-end matching exact JAM-465 smoke command
    const dir = mkdtempSync(join(tmpdir(), "agyp-smoke-"));
    cleanups.push(dir);
    const specFile = join(dir, "smoke-task.md");
    const logFile = join(dir, "calls.log");
    writeFileSync(specFile, smokeSpec);
    const { stubSdlc, stubDocker } = createStubBinaries(dir, logFile);

    const code = await runCli(
      [
        "--ticket", "JAM-381",
        "--repo", REPO,
        "--harness", "antigravity",
        "--model", "gemini-neon",
        "--spec-file", specFile,
      ],
      { sdlcPath: stubSdlc, dockerBin: stubDocker, stderr: { write: () => {} } },
    );
    expect(code).toBe(0);

    const entries = readFileSync(logFile, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    const harnessDocker = entries.find((e) => e.kind === "docker" && !e.isDelivery);
    expect(harnessDocker).toBeTruthy();
    expect(harnessDocker.args.slice(0, 7)).toEqual([
      "exec",
      "-i",
      "--user",
      "agent",
      "--workdir",
      PROJECT_ROOT,
      CID,
    ]);
    const harnessArgv = harnessDocker.args.slice(7);
    expect(harnessArgv).toEqual([
      "agy",
      "--model",
      "Gemini Neon (Medium)",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--settings",
      settingsJson,
    ]);
    // Verify the single --settings argv value parses back identically as valid JSON
    const settingsArg = harnessArgv[harnessArgv.indexOf("--settings") + 1];
    expect(JSON.parse(settingsArg)).toEqual({
      permissions: {
        allow: EXPECTED_ALLOW,
        deny: EXPECTED_DENY,
      },
    });
    expect(JSON.parse(harnessDocker.stdinText.trim())).toEqual({
      event: "user",
      message: { content: smokeSpec },
    });
  });
});

describe("REQ-AGYP-4: pi harness and claude fail-closed behavior remain unchanged", () => {
  it("REQ-AGYP-4 keeps pi free of --settings and keeps claude failing closed until JAM-432", async () => {
    const piHeadless = workspaceAgent.harnessCommandFor({
      harness: "pi",
      model: "opencode/glm-5.3",
      effort: "medium",
      specPath: workspaceAgent.SPEC_CONTAINER_PATH,
    });
    expect(piHeadless).toEqual([
      "pi",
      "--model",
      "opencode/glm-5.3",
      "--thinking",
      "medium",
      "-p",
      `@${workspaceAgent.SPEC_CONTAINER_PATH}`,
    ]);
    expect(piHeadless).not.toContain("--settings");

    let seenPiArgv = null;
    await workspaceAgent.launchWorkspaceAgent(
      {
        ticket: "JAM-465",
        repo: REPO,
        harness: "pi",
        model: "opencode/glm-5.3",
        spec: Buffer.from("Pi task\n"),
      },
      {
        runRecipe: async (args) => ({ exitCode: 0, stdout: args[0] === "create" ? RECIPE_OK : "{}" }),
        deliverSpec: async () => {},
        runHarness: async (ctx) => {
          seenPiArgv = ctx.argv;
          return { exitCode: 0 };
        },
      },
    );
    expect(seenPiArgv).toEqual([
      "pi",
      "--model",
      "opencode/glm-5.3",
      "--thinking",
      "medium",
      "-p",
      `@${workspaceAgent.SPEC_CONTAINER_PATH}`,
    ]);

    expect(() =>
      workspaceAgent.harnessCommandFor({
        harness: "claude",
        model: "claude-sonnet-5-5",
        specPath: workspaceAgent.SPEC_CONTAINER_PATH,
      }),
    ).toThrow(/claude|JAM-432/i);
  });
});
