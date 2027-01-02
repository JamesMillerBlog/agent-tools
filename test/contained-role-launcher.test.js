// @ts-check
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import * as sdlcConfig from "../src/lib/sdlc-config.js";
import * as workspaceAgent from "../src/lib/workspace-agent.js";
import { runCli as runSdlcCli } from "../src/cli.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const REPO = "JamesMillerBlog/agent-tools";
const CID = "d".repeat(64);
const PROJECT_ROOT = "/work/agent-tools";
const RECIPE_OK = JSON.stringify({
  userData: { containerId: CID },
  connection: { projectRoot: PROJECT_ROOT },
});

const cleanups = [];
afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

function writeTempConfig(obj) {
  const dir = mkdtempSync(join(tmpdir(), "crl-cfg-"));
  cleanups.push(dir);
  const path = join(dir, "config.json");
  writeFileSync(path, JSON.stringify(obj, null, 2), "utf8");
  return path;
}

/**
 * Create stub sdlc and docker scripts that simulate container create, spec delivery,
 * harness exec, OUT/ JSON-archive copy-back, and destroy.
 * @param {string} dir
 * @param {string} logFile
 * @param {Array<{ path: string, content: string, type?: string }>} outEntries
 */
function createStubLaunchBinaries(dir, logFile, outEntries) {
  const stubSdlc = join(dir, "stub-sdlc.mjs");
  const stubDockerImpl = join(dir, "stub-docker.mjs");
  const stubDocker = join(dir, "stub-docker.sh");
  const entriesPayload = JSON.stringify(
    outEntries.map((e) => ({
      path: e.path,
      type: e.type ?? "file",
      contentBase64: Buffer.from(e.content, "utf8").toString("base64"),
    })),
  );

  writeFileSync(
    stubSdlc,
    `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({
  kind: "sdlc",
  args: process.argv.slice(2),
  harness: process.env.SDLC_AGENT_HARNESS,
  model: process.env.SDLC_AGENT_MODEL,
  ghToken: process.env.GH_TOKEN ?? null,
}) + "\\n");
if (process.argv.includes("create")) {
  process.stdout.write(${JSON.stringify(RECIPE_OK + "\n")});
} else {
  process.stdout.write("{}\\n");
}
`,
    { mode: 0o755 },
  );

  writeFileSync(
    stubDockerImpl,
    `import { appendFileSync } from "node:fs";
const args = process.argv.slice(2);
const joined = args.join(" ");
const isDelivery = args.includes("sh") && joined.includes("task-spec.md");
const isCopyOut = args.includes("node") && joined.includes("SDLC_OUT_EXPORT");
const isPs = args[0] === "ps";
const chunks = [];
if (!process.stdin.isTTY && !isPs && !isCopyOut) {
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
}
const stdinText = Buffer.concat(chunks).toString("utf8");
appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({
  kind: "docker",
  isDelivery,
  isCopyOut,
  isPs,
  args,
  stdinText,
}) + "\\n");
if (isCopyOut) {
  process.stdout.write(JSON.stringify({ entries: ${entriesPayload} }) + "\\n");
}
`,
    { mode: 0o755 },
  );
  writeFileSync(
    stubDocker,
    `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(stubDockerImpl)} "$@"\n`,
    { mode: 0o755 },
  );
  chmodSync(stubSdlc, 0o755);
  chmodSync(stubDocker, 0o755);
  return { stubSdlc, stubDocker };
}

