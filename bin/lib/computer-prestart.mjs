// Root provisioning probe: short-lived agent server, no pairing, private diagnostics.
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, mkdir, chown, chmod, rm, open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { safeStartupError } from "./computer-startup.mjs";

const profile = await mkdtemp(join(tmpdir(), "sdlc-computer-prestart-"));
await chown(profile, 1001, 1001);
await mkdir("/var/log/sdlc-computer", { recursive: true, mode: 0o700 });
await chmod("/var/log/sdlc-computer", 0o700);
const log = await open("/var/log/sdlc-computer/prestart.stderr", "w", 0o600);
await log.chmod(0o600);
let child;
let firstError;
let ready = false;
let pending = "";
let stdout = "";
let timer;
try {
  child = spawn(
    "setpriv",
    [
      "--reuid=agent",
      "--regid=agent",
      "--init-groups",
      "--bounding-set=-all",
      "/opt/sdlc-orca/bin/node",
      "/opt/sdlc-orca/orcad.js",
      "--port",
      "0",
      "--bind",
      "127.0.0.1",
      "--refuse-public",
      "--no-pairing",
      "--json",
    ],
    {
      env: { ...process.env, ORCA_USER_DATA: profile },
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  child.stderr.setEncoding("utf8").on("data", (chunk) => {
    pending += chunk;
    for (;;) {
      const end = pending.indexOf("\n");
      if (end < 0) break;
      const value = safeStartupError(pending.slice(0, end));
      pending = pending.slice(end + 1);
      if (value && !firstError) {
        firstError = value;
        void log.write(`${value}\n`);
      }
    }
    if (pending.length > 65536) pending = "";
  });
  const outcome = await new Promise((resolve) => {
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      stdout += chunk;
      if (stdout.length > 1048576) stdout = "";
      for (const line of stdout.split("\n")) {
        try {
          if (JSON.parse(line).type === "orca_server_ready") {
            ready = true;
            resolve("ready");
          }
        } catch {}
      }
    });
    child.once("error", () => resolve("spawn-error"));
    child.once("close", () => resolve("exited"));
    timer = setTimeout(() => resolve("timeout"), 12000);
  });
  if (!ready)
    throw new Error(
      firstError ||
        `orcad prestart ${outcome}; no safe startup error title emitted`,
    );
  console.log(JSON.stringify({ prestart: "ready", pairing: false }));
} catch (error) {
  const safe = firstError || error.message;
  console.error(safe);
  console.log(
    JSON.stringify({ prestart: "failed", firstError: safe, exitCode: 1 }),
  );
  process.exitCode = process.argv.includes("--report") ? 0 : 1;
} finally {
  clearTimeout(timer);
  if (child?.pid) {
    // Include detached daemon descendants while their parent links still exist.
    const ps = spawnSync("ps", ["-eo", "pid=,ppid="], { encoding: "utf8" });
    const rows = (ps.stdout || "")
      .trim()
      .split("\n")
      .map((line) => line.trim().split(/\s+/).map(Number));
    const descendants = new Set([child.pid]);
    for (let pass = 0; pass < rows.length; pass++)
      for (const [pid, parent] of rows)
        if (descendants.has(parent)) descendants.add(pid);
    for (const pid of [...descendants].reverse()) {
      try {
        process.kill(pid, "SIGTERM");
      } catch {}
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
    for (const pid of [...descendants].reverse()) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {}
    }
  }
  await log.close();
  await rm(profile, { recursive: true, force: true });
}
