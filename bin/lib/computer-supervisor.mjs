// Runs as agent, with an empty capability bounding set. Never log pairing offers.
import { spawn } from "node:child_process";
import { access, mkdir, writeFile, rename, rm, readFile } from "node:fs/promises";
import { writeSync } from "node:fs";
import { safeStartupError } from "./computer-startup.mjs";
import {
  cleanupStaleOrcadLock,
  migrateRootHomeProfile,
} from "./computer-home.mjs";
const root = "/opt/sdlc-orca";
await mkdir("/home/agent/.local/share/orca-computer", {
  recursive: true,
  mode: 0o700,
});
try {
  await migrateRootHomeProfile("/home/agent/.local/share/orca-computer");
} catch {
  /* Unreadable profile: leave untouched, server startup reports its own error. */
}
await mkdir("/run/sdlc", { recursive: true, mode: 0o700 });
// JAM-349: keith-computer only — flag file absent on sdlc-computer and authtest-computer.
let authGuardEnabled = false;
try {
  await access(`${root}/auth-guard`);
  authGuardEnabled = true;
} catch {}
if (authGuardEnabled) {
  const { startAuthGuard } = await import("./keith-auth-guard.mjs");
  await startAuthGuard({ userData: "/home/agent/.local/share/orca-computer" });
}
// JAM-349: keith-computer only — prepend read-only /opt/keith-tools/bin to orcad PATH
// and set CLAUDE_CONFIG_DIR + telemetry/auto-update-off env vars when flag file exists.
// Absent on sdlc-computer and authtest-computer. CLAUDE_CODE_OAUTH_TOKEN and
// ANTHROPIC_API_KEY are never passed to orcad (only the claude wrapper sets the token
// for its exec'd child process).
let keithToolsEnabled = false;
try {
  await access(`${root}/keith-tools-path`);
  keithToolsEnabled = true;
} catch {}
if (keithToolsEnabled) {
  await mkdir("/run/sdlc/claude", { recursive: true, mode: 0o700 });
}
const orcadPath = keithToolsEnabled
  ? `/opt/keith-tools/bin:${process.env.PATH || "/usr/local/bin:/usr/bin:/bin"}`
  : process.env.PATH;
// Host loopback port the pairing offer advertises. Absent file = sdlc-computer's 17678;
// keith-computer's install writes its own so the two never advertise the same port.
let transportPort = "17678";
try {
  transportPort = (await readFile(`${root}/transport-port`, "utf8")).trim();
} catch {}
if (!/^\d{4,5}$/.test(transportPort)) transportPort = "17678";
for (;;) {
  await rm("/run/sdlc/computer-ready", { force: true });
  try {
    await cleanupStaleOrcadLock("/home/agent/.local/share/orca-computer");
  } catch {
    /* Leave untouched if cleanup fails; server startup reports its own error. */
  }
  const orcadEnv = {
    ...process.env,
    ...(orcadPath !== undefined ? { PATH: orcadPath } : {}),
    ...(keithToolsEnabled
      ? {
          CLAUDE_CONFIG_DIR: "/run/sdlc/claude",
          DISABLE_AUTOUPDATER: "1",
          DISABLE_TELEMETRY: "1",
          DISABLE_ERROR_REPORTING: "1",
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        }
      : {}),
    // Entrypoint runs as root: HOME would otherwise be /root, unreadable by agent.
    HOME: "/home/agent",
    USER: "agent",
    LOGNAME: "agent",
    ORCA_USER_DATA: "/home/agent/.local/share/orca-computer",
  };
  delete orcadEnv.CLAUDE_CODE_OAUTH_TOKEN;
  delete orcadEnv.ANTHROPIC_API_KEY;
  const child = spawn(
    `${root}/bin/node`,
    [
      `${root}/orcad.js`,
      "--port",
      "7678",
      "--bind",
      "127.0.0.1",
      "--refuse-public",
      "--pairing-address",
      `ws://127.0.0.1:${transportPort}`,
      "--json",
    ],
    {
      env: orcadEnv,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk) => {
    stderr += chunk;
    for (;;) {
      const end = stderr.indexOf("\n");
      if (end < 0) break;
      const safe = safeStartupError(stderr.slice(0, end));
      stderr = stderr.slice(end + 1);
      if (safe) {
        try {
          writeSync(3, `${safe}\n`);
        } catch {}
      }
    }
    if (stderr.length > 65536) stderr = "";
  });
  let pending = "";
  child.stdout.setEncoding("utf8").on("data", async (chunk) => {
    pending += chunk;
    if (pending.length > 1048576) {
      child.kill();
      return;
    }
    for (;;) {
      const end = pending.indexOf("\n");
      if (end < 0) break;
      const line = pending.slice(0, end);
      pending = pending.slice(end + 1);
      try {
        const value = JSON.parse(line);
        if (value.type === "orca_server_ready") {
          await writeFile("/run/sdlc/.computer-ready", JSON.stringify(value), {
            mode: 0o600,
          });
          await rename("/run/sdlc/.computer-ready", "/run/sdlc/computer-ready");
        }
      } catch {
        /* Raw server output may contain pairing data: discard, never log. */
      }
    }
  });
  await new Promise((resolve) => {
    child.once("error", resolve);
    child.once("close", resolve);
  });
  await new Promise((resolve) => setTimeout(resolve, 3000));
}