describe("REQ-CRL-1: single role config schema, defaults, and sdlc config show|role|validate", () => {
  it("REQ-CRL-1 exports DEFAULT_ROLE_CONFIG and resolveRoleConfig, enforces medium cap, and exposes sdlc config role and show", async () => {
    const coreRoles = /** @type {any} */ (sdlcConfig).CORE_ROLES;
    const roleDefaults = /** @type {any} */ (sdlcConfig).DEFAULT_ROLE_CONFIG;
    const resolveRoleConfig = /** @type {any} */ (sdlcConfig).resolveRoleConfig;

    expect([...coreRoles]).toEqual(["planner", "builder", "reviewer"]);
    expect(roleDefaults).toEqual({
      planner: { harness: "antigravity", model: "gemini-neon", effort: "medium" },
      builder: { harness: "antigravity", model: "gemini-helium", effort: "medium" },
      reviewer: { harness: "pi", model: "opencode/glm-5.3", effort: "medium" },
    });
    expect(Object.isFrozen(roleDefaults)).toBe(true);

    // Defaults apply cleanly when config has no roles section
    expect(resolveRoleConfig(sdlcConfig.DEFAULT_SDLC_CONFIG, "planner")).toEqual({
      role: "planner",
      harness: "antigravity",
      model: "gemini-neon",
      effort: "medium",
      source: "default",
    });
    expect(resolveRoleConfig(sdlcConfig.DEFAULT_SDLC_CONFIG, "builder")).toEqual({
      role: "builder",
      harness: "antigravity",
      model: "gemini-helium",
      effort: "medium",
      source: "default",
    });
    expect(resolveRoleConfig(sdlcConfig.DEFAULT_SDLC_CONFIG, "reviewer")).toEqual({
      role: "reviewer",
      harness: "pi",
      model: "opencode/glm-5.3",
      effort: "medium",
      source: "default",
    });

    // File overrides merge cleanly (including legacy `agent` alias normalized to `harness`)
    const cfgPath = writeTempConfig({
      version: 1,
      roles: {
        planner: { harness: "antigravity", model: "gemini-neon", effort: "medium" },
        builder: { agent: "pi", model: "opencode/glm-5.3", effort: "low" },
      },
    });
    const loaded = await sdlcConfig.loadSdlcConfig({ env: { SDLC_CONFIG: cfgPath } });
    expect(resolveRoleConfig(loaded.config, "builder")).toEqual({
      role: "builder",
      harness: "pi",
      model: "opencode/glm-5.3",
      effort: "low",
      source: "file",
    });
    expect(resolveRoleConfig(loaded.config, "reviewer").source).toBe("default");

    // Unknown role or effort > medium fails closed
    expect(() => resolveRoleConfig(loaded.config, "deployer")).toThrow(sdlcConfig.SdlcConfigError);
    expect(() =>
      resolveRoleConfig(
        { ...sdlcConfig.DEFAULT_SDLC_CONFIG, roles: { planner: { effort: "high" } } },
        "planner",
      ),
    ).toThrow(sdlcConfig.SdlcConfigError);

    // `sdlc config show --json` keeps data.config intact and exposes resolved data.roles
    let showJson = "";
    const showCode = await runSdlcCli(["config", "show", "--json"], {
      cwd: REPO_ROOT,
      env: { SDLC_CONFIG: cfgPath },
      stdout: (t) => { showJson += t; },
      stderr: () => {},
    });
    expect(showCode).toBe(0);
    const showParsed = JSON.parse(showJson).data;
    expect(showParsed.roles.planner).toMatchObject({ harness: "antigravity", model: "gemini-neon", effort: "medium" });
    expect(showParsed.roles.builder).toMatchObject({ harness: "pi", model: "opencode/glm-5.3", effort: "low" });
    expect(showParsed.roles.reviewer).toMatchObject({ harness: "pi", model: "opencode/glm-5.3", effort: "medium" });

    // `sdlc config role <role> --json` prints single role and rejects unknown role with exit 2
    let roleJson = "";
    const roleCode = await runSdlcCli(["config", "role", "builder", "--json"], {
      cwd: REPO_ROOT,
      env: { SDLC_CONFIG: cfgPath },
      stdout: (t) => { roleJson += t; },
      stderr: () => {},
    });
    expect(roleCode).toBe(0);
    expect(JSON.parse(roleJson).data).toEqual({
      role: "builder",
      harness: "pi",
      model: "opencode/glm-5.3",
      effort: "low",
      source: "file",
    });

    const badRoleCode = await runSdlcCli(["config", "role", "unknown"], {
      cwd: REPO_ROOT,
      env: { SDLC_CONFIG: cfgPath },
      stdout: () => {},
      stderr: () => {},
    });
    expect(badRoleCode).toBe(2);
  });
});

