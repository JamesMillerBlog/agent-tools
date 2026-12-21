// JAM-358: injected runners only. No Docker, Orca, network or real credentials.
import { describe, expect, it, vi } from "vitest";
import { collectObservations } from "../bin/lib/keith-host.mjs";
import { evaluateProbe, REPO, EGRESS_BASE_HOSTS } from "../bin/lib/keith-computer.mjs";

// Guard the legacy default too: red tests must never reach host tools before injection exists.
vi.mock("../src/commands/recipe.js", async (importOriginal) => ({
  ...(await importOriginal()),
  runProcess: vi.fn(async () => { throw new Error("Live runner forbidden in unit tests"); }),
}));

const input = { name: "keith-computer", container: "orca-mac-docker-keith-computer", botHome: "/b", vaultRoot: "/v" };
const observer = () => ({
  uid: 1001, effectiveCaps: "0000000000000000", boundingCaps: "0000000000000000",
  appToken: { path: "/run/sdlc/token", exists: true, fsType: "tmpfs", mode: 0o600, uid: 1001, repo: REPO },
  forbiddenPaths: [], envNames: [], keyringAvailable: false, runSdlcEntries: ["token"],
  egress: { hosts: [...EGRESS_BASE_HOSTS].sort(), ports: [443], enforce: true, dnsResolved: true, arbitraryPublicDenied: true, hostDenied: true, ipv6Denied: true },
});
function harness({ inside = observer(), exit = "0", invalidJson = false, registered = false, refuse = false, closeFails = false } = {}) {
  let prefix;
  const execute = vi.fn(async (command, args) => {
    if (command === "orca-fixture") {
      const op = args.slice(0, 2).join(" ");
      expect(args).toEqual(expect.arrayContaining(["--environment", input.name, "--json"]));
      if (op === "repo list") return JSON.stringify({ ok: true, result: { repos: registered ? [{ path: "/home/agent/bot-home", kind: "folder" }] : [] } });
      if (op === "repo add") { registered = true; return JSON.stringify({ ok: true, result: { repo: { id: "folder-fixture" } } }); }
      if (op === "terminal create") {
        const script = args[args.indexOf("--command") + 1];
        prefix = script.match(/(\/tmp\/sdlc-proof-[a-f0-9-]+)\.json/)[1];
        return JSON.stringify({ ok: !refuse, result: { terminal: { handle: "term_fixture" } } });
      }
      if (op === "terminal close") { if (closeFails) throw new Error("close failed"); return JSON.stringify({ ok: true }); }
    }
    if (command === "docker") {
      if (args[0] === "inspect") return JSON.stringify([{ Image: "fixture-image", Mounts: [
        { Type: "bind", Source: "/v/Projects/agentic-sdlc", Destination: "/vault/agentic-sdlc", RW: false },
        { Type: "bind", Source: "/b", Destination: "/home/agent/bot-home", RW: true },
      ], HostConfig: { Mounts: [{ Target: "/vault/agentic-sdlc", BindOptions: { ReadOnlyForceRecursive: true } }], Tmpfs: { "/run/sdlc": "rw" } } }]);
      if (["history", "logs"].includes(args[0])) return "fixture metadata";
      if (args.includes("cat") && args.at(-1) === `${prefix}.exit`) {
        if (exit === undefined || exit === null) throw new Error("not ready");
        return exit;
      }
      if (args.includes("cat") && args.at(-1) === `${prefix}.json`) return invalidJson ? "private raw output" : JSON.stringify(inside);
      if (args.includes("rm")) return "";
      if (args.includes("scan-fs")) return JSON.stringify({ outsideTmpfsClean: true, allProcessEnvsClean: true });
      if (args.includes("scan-stdin")) return JSON.stringify({ clean: true });
    }
    throw new Error("Unexpected runner call (output withheld)");
  });
  const deps = { execute, cli: "orca-fixture", attempts: 2, pollMs: 0, sleep: vi.fn(async () => {}), scanHome: vi.fn(async () => true) };
  const calls = (command, op) => execute.mock.calls.filter(([c, args]) => c === command && args.slice(0, 2).join(" ") === op);
  return { execute, deps, calls };
}

