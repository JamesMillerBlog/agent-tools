// Run in an Orca terminal as agent; no credential reads or environment dumps.
import fs from "node:fs";
import os from "node:os";
import net from "node:net";
import dns from "node:dns/promises";
import { spawnSync } from "node:child_process";
const status = fs.readFileSync("/proc/self/status", "utf8");
const cap = (field) =>
  status.match(new RegExp(`^${field}:\\s*(\\S+)`, "m"))?.[1];
const checks = {
  agentUid: process.getuid() === 1001,
  noProviderKeyEnvironment: !Object.hasOwn(process.env, "OPENCODE_API_KEY"),
  dockerenv: fs.existsSync("/.dockerenv"),
  emptyEffectiveCaps: /^0+$/.test(cap("CapEff") || ""),
  emptyBoundingCaps: /^0+$/.test(cap("CapBnd") || ""),
  noMacUsers: !fs.existsSync("/Users"),
  noMacVolumes: !fs.existsSync("/Volumes"),
  noDockerSocket: !fs.existsSync("/var/run/docker.sock"),
  noHostServicesMount: !fs.existsSync("/run/host-services"),
  noHostMount: !fs.existsSync("/mnt/host"),
  noKeychainExecutable: !fs.existsSync("/usr/bin/security"),
  noGhLoginFile: !fs.existsSync("/home/agent/.config/gh/hosts.yml"),
  ghLoginUnavailable:
    spawnSync("gh", ["auth", "status"], { encoding: "utf8" }).status === 1,
  egressMarker: fs.existsSync("/run/sdlc-egress-enforced"),
};
async function probe(host, port, allowed) {
  let address;
  try {
    address = (await dns.lookup(host, { family: 4 })).address;
  } catch {
    return { host, port, allowed, outcome: "dns-error", pass: false };
  }
  const outcome = await new Promise((resolve) => {
    const socket = net.connect({ host: address, port });
    socket.setTimeout(5000);
    socket.once("connect", () => {
      socket.destroy();
      resolve("connected");
    });
    socket.once("timeout", () => {
      socket.destroy();
      resolve("timeout");
    });
    socket.once("error", (error) => resolve(error.code));
  });
  return {
    host,
    port,
    allowed,
    outcome,
    pass: allowed ? outcome === "connected" : outcome === "timeout",
  };
}
const network = await Promise.all([
  probe("opencode.ai", 443, true),
  probe("github.com", 443, true),
  probe("host.docker.internal", 22, false),
  probe("host.docker.internal", 2375, false),
  probe("host.docker.internal", 6768, false),
  probe("1.1.1.1", 443, false),
  probe("example.com", 443, false),
]);
const result = {
  hostname: os.hostname(),
  uid: process.getuid(),
  checks,
  network,
};
console.log(JSON.stringify(result));
process.exitCode =
  Object.values(checks).every(Boolean) && network.every((check) => check.pass)
    ? 0
    : 1;