describe("REQ-CRL-2: role-scoped agy 1.6.4 headless permissions and workspace-agent --role / --out-dir", () => {
  it("REQ-CRL-2 scopes planner/reviewer writes strictly to OUT/, keeps builder uncommitted without git/gh/network, and preserves no-role readonly defaults", () => {
    const settingsForRole = /** @type {any} */ (workspaceAgent).antigravitySettingsForRole;
    expect(typeof settingsForRole).toBe("function");

    // 1. No-role default remains identical to JAM-465 ANTIGRAVITY_HEADLESS_SETTINGS
    const defaultHeadless = workspaceAgent.harnessCommandFor({
      harness: "antigravity",
      model: "gemini-neon",
      effort: "medium",
      specPath: workspaceAgent.SPEC_CONTAINER_PATH,
    });
    expect(defaultHeadless[defaultHeadless.indexOf("--settings") + 1]).toBe(
      workspaceAgent.ANTIGRAVITY_HEADLESS_SETTINGS,
    );

    // 2. Planner & reviewer: read_file(/work), write_file ONLY to /work/agent-tools/OUT, narrow read-only commands
    for (const role of ["planner", "reviewer"]) {
      const raw = settingsForRole({ role, repo: REPO });
      const { permissions } = JSON.parse(raw);
      expect(permissions.allow).toContain("read_file(/work)");
      expect(permissions.allow).toContain("write_file(/work/agent-tools/OUT)");
      expect(permissions.allow).not.toContain("write_file(/work/agent-tools)");
      expect(permissions.allow).not.toContain("write_file(*)");
      expect(permissions.allow).not.toContain("command(*)");
      expect(permissions.deny).toContain("read_file(/run/sdlc)");
      expect(permissions.deny).toContain("command(regex:.*/run/+.*sdlc.*)");
      expect(permissions.deny).toContain("write_file(/work/agent-tools/src)");
      expect(permissions.deny).toContain("write_file(/work/agent-tools/.git)");
      expect(permissions.deny).toContain("command(git push)");
      expect(permissions.deny).toContain("command(git commit)");

      const argv = workspaceAgent.harnessCommandFor({
        harness: "antigravity",
        model: "gemini-neon",
        effort: "medium",
        specPath: workspaceAgent.SPEC_CONTAINER_PATH,
        /** @type {any} */ role,
        /** @type {any} */ repo: REPO,
      });
      expect(argv).not.toContain("--dangerously-skip-permissions");
      expect(argv).not.toContain("--mode");
      expect(argv[argv.indexOf("--settings") + 1]).toBe(raw);
    }

    // 3. Builder: allows /work/agent-tools edits (no test runners — host verifier runs tests), denies git writes, gh, curl, wget, /run/sdlc
    const builderRaw = settingsForRole({ role: "builder", repo: REPO });
    const builderPerms = JSON.parse(builderRaw).permissions;
    expect(builderPerms.allow).toContain("read_file(/work)");
    expect(builderPerms.allow).toContain("write_file(/work/agent-tools)");
    expect(builderPerms.allow).toContain("command(whoami)");
    expect(builderPerms.allow).toContain("command(pwd)");
    expect(builderPerms.allow).toContain("command(ls)");
    expect(builderPerms.allow).toContain("command(git status)");
    expect(builderPerms.allow).toContain("command(git rev-parse)");
    expect(builderPerms.allow).not.toContain("command(npm test)");
    expect(builderPerms.allow).not.toContain("command(npx vitest)");
    expect(builderPerms.allow).not.toContain("command(npm)");
    expect(builderPerms.allow).not.toContain("command(npx)");
    expect(builderPerms.allow).not.toContain("command(node)");
    expect(builderPerms.allow).not.toContain("command(*)");
    for (const mustDeny of [
      "read_file(/run/sdlc)",
      "write_file(/run/sdlc)",
      "write_file(/work/agent-tools/.git)",
      "command(regex:.*/run/+.*sdlc.*)",
      "command(gh)",
      "command(curl)",
      "command(wget)",
      "command(git add)",
      "command(git commit)",
      "command(git push)",
      "command(git reset)",
      "command(git checkout)",
      "command(git clean)",
      "command(git stash)",
    ]) {
      expect(builderPerms.deny, mustDeny).toContain(mustDeny);
    }

    // 4. parseWorkspaceAgentArgs accepts --role and --out-dir, rejects invalid values
    const parsed = workspaceAgent.parseWorkspaceAgentArgs([
      "--ticket", "JAM-468",
      "--repo", REPO,
      "--harness", "antigravity",
      "--model", "gemini-neon",
      "--role", "planner",
      "--out-dir", "/tmp/handoff/OUT",
    ]);
    expect(/** @type {any} */ (parsed).role).toBe("planner");
    expect(/** @type {any} */ (parsed).outDir).toBe("/tmp/handoff/OUT");

    expect(() =>
      workspaceAgent.parseWorkspaceAgentArgs([
        "--ticket", "JAM-468",
        "--repo", REPO,
        "--harness", "antigravity",
        "--role", "admin",
      ]),
    ).toThrow(workspaceAgent.WorkspaceAgentError);
  });
});

