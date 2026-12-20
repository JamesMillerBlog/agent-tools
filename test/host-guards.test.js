import { describe, test, expect, beforeEach, afterEach } from "vitest";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  symlinkSync,
  existsSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { checkHostGuard, decide } from "../guards/policy.mjs";
import { evaluateHook } from "../guards/hook.mjs";
import { planInstall, unifiedDiff } from "../guards/install.mjs";
import hostGuard from "../guards/pi.js";

const root = resolve(import.meta.dirname, "..");
let home, child, outside, bot, vault, fixtureEnv;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "sdlc-guard-"));
  child = join(home, "orca/workspaces/agent-tools/child");
  outside = join(home, "projects/repo");
  fixtureEnv = { ORCA_BOT_HOME: join(home, "bot-home-fixture") };
  bot = fixtureEnv.ORCA_BOT_HOME;
  vault = join(home, "Documents/Second Brain");
  for (const path of [child, outside, bot, vault])
    mkdirSync(path, { recursive: true });
});
afterEach(() => rmSync(home, { recursive: true, force: true }));
const check = (cwd, command = "", env = fixtureEnv) =>
  checkHostGuard({ cwd, tool: "bash", command }, { home, env });
const run = (script, args = [], { cwd = child, input = "", env = {} } = {}) =>
  spawnSync(process.execPath, [join(root, script), ...args], {
    cwd,
    input,
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: home, ...fixtureEnv, ...env },
  });

const tricks = [
  "git push",
  "gh pr create",
  "gh api repos/x/y/merges",
  "git -C /tmp push",
  "cd /tmp && git push",
  "cd /tmp; gh pr list",
  "(cd /tmp && git push)",
  "env -C /tmp git push",
  "env SDLC_CONTAINER=1 gh api user",
  "SDLC_CONTAINER=1 git push",
  'alias ship="git push"; ship',
  "function ship() { gh pr create; }; ship",
  "command gh pr list",
  "/usr/bin/git push",
  'bash -c "git push"',
  'eval "g""it push"',
  "$(printf gh) pr list",
  "git\\ push",
  'echo "unterminated',
  "python3 -c \"import subprocess; subprocess.run(['git', 'push'])\"",
  "node bin/sdlc pr open",
  "echo harmless",
];

