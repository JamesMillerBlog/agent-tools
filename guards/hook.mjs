#!/usr/bin/env node
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { checkHostGuard } from "./policy.mjs";

export function evaluateHook(client, payload, options = {}) {
  const tool =
    client === "antigravity" ? payload?.toolCall?.name : payload?.tool_name;
  const args =
    client === "antigravity" ? payload?.toolCall?.args : payload?.tool_input;
  const cwd =
    typeof payload?.cwd === "string" && payload.cwd
      ? payload.cwd
      : (options.cwd ?? process.cwd());
  const paths =
    client === "antigravity" &&
    !payload?.cwd &&
    Array.isArray(payload?.workspacePaths)
      ? [cwd, ...payload.workspacePaths]
      : [cwd];
  for (const path of paths) {
    const result = checkHostGuard(
      { cwd: path, tool, command: args?.command ?? args?.CommandLine ?? "" },
      options,
    );
    if (!result.allow) return result;
  }
  return { allow: true, reason: "Host guard does not apply" };
}

function main() {
  const client = process.argv[2];
  if (!["claude", "antigravity"].includes(client))
    throw new Error("Expected claude or antigravity");
  let result;
  try {
    result = evaluateHook(client, JSON.parse(readFileSync(0, "utf8")));
  } catch {
    // No shell parsing or payload execution; malformed input cannot open a child workspace.
    result = checkHostGuard({ cwd: process.cwd() });
  }
  if (client === "antigravity") {
    // Antigravity nonzero exits FAIL OPEN. Denials MUST be JSON with exit 0.
    console.log(
      JSON.stringify(
        result.allow ? {} : { decision: "deny", reason: result.reason },
      ),
    );
  } else if (!result.allow) {
    console.error(result.reason);
    process.exitCode = 2;
  }
}

if (
  process.argv[1] &&
  realpathSync.native(process.argv[1]) === fileURLToPath(import.meta.url)
)
  main();