describe("REQ-CRL-3: safe container OUT/ copy-back runs before destroy and rejects symlinks/traversal/missing DONE", () => {
  it("REQ-CRL-3 copies plain regular files, computes test SHA-256s, rejects traversal/symlinks/.git/missing DONE, and always destroys container", async () => {
    const extractOutEntries = /** @type {any} */ (workspaceAgent).extractOutEntries;
    expect(typeof extractOutEntries).toBe("function");

    const dir = mkdtempSync(join(tmpdir(), "crl-copyback-"));
    cleanups.push(dir);
    const destOk = join(dir, "ok-out");
    const testBody = "test('ok', () => {});\n";
    const expectedSha = createHash("sha256").update(testBody).digest("hex");

    const manifest = extractOutEntries(
      [
        { path: "plan.md", type: "file", contentBase64: Buffer.from("# Plan\n").toString("base64") },
        { path: "test/sample.test.js", type: "file", contentBase64: Buffer.from(testBody).toString("base64") },
        { path: "DONE", type: "file", contentBase64: Buffer.from("DONE\n").toString("base64") },
      ],
      destOk,
    );
    expect(existsSync(join(destOk, "DONE"))).toBe(true);
    expect(readFileSync(join(destOk, "test/sample.test.js"), "utf8")).toBe(testBody);
    expect(manifest.testShas).toEqual([{ path: "test/sample.test.js", sha256: expectedSha }]);

    // Rejects missing DONE
    expect(() =>
      extractOutEntries(
        [{ path: "plan.md", type: "file", contentBase64: Buffer.from("# Plan\n").toString("base64") }],
        join(dir, "no-done"),
      ),
    ).toThrow(/DONE/i);

    // Rejects symlinks, .. traversal, absolute paths, and .git entries
    for (const badEntry of [
      { path: "link.md", type: "symlink", contentBase64: "" },
      { path: "../escape.md", type: "file", contentBase64: Buffer.from("x").toString("base64") },
      { path: "/etc/passwd", type: "file", contentBase64: Buffer.from("x").toString("base64") },
      { path: ".git/config", type: "file", contentBase64: Buffer.from("x").toString("base64") },
    ]) {
      expect(() =>
        extractOutEntries(
          [
            badEntry,
            { path: "DONE", type: "file", contentBase64: Buffer.from("DONE\n").toString("base64") },
          ],
          join(dir, `bad-${Math.random().toString(16).slice(2)}`),
        ),
      ).toThrow(workspaceAgent.WorkspaceAgentError);
    }

    // launchWorkspaceAgent runs copyOut AFTER runHarness and BEFORE recipe destroy (even on copyOut error)
    const order = [];
    await expect(
      workspaceAgent.launchWorkspaceAgent(
        /** @type {any} */ ({
          ticket: "JAM-468",
          repo: REPO,
          harness: "antigravity",
          model: "gemini-neon",
          role: "planner",
          spec: Buffer.from("Plan task\n"),
          outDir: join(dir, "fail-out"),
        }),
        /** @type {any} */ ({
          runRecipe: async (args) => {
            order.push(`recipe:${args[0]}`);
            return { exitCode: 0, stdout: args[0] === "create" ? RECIPE_OK : "{}" };
          },
          deliverSpec: async () => { order.push("deliver"); },
          runHarness: async () => { order.push("harness"); return { exitCode: 0 }; },
          copyOut: async () => {
            order.push("copyOut");
            throw new workspaceAgent.WorkspaceAgentError("no OUT/DONE", 1);
          },
        }),
      ),
    ).rejects.toThrow(/DONE/i);
    expect(order).toEqual(["recipe:create", "deliver", "harness", "copyOut", "recipe:destroy"]);
  });
});