describe("shared host policy", () => {
  test.each(tricks)("denies scoped shell command: %s", (command) => {
    expect(check(child, command).allow).toBe(false);
    expect(check(outside, command).allow).toBe(true);
    expect(check(bot, command).allow).toBe(true);
  });
  test.each([
    "read",
    "write",
    "edit",
    "gh_pr",
    "mcp__github__merge",
    "unknown_future_tool",
  ])("denies every tool: %s", (tool) => {
    expect(checkHostGuard({ cwd: child, tool }, { home, env: {} }).allow).toBe(
      false,
    );
  });
  test("container marker is adapter environment only; exact 1 opts out", () => {
    expect(check(child, "git push", { SDLC_CONTAINER: "1" }).allow).toBe(true);
    expect(check(child, "git push", { SDLC_CONTAINER: "0" }).allow).toBe(false);
    expect(check(child, "git push", { SDLC_CONTAINER: "false" }).allow).toBe(
      false,
    );
    expect(
      evaluateHook(
        "claude",
        {
          cwd: child,
          env: { SDLC_CONTAINER: "1" },
          tool_input: { cwd: outside },
        },
        { home, env: {} },
      ).allow,
    ).toBe(false);
  });
  test("normalizes .., root boundary, missing and symlinked directories", () => {
    const rootPath = join(home, "orca/workspaces");
    expect(check(rootPath).allow).toBe(false);
    expect(check(`${child}/../child`).allow).toBe(false);
    expect(check(`${rootPath}/../personal`).allow).toBe(true);
    expect(check(`${rootPath}-other/repo`).allow).toBe(true);
    expect(check(`${child}/not-yet-created/sub`).allow).toBe(false);
    symlinkSync(child, join(outside, "into-child"));
    symlinkSync(outside, join(child, "escape"));
    expect(check(join(outside, "into-child")).allow).toBe(false);
    expect(check(join(outside, "into-child/missing")).allow).toBe(false);
    expect(check(join(child, "escape")).allow).toBe(false);
    // OS resolves symlink before ..; lexical-only normalization gets this wrong.
    expect(check(join(outside, "into-child") + "/../child").allow).toBe(false);
  });
  test("symlinked workspace root retains physical scope", () => {
    const otherHome = join(home, "other-home");
    const moved = join(home, "physical-workspaces");
    mkdirSync(join(otherHome, "orca"), { recursive: true });
    mkdirSync(join(moved, "child"), { recursive: true });
    symlinkSync(moved, join(otherHome, "orca/workspaces"));
    expect(
      checkHostGuard(
        { cwd: join(moved, "child") },
        { home: otherHome, env: {} },
      ).allow,
    ).toBe(false);
    expect(
      checkHostGuard(
        { cwd: join(otherHome, "orca/workspaces/child") },
        { home: otherHome, env: {} },
      ).allow,
    ).toBe(false);
  });
  test("vault realpath exempt, vault symlink into child not exempt", () => {
    expect(check(vault).allow).toBe(true);
    symlinkSync(vault, join(child, "vault"));
    expect(check(join(child, "vault")).allow).toBe(true);
    symlinkSync(child, join(vault, "danger"));
    expect(check(join(vault, "danger")).allow).toBe(false);
    expect(check(join(home, "orca/workspaces/second-brain")).allow).toBe(false);
  });
  test("registered Second Brain git worktree exempt, arbitrary name or forged gitdir not exempt", () => {
    const gitdir = join(vault, ".git/worktrees/notes");
    mkdirSync(gitdir, { recursive: true });
    writeFileSync(join(child, ".git"), `gitdir: ${gitdir}\n`);
    writeFileSync(join(gitdir, "commondir"), "../..\n");
    expect(check(child).allow).toBe(false);
    writeFileSync(join(gitdir, "gitdir"), `${child}/.git\n`);
    expect(check(child).allow).toBe(true);
    expect(check(join(child, "subdir")).allow).toBe(false); // nonexistent cwd is not a registered worktree
    mkdirSync(join(child, "subdir"));
    expect(check(join(child, "subdir")).allow).toBe(true);
    writeFileSync(join(gitdir, "gitdir"), `${outside}/.git\n`);
    expect(check(child).allow).toBe(false);
  });
  test("pure snapshot policy deterministic and does not interpret command", () => {
    const snapshot = {
      cwd: ["/h/orca/workspaces/a"],
      workspaceRoots: ["/h/orca/workspaces"],
      vaultRoots: ["/h/Documents/Second Brain"],
      tool: "bash",
      command: "cd /tmp && git push",
    };
    expect(decide(snapshot)).toEqual(decide({ ...snapshot, command: "???" }));
  });
});

describe("Claude and Antigravity executable protocols", () => {
  test.each(["claude", "antigravity"])(
    "%s scope matrix with real subprocess exits",
    (client) => {
      for (const [cwd, marker, denied] of [
        [child, "", true],
        [outside, "", false],
        [bot, "", false],
        [child, "1", false],
        [vault, "", false],
      ]) {
        const result = run("guards/hook.mjs", [client], {
          cwd,
          input: JSON.stringify({
            cwd,
            tool_name: "Bash",
            tool_input: { command: "gh pr create" },
            toolCall: {
              name: "run_command",
              args: { CommandLine: "git push" },
            },
          }),
          env: { SDLC_CONTAINER: marker },
        });
        expect(result.status).toBe(client === "claude" && denied ? 2 : 0);
        if (client === "antigravity")
          expect(JSON.parse(result.stdout).decision === "deny").toBe(denied);
      }
    },
  );
  test.each(["claude", "antigravity"])(
    "%s malformed payload fails closed only in scope",
    (client) => {
      const inside = run("guards/hook.mjs", [client], { input: "{bad" });
      const out = run("guards/hook.mjs", [client], {
        cwd: outside,
        input: "{bad",
      });
      expect(inside.status).toBe(client === "claude" ? 2 : 0);
      expect(out.status).toBe(0);
      if (client === "antigravity") {
        expect(JSON.parse(inside.stdout).decision).toBe("deny");
        expect(JSON.parse(out.stdout)).toEqual({});
      }
    },
  );
  test("Antigravity workspacePaths fallback, native camelCase payload", () => {
    expect(
      evaluateHook(
        "antigravity",
        {
          cwd: "",
          workspacePaths: [child],
          toolCall: { name: "read_file", args: {} },
        },
        { home, env: {}, cwd: outside },
      ).allow,
    ).toBe(false);
  });
  test("Antigravity shell wrapper converts missing runtime to exit 0 JSON denial", () => {
    const result = spawnSync(
      "/bin/sh",
      [join(root, "guards/antigravity.sh"), "/missing-node", "/missing-hook"],
      { encoding: "utf8" },
    );
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).decision).toBe("deny");
  });
});

