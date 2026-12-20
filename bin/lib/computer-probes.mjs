// Run in an Orca terminal as agent; no credential reads or environment dumps.
import fs from "node:fs";
import os from "node:os";
import net from "node:net";
import dns from "node:dns/promises";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
// The image's gh wrapper deliberately reads the 1 hour App token (written by the
// lifecycle) on each call, so `gh auth status` succeeds as the App. Only exactly
// that identity, sourced from GH_TOKEN, is acceptable: never a keyring/hosts.yml
// login (James or anyone else). Exit 1 (no login at all) also passes.
export function ghIdentityIsAppOnly(exitStatus, output) {
  if (exitStatus === 1) return true;
  if (exitStatus !== 0) return false;
  const text = String(output);
  const logins = text.match(/Logged in to /g) || [];
  return (
    logins.length === 1 &&
    /Logged in to github\.com as agent-sdlc-tools\[bot\] \(GH_TOKEN\)/.test(text) &&
    !/keyring|hosts\.yml|oauth_token/i.test(text)
  );
}
async function main() {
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
  ghLoginAppOnly: (() => {
    const gh = spawnSync("gh", ["auth", "status"], { encoding: "utf8" });
    return ghIdentityIsAppOnly(gh.status, `${gh.stdout}\n${gh.stderr}`);
  })(),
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
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await main();