describe("REQ-CRL-4: unified config-driven role launcher (shell-free --print-argv, 4-slot cap, no override flags)", () => {
  it("REQ-CRL-4 builds shell-free workspace-agent argv from role config, enforces max 4 slots (exit 75), and rejects caller model/harness/effort overrides", async () => {
    const roleLib = await import("../src/lib/role-launcher.js");
    const roleCli = await import("../bin/role-launch.mjs");

    expect(roleLib.MAX_CONCURRENT_SLOTS).toBe(4);

    const cfgPath = writeTempConfig({
      version: 1,
      roles: {
        planner: { harness: "antigravity", model: "gemini-neon", effort: "medium" },
        builder: { harness: "antigravity", model: "gemini-helium", effort: "medium" },
        reviewer: { harness: "pi", model: "opencode/glm-5.3", effort: "low" },
      },
    });
    const dir = mkdtempSync(join(tmpdir(), "crl-cli-"));
    cleanups.push(dir);
    const specFile = join(dir, "spec.md");
    const outDir = join(dir, "OUT");
    writeFileSync(specFile, "Run one command per call.\n", "utf8");

    // 1. --print-argv prints exact JSON argv array (no shell string) for every role
    let outPlanner = "";
    const pCode = await roleCli.runCli(
      [
        "--role", "planner",
        "--ticket", "JAM-468",
        "--repo", REPO,
        "--spec-file", specFile,
        "--out-dir", outDir,
        "--print-argv",
      ],
      { env: { SDLC_CONFIG: cfgPath }, stdout: (t) => { outPlanner += t; }, stderr: () => {} },
    );
    expect(pCode).toBe(0);
    const plannerArgv = JSON.parse(outPlanner);
    expect(Array.isArray(plannerArgv)).toBe(true);
    expect(plannerArgv[0]).toBe(process.execPath);
    expect(plannerArgv[1]).toMatch(/bin\/workspace-agent\.mjs$/);
    expect(plannerArgv).toContain("--harness");
    expect(plannerArgv[plannerArgv.indexOf("--harness") + 1]).toBe("antigravity");
    expect(plannerArgv[plannerArgv.indexOf("--model") + 1]).toBe("gemini-neon");
    expect(plannerArgv[plannerArgv.indexOf("--effort") + 1]).toBe("medium");
    expect(plannerArgv[plannerArgv.indexOf("--role") + 1]).toBe("planner");
    expect(plannerArgv[plannerArgv.indexOf("--out-dir") + 1]).toBe(outDir);

    // 2. Rejects caller overrides (--model, --harness, --effort) and --max-slots > 4
    for (const badArgs of [
      ["--role", "planner", "--ticket", "JAM-468", "--repo", REPO, "--spec-file", specFile, "--model", "gemini-helium"],
      ["--role", "planner", "--ticket", "JAM-468", "--repo", REPO, "--spec-file", specFile, "--harness", "pi"],
      ["--role", "planner", "--ticket", "JAM-468", "--repo", REPO, "--spec-file", specFile, "--effort", "high"],
      ["--role", "planner", "--ticket", "JAM-468", "--repo", REPO, "--spec-file", specFile, "--max-slots", "5"],
    ]) {
      let err = "";
      const code = await roleCli.runCli(badArgs, {
        env: { SDLC_CONFIG: cfgPath },
        stdout: () => {},
        stderr: (t) => { err += t; },
      });
      expect(code, badArgs.join(" ")).toBe(2);
      expect(err.length).toBeGreaterThan(0);
    }

    // 3. Slot cap: refuses with exit 75 when >= 4 active ephemeral containers/slots
    let slotErr = "";
    const slotCode = await roleCli.runCli(
      [
        "--role", "builder",
        "--ticket", "JAM-468",
        "--repo", REPO,
        "--spec-file", specFile,
        "--out-dir", outDir,
      ],
      {
        env: { SDLC_CONFIG: cfgPath },
        countActiveSlots: async () => 4,
        stdout: () => {},
        stderr: (t) => { slotErr += t; },
      },
    );
    expect(slotCode).toBe(75);
    expect(slotErr).toMatch(/slot|4/i);

    // 4. No host-side slot-admission lock scheme (host scripts/slot.sh owns the cap; launcher does simple best-effort count check)
    expect("withSlotAdmissionLock" in roleLib).toBe(false);
    expect("slotAdmissionLockPath" in roleLib).toBe(false);
  });
});

