// @ts-check
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { runCommand } from "./proof-runtime.js";

const exec = promisify(execFile);
/** Fixed, trusted tar member. Never construct a tar path from PR input. */
function dependencyLinkArchive() {
  const header = Buffer.alloc(512);
  header.write("work/repo/node_modules", 0);
  header.write("0000777\0", 100);
  header.write("0001750\0", 108);
  header.write("0001750\0", 116);
  header.write("00000000000\0", 124);
  header.write("00000000000\0", 136);
  header.fill(32, 148, 156);
  header.write("2", 156);
  header.write("/opt/agent-tools/node_modules", 157);
  header.write("ustar\0", 257);
  header.write("00", 263);
  const checksum = header.reduce((sum, byte) => sum + byte, 0);
  header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148);
  return Buffer.concat([header, Buffer.alloc(1024)]);
}
/** No mounts, sockets, secrets, credentials or network. Source copied into immutable rootfs.
 * Trusted host/image code calls this only AFTER complete signature/coverage validation.
 * Reviewed command prefixes are enrollment policy, not REQ-PROOF-7 file-scope policy.
 * @param {any} record
 * @param {{cwd:string,env:NodeJS.ProcessEnv,image:string,head:string,commands:string[][],execute?:any,feed?:any,runner?:any}} options */
export async function replayInSandbox(record, options) {
  const argv = record.command.argv;
  if (
    !/^sha256:[a-f0-9]{64}$/.test(options.image) ||
    !/^[a-f0-9]{40,64}$/.test(options.head) ||
    record.head !== options.head ||
    record.image !== options.image ||
    record.command.cwd !== "." ||
    !options.commands.some((prefix) =>
      prefix.every((part, i) => argv[i] === part),
    )
  )
    throw new Error("replay policy refused");
  // Host process needs Docker endpoint, but its token/config are NEVER passed into sandbox.
  const execute =
    options.execute ??
    ((
      /** @type {string} */ command,
      /** @type {string[]} */ args,
      extra = {},
    ) =>
      exec(command, args, {
        cwd: options.cwd,
        env: options.env,
        maxBuffer: 128 * 1024 * 1024,
        timeout: 120000,
        ...extra,
      }));
  const feed =
    options.feed ??
    ((/** @type {string[]} */ args, /** @type {Buffer} */ input) =>
      new Promise((resolve, reject) => {
        const child = spawn("docker", args, {
          cwd: options.cwd,
          env: options.env,
          stdio: ["pipe", "ignore", "ignore"],
        });
        const timer = setTimeout(() => child.kill("SIGKILL"), 120000);
        child.on("error", () => {
          clearTimeout(timer);
          reject(new Error("replay source transfer failed"));
        });
        child.on("close", (code) => {
          clearTimeout(timer);
          if (code === 0) resolve(undefined);
          else reject(new Error("replay source transfer failed"));
        });
        child.stdin.on("error", () => {});
        child.stdin.end(input);
      }));
  const source = (
    await execute(
      "git",
      ["archive", "--format=tar", "--prefix=work/repo/", options.head],
      { encoding: "buffer" },
    )
  ).stdout;
  const image = `ghcr.io/jamesmillerblog/agent-tools/sdlc@${options.image}`;
  // Image rebuild must bake reviewed dependency toolchain into /opt/agent-tools/node_modules.
  // npx finds pinned local binaries in PATH; no install/network fallback is permitted.
  let id = "";
  try {
    id = String(
      (
        await execute("docker", [
          "create",
          "--network",
          "none",
          "--read-only",
          "--cap-drop",
          "ALL",
          "--security-opt",
          "no-new-privileges",
          "--pids-limit",
          "128",
          "--memory",
          "1g",
          "--memory-swap",
          "1g",
          "--cpus",
          "2",
          "--user",
          "1000:1000",
          "--tmpfs",
          "/tmp:rw,nosuid,nodev,size=128m,mode=1777",
          "--workdir",
          "/work/repo",
          "--env",
          "HOME=/tmp",
          "--env",
          "CI=1",
          "--env",
          "NO_COLOR=1",
          "--env",
          "npm_config_offline=true",
          "--env",
          "npm_config_cache=/tmp/npm",
          "--env",
          "PATH=/opt/agent-tools/node_modules/.bin:/usr/local/bin:/usr/bin:/bin",
          "--entrypoint",
          argv[0],
          image,
          ...argv.slice(1),
        ])
      ).stdout,
    ).trim();
    if (!/^[a-f0-9]{64}$/.test(id))
      throw new Error("replay container unavailable");
    await feed(["cp", "-", `${id}:/`], source);
    await feed(["cp", "-", `${id}:/`], dependencyLinkArchive());
    const result = await (options.runner ?? runCommand)(
      ["docker", "start", "--attach", id],
      {
        cwd: options.cwd,
        env: options.env,
        maxOutputBytes: 65536,
        timeoutMs: 120000,
      },
    );
    const state = JSON.parse(
      String(
        (
          await execute("docker", [
            "inspect",
            "--format",
            "{{json .State}}",
            id,
          ])
        ).stdout,
      ),
    );
    if (
      state.Running ||
      state.OOMKilled ||
      state.Error ||
      result.error ||
      result.truncated
    )
      throw new Error("replay infrastructure failed");
    return { ...result, exitCode: state.ExitCode, signal: null };
  } catch {
    throw new Error("trusted isolated replay failed");
  } finally {
    if (id) await execute("docker", ["rm", "-f", id]).catch(() => {});
  }
}