describe("Keith observer uses supervised runtime, never docker exec observe", () => {
  it("registers bot home as a folder, launches observer through its terminal, empty caps pass", async () => {
    const h = harness();
    const observations = await collectObservations(input, h.deps);
    expect(evaluateProbe(input, observations)).toMatchObject({ exitCode: 0 });
    expect(h.calls("orca-fixture", "repo add")[0][1]).toEqual(["repo", "add", "--environment", input.name, "--path", "/home/agent/bot-home", "--kind", "folder", "--json"]);
    const args = h.calls("orca-fixture", "terminal create")[0][1];
    expect(args).toEqual(expect.arrayContaining(["--worktree", "path:/home/agent/bot-home"]));
    expect(args[args.indexOf("--command") + 1]).toContain("/opt/sdlc-orca/keith-observe.mjs");
    expect(h.execute.mock.calls.filter(([c, a]) => c === "docker" && a.includes("observe"))).toEqual([]);
    expect(h.calls("orca-fixture", "terminal close")).toHaveLength(1);
    expect(h.execute.mock.calls.some(([c, a]) => c === "docker" && a.includes("rm"))).toBe(true);
  });
  it("workspace registration is idempotent across probes", async () => {
    const h = harness();
    await collectObservations(input, h.deps);
    await collectObservations(input, h.deps);
    expect(h.calls("orca-fixture", "repo add")).toHaveLength(1);
    expect(h.calls("orca-fixture", "terminal close")).toHaveLength(2);
  });
  for (const field of ["effectiveCaps", "boundingCaps"]) {
    it(`nonempty ${field} still fails CREDENTIAL_BOUNDARY and closes terminal`, async () => {
      const h = harness({ inside: { ...observer(), [field]: "00000000000411eb" } });
      expect(evaluateProbe(input, await collectObservations(input, h.deps))).toMatchObject({ exitCode: 1, code: "CREDENTIAL_BOUNDARY" });
      expect(h.calls("orca-fixture", "terminal close")).toHaveLength(1);
    });
  }
  for (const [label, options] of [["nonzero exit", { exit: "1" }], ["missing exit timeout", { exit: null }], ["malformed exit", { exit: "garbage" }], ["invalid JSON", { invalidJson: true }], ["creation refused with handle", { refuse: true }], ["cleanup failure", { closeFails: true }]]) {
    it(`${label}: fails closed, closes terminal and attempts file cleanup`, async () => {
      const h = harness(options);
      await expect(collectObservations(input, h.deps)).rejects.toThrow();
      expect(h.calls("orca-fixture", "terminal close")).toHaveLength(1);
      expect(h.execute.mock.calls.some(([c, a]) => c === "docker" && a.includes("rm"))).toBe(true);
      if (options.exit === null) expect(h.deps.sleep).toHaveBeenCalledTimes(2);
    });
  }
  it("root-side scan-fs and scan-stdin stay docker exec root", async () => {
    const h = harness({ inside: { ...observer(), claudeCredential: { exists: true } } });
    const result = await collectObservations(input, h.deps);
    const scans = h.execute.mock.calls.filter(([c, a]) => c === "docker" && (a.includes("scan-fs") || a.includes("scan-stdin")));
    expect(scans).toHaveLength(4);
    for (const [, args] of scans) expect(args).toEqual(expect.arrayContaining(["--user", "root", input.container, "node", "/opt/sdlc-orca/keith-observe.mjs"]));
    expect(scans.filter(([, a]) => a.includes("scan-stdin")).every(([, a, stdin]) => a.includes("-i") && typeof stdin === "string")).toBe(true);
    expect(result.claudeCredential).toMatchObject({ outsideTmpfsClean: true, allProcessEnvsClean: true, imageLayersClean: true, inspectClean: true, logsClean: true });
  });
});