describe("REQ-CRL-5: end-to-end contained Neon plan run, Helium build run, and config-only switch", () => {
  it("REQ-CRL-5 executes contained planner and builder runs via role-launch -> workspace-agent with OUT/ copy-back and test SHA verification", async () => {
    const roleCli = await import("../bin/role-launch.mjs");
    const wsCli = await import("../bin/workspace-agent.mjs");

    const cfgPath = writeTempConfig({
      version: 1,
      roles: {
        planner: { harness: "antigravity", model: "gemini-neon", effort: "medium" },
        builder: { harness: "antigravity", model: "gemini-helium", effort: "medium" },
        reviewer: { harness: "pi", model: "opencode/glm-5.3", effort: "medium" },
      },
    });

    // 1. Contained Neon planner run
    const pDir = mkdtempSync(join(tmpdir(), "crl-e2e-plan-"));
    cleanups.push(pDir);
    const pSpec = join(pDir, "plan-spec.md");
    const pOut = join(pDir, "handoff-out");
    const pLog = join(pDir, "calls.log");
    const plannerTestSrc = "import { expect, it } from 'vitest'; it('ok', () => expect(1).toBe(1));\n";
    const expectedTestSha = createHash("sha256").update(plannerTestSrc).digest("hex");
    writeFileSync(pSpec, "Planner task: run one command per call.\n", "utf8");
    const pStubs = createStubLaunchBinaries(pDir, pLog, [
      { path: "plan.md", content: "# Plan\n" },
      { path: "contract.md", content: "# Contract\n" },
      { path: "acceptance.md", content: "# Acceptance\n" },
      { path: "test/jam468.test.js", content: plannerTestSrc },
      { path: "DONE", content: "DONE\n" },
    ]);

    let pStdout = "";
    let pStderr = "";
    const pExit = await roleCli.runCli(
      [
        "--role", "planner",
        "--ticket", "JAM-468",
        "--repo", REPO,
        "--spec-file", pSpec,
        "--out-dir", pOut,
      ],
      {
        env: { SDLC_CONFIG: cfgPath, GH_TOKEN: "ghp_must_be_stripped" },
        countActiveSlots: async () => 1,
        runWorkspaceCli: (wsArgs, env) =>
          wsCli.runCli(wsArgs, {
            sdlcPath: pStubs.stubSdlc,
            dockerBin: pStubs.stubDocker,
            env,
            stdout: { write: (t) => { pStdout += t; } },
            stderr: { write: (t) => { pStderr += t; } },
          }),
        stdout: (t) => { pStdout += t; },
        stderr: (t) => { pStderr += t; },
      },
    );
    expect(pExit, pStderr).toBe(0);
    expect(existsSync(join(pOut, "DONE"))).toBe(true);
    expect(readFileSync(join(pOut, "test/jam468.test.js"), "utf8")).toBe(plannerTestSrc);
    expect(pStdout).toContain(expectedTestSha);

    const pEntries = readFileSync(pLog, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    const pCreate = pEntries.find((e) => e.kind === "sdlc" && e.args.includes("create"));
    const pHarness = pEntries.find((e) => e.kind === "docker" && !e.isDelivery && !e.isCopyOut);
    const pCopy = pEntries.find((e) => e.kind === "docker" && e.isCopyOut);
    const pDestroy = pEntries.find((e) => e.kind === "sdlc" && e.args.includes("destroy"));
    expect(pCreate?.ghToken).toBeNull();
    expect(pHarness?.args).toContain("Gemini Neon (Medium)");
    const pSettings = JSON.parse(pHarness.args[pHarness.args.indexOf("--settings") + 1]);
    expect(pSettings.permissions.allow).toContain("write_file(/work/agent-tools/OUT)");
    expect(pSettings.permissions.deny).toContain("write_file(/work/agent-tools/src)");
    expect(pCopy).toBeTruthy();
    expect(pDestroy).toBeTruthy();
    expect(pEntries.indexOf(pCopy)).toBeLessThan(pEntries.indexOf(pDestroy));

    // 2. Contained Helium builder run
    const bDir = mkdtempSync(join(tmpdir(), "crl-e2e-build-"));
    cleanups.push(bDir);
    const bSpec = join(bDir, "build-spec.md");
    const bOut = join(bDir, "build-out");
    const bLog = join(bDir, "calls.log");
    writeFileSync(bSpec, "Builder task: edit allowed-files uncommitted.\n", "utf8");
    const bStubs = createStubLaunchBinaries(bDir, bLog, [
      { path: "REPORT.md", content: "# Build Report\n" },
      { path: "diff-stat.txt", content: "1 file changed\n" },
      { path: "DONE", content: "DONE\n" },
    ]);

    let bStderr = "";
    const bExit = await roleCli.runCli(
      [
        "--role", "builder",
        "--ticket", "JAM-468",
        "--repo", REPO,
        "--spec-file", bSpec,
        "--out-dir", bOut,
      ],
      {
        env: { SDLC_CONFIG: cfgPath },
        countActiveSlots: async () => 2,
        runWorkspaceCli: (wsArgs, env) =>
          wsCli.runCli(wsArgs, {
            sdlcPath: bStubs.stubSdlc,
            dockerBin: bStubs.stubDocker,
            env,
            stdout: { write: () => {} },
            stderr: { write: (t) => { bStderr += t; } },
          }),
        stdout: () => {},
        stderr: (t) => { bStderr += t; },
      },
    );
    expect(bExit, bStderr).toBe(0);
    expect(existsSync(join(bOut, "REPORT.md"))).toBe(true);
    expect(existsSync(join(bOut, "DONE"))).toBe(true);
    const bEntries = readFileSync(bLog, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    const bHarness = bEntries.find((e) => e.kind === "docker" && !e.isDelivery && !e.isCopyOut);
    expect(bHarness?.args).toContain("Gemini Helium (Medium)");
    const bSettings = JSON.parse(bHarness.args[bHarness.args.indexOf("--settings") + 1]);
    expect(bSettings.permissions.allow).toContain("write_file(/work/agent-tools)");
    expect(bSettings.permissions.deny).toContain("command(git push)");
    expect(bSettings.permissions.deny).toContain("command(gh)");

    // 3. Config-only harness switch for reviewer (pi -> antigravity) with zero code changes
    const switchedCfg = writeTempConfig({
      version: 1,
      roles: {
        reviewer: { harness: "antigravity", model: "gemini-helium", effort: "medium" },
      },
    });
    let rOut = "";
    const rCode = await roleCli.runCli(
      [
        "--role", "reviewer",
        "--ticket", "JAM-468",
        "--repo", REPO,
        "--spec-file", pSpec,
        "--out-dir", join(pDir, "rev-out"),
        "--print-argv",
      ],
      { env: { SDLC_CONFIG: switchedCfg }, stdout: (t) => { rOut += t; }, stderr: () => {} },
    );
    expect(rCode).toBe(0);
    const rArgv = JSON.parse(rOut);
    expect(rArgv[rArgv.indexOf("--harness") + 1]).toBe("antigravity");
    expect(rArgv[rArgv.indexOf("--model") + 1]).toBe("gemini-helium");
  });
});

describe("REQ-CRL-6: static safety invariants and docs/config.md role launcher documentation", () => {
  it("REQ-CRL-6 keeps launcher modules free of permission bypasses/bind mounts/token leaks and documents role config & copy-back in docs/config.md", () => {
    for (const rel of [
      "src/lib/role-launcher.js",
      "bin/role-launch.mjs",
      "src/lib/workspace-agent.js",
      "bin/workspace-agent.mjs",
    ]) {
      const src = readFileSync(join(REPO_ROOT, rel), "utf8");
      expect(src, rel).not.toContain("dangerously-skip-permissions");
      expect(src, rel).not.toContain("always-proceed");
      expect(src, rel).not.toContain("--mount");
      expect(src, rel).not.toContain("withSlotAdmissionLock");
      expect(src, rel).not.toContain("slotAdmissionLockPath");
    }

    const cfgDoc = readFileSync(join(REPO_ROOT, "docs/config.md"), "utf8");
    expect(cfgDoc).toMatch(/roles/i);
    expect(cfgDoc).toMatch(/planner/);
    expect(cfgDoc).toMatch(/builder/);
    expect(cfgDoc).toMatch(/reviewer/);
    expect(cfgDoc).toMatch(/role-launch\.mjs/);
    expect(cfgDoc).toMatch(/OUT\//);
    expect(cfgDoc).not.toMatch(/`npm test`|`npx vitest`/);
  });
});
