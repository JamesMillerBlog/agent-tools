// Run containment observers as children of Orca's supervised runtime, not docker exec.
// Docker is used only to retrieve fixed, per-run metadata files and remove them.
import { createHash, randomUUID } from "node:crypto";

const quote = (value) => `'${String(value).replaceAll("'", "'\\''")}'`;
function json(text) {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("Proof command returned invalid JSON; raw output withheld");
  }
}

/** Check runner transport. Keep its reported exit distinct from the wrapper process exit. */
export async function runSupervisedCheck({
  name, container, cli, execute, argv, correlationId,
  attempts = 660, pollMs = 500,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  if (!Number.isInteger(attempts) || attempts < 1 || attempts > 1200 || !Number.isFinite(pollMs) || pollMs < 0 || pollMs > 1000)
    throw new Error("Invalid check polling bounds");
  const id = /^[a-zA-Z0-9_-]{1,80}$/.test(correlationId || "")
    ? correlationId : createHash("sha256").update(String(correlationId)).digest("hex").slice(0, 16);
  const prefix = `/tmp/sdlc-check-${id}-${randomUUID()}`;
  let terminal;
  let command = [cli, "terminal", "create", "--environment", name, "--worktree", "path:/work/agent-tools", "--keep-open", "--title", "keith-check", "--json"];
  let result;
  const failed = (reason) => ({ exitCode: null, assertions: { verified: false }, evidence: { reason } });
  try {
    const launched = json(await execute(command[0], command.slice(1)));
    terminal = launched.result?.terminal?.handle;
    if (!launched.ok || !terminal) throw new Error("create");
    // Explicit sh wrapper works even when the supervised user's login shell is not POSIX.
    const script = `umask 077; ${argv.map(quote).join(" ")} > ${prefix}.json 2>/dev/null; code=$?; printf '%s\\n' "$code" > ${prefix}.exit`;
    command = [cli, "terminal", "send", "--environment", name, "--terminal", terminal,
      "--text", `sh -c ${quote(script)}`, "--enter", "--json"];
    const sent = json(await execute(command[0], command.slice(1)));
    if (!sent.ok) throw new Error("send");
    let exit;
    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        exit = (await execute("docker", ["exec", "--user", "agent", container, "cat", `${prefix}.exit`])).trim();
        break;
      } catch {}
      if (attempt + 1 < attempts) await sleep(pollMs);
    }
    if (exit === undefined) result = failed("Check terminal timed out waiting for exit file");
    else if (!/^(0|[1-9][0-9]{0,2})$/.test(exit) || Number(exit) > 255)
      result = failed("Check terminal returned invalid exit code");
    else {
      const body = json(await execute("docker", ["exec", "--user", "agent", container, "cat", `${prefix}.json`]));
      let exitCode = Number(exit);
      if (exitCode === 0) exitCode = Number.isInteger(body?.exitCode) ? body.exitCode : null;
      result = {
        exitCode,
        assertions: body?.assertions,
        evidence: body?.evidence,
      };
    }
  } catch {
    // Subprocess errors can carry private paths or output. Never forward their text.
    result = failed("Check terminal creation, submission or JSON result failed; raw output withheld");
  } finally {
    try {
      if (terminal) {
        const closed = json(await execute(cli, ["terminal", "close", "--environment", name, "--terminal", terminal, "--json"]));
        if (!closed.ok) throw new Error("close");
      }
    } catch {
      result = failed("Check terminal cleanup failed; raw output withheld");
    }
    try {
      await execute("docker", ["exec", "--user", "agent", container, "rm", "-f", `${prefix}.json`, `${prefix}.exit`]);
    } catch {
      result = failed("Check result file cleanup failed; raw output withheld");
    }
  }
  return { ...result, command, correlationId, evidence: { ...result.evidence, runCorrelationId: correlationId } };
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
