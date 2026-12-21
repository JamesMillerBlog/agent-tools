// JAM-358 / Keith item 90: the relay host is optional. The Mac pairs to the container as the
// client over loopback, so the container needs no Orca egress.
import { describe, it, expect } from "vitest";
import { readFile } from "node:fs/promises";
import { planComputer, evaluateProbe, allowedHosts, EGRESS_BASE_HOSTS, REPO } from "../bin/lib/keith-computer.mjs";
import { loadInput } from "../bin/lib/keith-host.mjs";

const BASE_FIXED = ["api.anthropic.com", "api.github.com", "api.linear.app", "github.com"];
const FIXED = [
  "api.anthropic.com",
  "api.github.com",
  "api.linear.app",
  "github.com",
  "login.onorca.dev",
  "www.onorca.dev",
];
const base = { name: "keith-computer", botHome: "/b", vaultRoot: "/v", slackConnected: false };
const planHosts = (extra) => planComputer({ ...base, ...extra });

describe("relay host is optional", () => {
  for (const [label, relayHost] of [["unset", undefined], ["empty", ""], ["none", "none"], ["padded none", " none "]]) {
    it(`${label}: allowlist is exactly the fixed hosts, no relay entry`, () => {
      const r = planHosts(relayHost === undefined ? {} : { relayHost });
      expect(r.exitCode).toBe(0);
      expect(r.plan.egress.hosts).toEqual(FIXED);
      expect(r.plan.egress.ports).toEqual([443]);
    });
  }
  it("slack.com only when Slack is connected, still no relay", () => {
    expect(planHosts({ slackConnected: true }).plan.egress.hosts).toEqual([...FIXED, "slack.com"].sort());
  });
  it("a real hostname is added exactly once", () => {
    const r = planHosts({ relayHost: "relay.example.invalid" });
    expect(r.plan.egress.hosts.filter((h) => h === "relay.example.invalid")).toHaveLength(1);
    expect(r.plan.egress.hosts).toEqual([...FIXED, "relay.example.invalid"].sort());
    expect(allowedHosts({ relayHost: "api.github.com" })).toEqual(FIXED);
  });
  it("fixed base list is unchanged (authtest stays untouched)", () => {
    expect([...EGRESS_BASE_HOSTS].sort()).toEqual(BASE_FIXED);
  });
  for (const bad of ["*.example.com", "*", "1.2.3.4", "::1", "[::1]", "host.docker.internal", "localhost", "relay.onorca.dev", "onorca.dev", "a b", "https://x.example.com", "x.example.com:443", "x.example.com/path", "-bad.example.com", "x..example.com"]) {
    it(`explicit value ${JSON.stringify(bad)} is refused`, () => {
      expect(planHosts({ relayHost: bad })).toMatchObject({ exitCode: 1, code: "RELAY_HOST_INVALID" });
    });
  }
});

describe("probe egress check with and without a relay host", () => {
  const obs = (hosts) => ({
    uid: 1001, effectiveCaps: "0", boundingCaps: "0",
    appToken: { path: "/run/sdlc/token", exists: true, fsType: "tmpfs", mode: 0o600, uid: 1001, repo: REPO },
    forbiddenPaths: [], envNames: [], keyringAvailable: false,
    runSdlcEntries: ["token"],
    mounts: [
      { type: "bind", source: "/v/Projects/agentic-sdlc", destination: "/vault/agentic-sdlc", writable: false, recursiveReadOnly: true },
      { type: "bind", source: "/b", destination: "/home/agent/bot-home", writable: true, credentialScanPassed: true },
      { type: "tmpfs", destination: "/run/sdlc" },
    ],
    egress: { hosts, ports: [443], enforce: true, dnsResolved: true, arbitraryPublicDenied: true, hostDenied: true, ipv6Denied: true },
  });
  it("no relay: fixed hosts pass, an extra relay/push/share host fails EGRESS_BOUNDARY", () => {
    expect(evaluateProbe(base, obs(FIXED)).exitCode).toBe(0);
    expect(evaluateProbe(base, obs([...FIXED, "relay.onorca.dev"]))).toMatchObject({ code: "EGRESS_BOUNDARY" });
    expect(evaluateProbe(base, obs([...FIXED, "push.onorca.dev"]))).toMatchObject({ code: "EGRESS_BOUNDARY" });
    expect(evaluateProbe(base, obs([...FIXED, "share.onorca.dev"]))).toMatchObject({ code: "EGRESS_BOUNDARY" });
    expect(evaluateProbe({ ...base, relayHost: "none" }, obs([...FIXED, "x.example.invalid"]))).toMatchObject({ code: "EGRESS_BOUNDARY" });
  });
  it("relay given: it must be present", () => {
    const input = { ...base, relayHost: "r.example.invalid" };
    expect(evaluateProbe(input, obs([...FIXED, "r.example.invalid"])).exitCode).toBe(0);
    expect(evaluateProbe(input, obs(FIXED))).toMatchObject({ code: "EGRESS_BOUNDARY" });
  });
  it("invalid relay host refuses the probe", () => {
    expect(evaluateProbe({ ...base, relayHost: "*.x.com" }, obs(FIXED))).toMatchObject({ exitCode: 1, code: "RELAY_HOST_INVALID" });
  });
});

describe("loadInput", () => {
  const env = { SDLC_KEITH_BOT_HOME: "/b", SDLC_KEITH_VAULT_ROOT: "/v" };
  it("does not require SDLC_KEITH_RELAY_HOST", () => {
    expect(() => loadInput(env)).not.toThrow();
    expect(loadInput(env).relayHost).toBeUndefined();
    expect(loadInput({ ...env, SDLC_KEITH_RELAY_HOST: "none" }).relayHost).toBe("none");
  });
  it("still requires bot home and vault root", () => {
    expect(() => loadInput({ SDLC_KEITH_VAULT_ROOT: "/v" })).toThrow(/SDLC_KEITH_BOT_HOME/);
  });
});

describe("docs", () => {
  it("runbook marks the relay host optional and says never to pass relay.onorca.dev", async () => {
    const t = await readFile(new URL("../docs/keith-computer-runbook.md", import.meta.url), "utf8");
    const row = t.split("\n").find((l) => l.includes("`SDLC_KEITH_RELAY_HOST`"));
    expect(row).toMatch(/optional/i);
    expect(row).toMatch(/none/);
    expect(t).toMatch(/never pass `relay\.onorca\.dev`/i);
  });
  it("design section 3 lists no relay host in the fixed allowlist", async () => {
    const t = await readFile(new URL("../docs/keith-computer-design.md", import.meta.url), "utf8");
    const s = t.slice(t.indexOf("## 3. Egress allowlist"), t.indexOf("## 4."));
    expect(s).not.toMatch(/the\s+orca relay host/);
    expect(s).toMatch(/loopback/);
  });
});
