import { describe, expect, it } from "vitest";
import { supervise, exitCodeFor } from "../bin/computer-bridge-supervise.mjs";
import { profileFor } from "../bin/lib/keith-computer.mjs";

const ID = { "sdlc-computer": "sdlc-id", "keith-computer": "keith-id" };

// Fake world: bridges[name] = health text | undefined (dead) ; running[name] = bool.
function world({ bridges = {}, running = {}, envs, startFails = false, foreign = {} } = {}) {
  const w = {
    bridges: { ...bridges },
    running: { "sdlc-computer": true, "keith-computer": true, ...running },
    envs: envs ?? ["sdlc-computer", "keith-computer"],
    starts: [],
    logs: [],
  };
  const byPort = (url) => {
    for (const n of Object.keys(ID)) {
      if (url.includes(`:${profileFor(n).controlPort}/`)) return n;
    }
  };
  w.deps = {
    profile: (n) => profileFor(n, "/cfg"),
    readState: async (p) => ({ id: ID[p.name] }),
    containerRunning: async (p) => w.running[p.name],
    fetchHealth: async (url) => {
      const n = byPort(url);
      if (foreign[n]) return "other-service";
      if (w.bridges[n] === undefined) throw new Error("ECONNREFUSED");
      return w.bridges[n];
    },
    startBridge: async (state, p) => {
      w.starts.push(p.name);
      if (startFails) throw new Error("Computer bridge failed to start");
      w.bridges[p.name] = state.id;
    },
    listEnvironments: async () => w.envs,
    log: (line) => w.logs.push(line),
  };
  return w;
}

describe("computer bridge supervisor", () => {
  it("healthy bridges are a no-op", async () => {
    const w = world({ bridges: { "sdlc-computer": "sdlc-id", "keith-computer": "keith-id" } });
    const r = await supervise(w.deps);
    expect(w.starts).toEqual([]);
    expect(r.map((x) => x.action)).toEqual(["healthy", "healthy"]);
    expect(exitCodeFor(r)).toBe(0);
  });

  it("restarts only the dead bridge and rechecks pairing", async () => {
    const w = world({ bridges: { "sdlc-computer": "sdlc-id" } });
    const r = await supervise(w.deps);
    expect(w.starts).toEqual(["keith-computer"]);
    expect(r.find((x) => x.name === "keith-computer")).toMatchObject({ action: "restarted", paired: true });
    expect(exitCodeFor(r)).toBe(0);
    expect(w.logs.filter((l) => l.includes("restarted"))).toHaveLength(1);
  });

  it("refuses when the port is owned by another service", async () => {
    const w = world({ bridges: { "sdlc-computer": "sdlc-id" }, foreign: { "keith-computer": true } });
    const r = await supervise(w.deps);
    expect(w.starts).toEqual([]);
    expect(r.find((x) => x.name === "keith-computer").action).toBe("refused");
    expect(exitCodeFor(r)).toBe(1);
  });

  it("skips a computer whose container is stopped", async () => {
    const w = world({ bridges: { "sdlc-computer": "sdlc-id" }, running: { "keith-computer": false } });
    const r = await supervise(w.deps);
    expect(w.starts).toEqual([]);
    expect(r.find((x) => x.name === "keith-computer").action).toBe("skipped");
    expect(exitCodeFor(r)).toBe(0);
  });

  it("skips a computer with no state file", async () => {
    const w = world({ bridges: { "sdlc-computer": "sdlc-id" } });
    const base = w.deps.readState;
    w.deps.readState = async (p) => (p.name === "keith-computer" ? null : base(p));
    const r = await supervise(w.deps);
    expect(r.find((x) => x.name === "keith-computer").action).toBe("skipped");
    expect(w.starts).toEqual([]);
  });

  it("reports failure when restart fails", async () => {
    const w = world({ startFails: true });
    const r = await supervise(w.deps);
    expect(r.map((x) => x.action)).toEqual(["failed", "failed"]);
    expect(exitCodeFor(r)).toBe(1);
    expect(w.logs.some((l) => l.includes("failed"))).toBe(true);
  });

  it("fails when the restarted computer is not listed as paired", async () => {
    const w = world({ envs: ["sdlc-computer"] });
    const r = await supervise(w.deps);
    expect(r.find((x) => x.name === "keith-computer")).toMatchObject({ action: "failed", paired: false });
    expect(exitCodeFor(r)).toBe(1);
  });

  it("is idempotent: second run after healing does nothing", async () => {
    const w = world();
    await supervise(w.deps);
    expect(w.starts).toEqual(["sdlc-computer", "keith-computer"]);
    const r = await supervise(w.deps);
    expect(w.starts).toHaveLength(2);
    expect(r.map((x) => x.action)).toEqual(["healthy", "healthy"]);
    expect(exitCodeFor(r)).toBe(0);
  });

  it("one failure does not stop the other computer", async () => {
    const w = world({ foreign: { "sdlc-computer": true } });
    const r = await supervise(w.deps);
    expect(r.map((x) => x.action)).toEqual(["refused", "restarted"]);
  });
});

describe("startBridge injection (existing restart path)", () => {
  it("spawns only the bridge for the given profile; no docker, refuses foreign port", async () => {
    const { startBridge } = await import("../bin/container-computer.mjs");
    const p = profileFor("keith-computer", "/cfg");
    const spawned = [];
    let alive = false;
    const deps = {
      fetch: async () => {
        if (!alive) throw new Error("ECONNREFUSED");
        return { text: async () => "keith-id" };
      },
      spawn: (cmd, args) => {
        spawned.push([cmd, args]);
        alive = true;
        return { unref() {} };
      },
      sleep: async () => {},
    };
    await startBridge({ id: "keith-id" }, p, deps);
    expect(spawned).toHaveLength(1);
    expect(spawned[0][1].at(-1)).toBe("keith-computer");
    expect(spawned[0][0]).not.toBe("docker");
    await expect(
      startBridge({ id: "keith-id" }, p, {
        ...deps,
        fetch: async () => ({ text: async () => "other" }),
      }),
    ).rejects.toThrow("belongs to another service");
    expect(spawned).toHaveLength(1);
  });
});
