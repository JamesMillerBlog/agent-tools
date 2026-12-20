#!/usr/bin/env node
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const source = fileURLToPath(new URL("./", import.meta.url));
const quote = (text) => `'${text.replaceAll("'", "'\\''")}'`;
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
function existing(path) {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return "";
    throw error;
  }
}

function configuration(path) {
  let value;
  try {
    value = JSON.parse(existing(path) || "{}");
  } catch {
    throw new Error(`Invalid configuration at ${path}; no files changed`);
  }
  if (!value || Array.isArray(value) || typeof value !== "object")
    throw new Error(`Expected configuration object at ${path}`);
  return value;
}

/** Build a complete, deterministic installation plan without writing anything. */
export function planInstall({
  home = homedir(),
  node = process.execPath,
} = {}) {
  const runtime = join(home, ".local/share/sdlc-host-guard");
  const extension = join(home, ".pi/agent/extensions/sdlc-host-guard");
  const claude = join(home, ".claude/settings.json");
  const antigravity = join(home, ".gemini/config/hooks.json");
  const files = [];
  const add = (path, after) =>
    files.push({ path, before: existing(path), after });
  for (const name of ["policy.mjs", "hook.mjs", "antigravity.sh"]) {
    add(join(runtime, name), readFileSync(join(source, name), "utf8"));
  }
  add(join(extension, "index.js"), readFileSync(join(source, "pi.js"), "utf8"));
  add(
    join(extension, "policy.mjs"),
    readFileSync(join(source, "policy.mjs"), "utf8"),
  );
  const command = `${quote(node)} ${quote(join(runtime, "hook.mjs"))} claude`;
  const settings = configuration(claude);
  if (
    settings.hooks !== undefined &&
    (!settings.hooks ||
      Array.isArray(settings.hooks) ||
      typeof settings.hooks !== "object")
  ) {
    throw new Error(
      "Claude hooks must be an object; refusing to replace existing configuration",
    );
  }
  settings.hooks ??= {};
  settings.hooks.PreToolUse ??= [];
  if (!Array.isArray(settings.hooks.PreToolUse))
    throw new Error("Claude PreToolUse must be an array");
  if (
    !settings.hooks.PreToolUse.some(
      (entry) =>
        entry.matcher === "*" &&
        entry.hooks?.some((hook) => hook.command === command),
    )
  ) {
    settings.hooks.PreToolUse.push({
      matcher: "*",
      hooks: [{ type: "command", command, timeout: 10 }],
    });
  }
  add(claude, json(settings));
  const agy = configuration(antigravity);
  agy["sdlc-host-guard"] = {
    PreToolUse: [
      {
        matcher: "*",
        hooks: [
          {
            type: "command",
            command: `/bin/sh ${quote(join(runtime, "antigravity.sh"))} ${quote(node)} ${quote(join(runtime, "hook.mjs"))}`,
            timeout: 10,
          },
        ],
      },
    ],
  };
  add(antigravity, json(agy));
  return files.filter((file) => file.before !== file.after);
}

export function unifiedDiff({ path, before, after }) {
  const lines = (text) => (text ? text.replace(/\n$/, "").split("\n") : []);
  const old = lines(before);
  const next = lines(after);
  return (
    [
      `--- ${before ? path : "/dev/null"}`,
      `+++ ${path}`,
      `@@ -${old.length ? 1 : 0},${old.length} +${next.length ? 1 : 0},${next.length} @@`,
      ...old.map((line) => `-${line}`),
      ...(before && !before.endsWith("\n")
        ? ["\\ No newline at end of file"]
        : []),
      ...next.map((line) => `+${line}`),
      ...(after && !after.endsWith("\n")
        ? ["\\ No newline at end of file"]
        : []),
    ].join("\n") + "\n"
  );
}

export function install(args) {
  let home = homedir();
  let node = process.execPath;
  let apply = false;
  let dry = false;
  while (args.length) {
    const flag = args.shift();
    if (flag === "--apply") apply = true;
    else if (flag === "--dry-run") dry = true;
    else if (["--home", "--node"].includes(flag)) {
      const value = args.shift();
      if (!value || !value.startsWith("/"))
        throw new Error(`${flag} requires an absolute path`);
      if (flag === "--home") home = value;
      else node = value;
    } else throw new Error(`Unknown option: ${flag}`);
  }
  if (apply && dry) throw new Error("Choose --dry-run or --apply, not both");
  const plan = planInstall({ home, node });
  for (const file of plan) process.stdout.write(unifiedDiff(file));
  if (apply) {
    for (const file of plan) {
      mkdirSync(dirname(file.path), { recursive: true, mode: 0o700 });
      writeFileSync(file.path, file.after, { mode: 0o600 });
    }
  }
  return plan;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    install(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