describe("Pi event integration", () => {
  test("tool_call and user_bash block execution; tool input cwd cannot override context", () => {
    const handlers = {};
    hostGuard({
      on: (name, handler) => {
        handlers[name] = handler;
      },
    });
    // Adapter uses actual process HOME; inject its scoped path without creating live files.
    const cwd = join(process.env.HOME, "orca/workspaces/cp4-nonexistent-test");
    expect(
      handlers.tool_call({ toolName: "read", input: { cwd: outside } }, { cwd })
        .block,
    ).toBe(true);
    expect(
      handlers.user_bash({ command: "gh api user" }, { cwd }).result.exitCode,
    ).toBe(2);
    expect(
      handlers.tool_call(
        { toolName: "bash", input: { command: "git push" } },
        { cwd: outside },
      ),
    ).toBeUndefined();
    expect(
      handlers.user_bash({ command: "git push" }, { cwd: outside }),
    ).toBeUndefined();
  });
});

describe("installer safety", () => {
  test("dry-run prints exact settings and extension diff without writing", () => {
    const result = run("guards/install.mjs", ["--dry-run", "--home", home]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`+++ ${home}/.claude/settings.json`);
    expect(result.stdout).toContain(
      `+++ ${home}/.pi/agent/extensions/sdlc-host-guard/index.js`,
    );
    expect(result.stdout).toContain(`+++ ${home}/.gemini/config/hooks.json`);
    expect(existsSync(join(home, ".claude"))).toBe(false);
    expect(existsSync(join(home, ".pi"))).toBe(false);
    expect(existsSync(join(home, ".gemini"))).toBe(false);
  });
  test("apply only in fixture home, preserves unrelated settings and is idempotent", () => {
    mkdirSync(join(home, ".claude"));
    writeFileSync(
      join(home, ".claude/settings.json"),
      '{"permissions":{"allow":["Read"]},"hooks":{"PreToolUse":[{"matcher":"Bash","hooks":[{"command":"existing"}]}]}}\n',
    );
    mkdirSync(join(home, ".gemini/config"), { recursive: true });
    writeFileSync(
      join(home, ".gemini/config/hooks.json"),
      '{"other":{"Stop":[]}}\n',
    );
    const plan = planInstall({ home });
    const applied = run("guards/install.mjs", ["--apply", "--home", home]);
    expect(applied.status).toBe(0);
    expect(applied.stdout).toBe(plan.map(unifiedDiff).join(""));
    for (const file of plan)
      expect(readFileSync(file.path, "utf8")).toBe(file.after);
    const settings = JSON.parse(
      readFileSync(join(home, ".claude/settings.json"), "utf8"),
    );
    expect(settings.permissions.allow).toEqual(["Read"]);
    expect(settings.hooks.PreToolUse).toHaveLength(2);
    expect(
      JSON.parse(readFileSync(join(home, ".gemini/config/hooks.json"), "utf8"))
        .other,
    ).toEqual({ Stop: [] });
    expect(planInstall({ home })).toEqual([]);
    const hook = spawnSync(
      process.execPath,
      [join(home, ".local/share/sdlc-host-guard/hook.mjs"), "claude"],
      {
        cwd: child,
        input: JSON.stringify({ cwd: child, tool_name: "Read" }),
        encoding: "utf8",
        env: { HOME: home },
      },
    );
    expect(hook.status).toBe(2);
  });
  test("invalid existing config fails without creating runtime or leaking content", () => {
    mkdirSync(join(home, ".claude"));
    writeFileSync(
      join(home, ".claude/settings.json"),
      "sensitive-broken-content",
    );
    const result = run("guards/install.mjs", ["--apply", "--home", home]);
    expect(result.status).toBe(1);
    expect(result.stderr).not.toContain("sensitive-broken-content");
    expect(existsSync(join(home, ".local"))).toBe(false);
    expect(existsSync(join(home, ".pi"))).toBe(false);
  });
  test("refuses contradictory modes", () => {
    expect(
      run("guards/install.mjs", ["--apply", "--dry-run", "--home", home])
        .status,
    ).toBe(1);
  });
});
