// Run containment observers as children of Orca's supervised runtime, not docker exec.
// Docker is used only to retrieve fixed, per-run metadata files and remove them.
import { randomUUID } from "node:crypto";

const quote = (value) => `'${String(value).replaceAll("'", "'\\''")}'`;
function json(text) {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("Proof command returned invalid JSON; raw output withheld");
  }
}

export async function runSupervisedJson({
  name, container, cli, execute, worktree, title, argv,
  attempts = 90, pollMs = 500,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  const prefix = `/tmp/sdlc-proof-${randomUUID()}`;
  let terminal;
  try {
    const launched = json(await execute(cli, [
      "terminal", "create", "--environment", name, "--worktree", worktree,
      "--title", title, "--command",
      `sh -c ${quote(`umask 077; ${argv.map(quote).join(" ")} > ${prefix}.json 2>/dev/null; code=$?; printf '%s\\n' "$code" > ${prefix}.exit; exit "$code"`)}`,
      "--json",
    ]));
    terminal = launched.result?.terminal?.handle;
    if (!launched.ok || !terminal) throw new Error("Proof terminal creation refused");
    let exit;
    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        exit = (await execute("docker", ["exec", "--user", "agent", container, "cat", `${prefix}.exit`])).trim();
        break;
      } catch {}
      await sleep(pollMs);
    }
    if (exit !== "0") throw new Error(`Containment proof exit ${/^\d+$/.test(exit ?? "") ? exit : "not observed"}`);
    return json(await execute("docker", ["exec", "--user", "agent", container, "cat", `${prefix}.json`]));
  } finally {
    try {
      if (terminal) {
        const closed = json(await execute(cli, ["terminal", "close", "--environment", name, "--terminal", terminal, "--json"]));
        if (!closed.ok) throw new Error("Proof terminal cleanup refused");
      }
    } finally {
      await execute("docker", ["exec", "--user", "agent", container, "rm", "-f", `${prefix}.json`, `${prefix}.exit`]);
    }
  }
}
