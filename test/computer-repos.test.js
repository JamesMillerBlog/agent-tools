import { describe, expect, it, vi } from "vitest";
import { completeComputerCreate } from "../bin/lib/computer-repos.mjs";

const paths = ["/work/agent-tools", "/work/blog"];
function fixture(paired = false) {
  const state = { paired };
  const repos = new Map();
  const pair = vi.fn(async () => { state.paired = true; });
  const execute = vi.fn(async (command, args) => {
    if (command === "docker") return "";
    expect(command).toBe("test-orca");
    expect(args.slice(2, 4)).toEqual(["--environment", "sdlc-computer"]);
    if (args[1] === "add") {
      const path = args[args.indexOf("--path") + 1];
      repos.set(path, { id: path, path });
      return JSON.stringify({ ok: true, result: { repo: repos.get(path) } });
    }
    expect(args[1]).toBe("list");
    return JSON.stringify({ ok: true, result: { repos: [...repos.values()] } });
  });
  const run = () => completeComputerCreate({
    state, pair, execute, cli: "test-orca", name: "sdlc-computer", container: "owned-computer",
  });
  return { state, repos, pair, execute, run };
}

describe("create repo registration postcondition", () => {
  it.each([false, true])("registers both repos with pre-existing paired=%s", async (paired) => {
    const f = fixture(paired);
    await f.run();
    expect(f.pair).toHaveBeenCalledTimes(paired ? 0 : 1);
    expect([...f.repos.keys()]).toEqual(paths);
    expect(f.execute.mock.calls[0][0]).toBe("docker");
    expect(f.execute.mock.calls.at(-1)[1]).toEqual([
      "repo", "list", "--environment", "sdlc-computer", "--json",
    ]);
  });
  it("recreates the registry after remote destruction even if paired state survives", async () => {
    const f = fixture();
    await f.run();
    // Model a recreated remote registry while the host still remembers pairing.
    f.repos.clear();
    expect(f.state.paired).toBe(true);
    await f.run();
    await f.run();
    expect(f.pair).toHaveBeenCalledOnce();
    expect([...f.repos.keys()]).toEqual(paths);
    expect(f.repos.size).toBe(2);
  });
  it.each([{ repos: [] }, { repos: [{ path: paths[0] }] }])("refuses successful but incomplete readback %j", async ({ repos }) => {
    const f = fixture(true);
    const original = f.execute.getMockImplementation();
    f.execute.mockImplementation(async (command, args) => args[1] === "list"
      ? JSON.stringify({ ok: true, result: { repos } }) : original(command, args));
    await expect(f.run()).rejects.toThrow("missing required repos");
  });
  it.each([
    { ok: false },
    { ok: true },
    { ok: true, result: { repos: {} } },
  ])("refuses malformed or failed listing %j", async (response) => {
    const f = fixture(true);
    const original = f.execute.getMockImplementation();
    f.execute.mockImplementation(async (command, args) => args[1] === "list"
      ? JSON.stringify(response) : original(command, args));
    await expect(f.run()).rejects.toThrow("registration readback refused");
  });
  it("does not report success after clone failure", async () => {
    const f = fixture(true);
    f.execute.mockRejectedValueOnce(new Error("clone failed"));
    await expect(f.run()).rejects.toThrow("clone failed");
    expect(f.execute).toHaveBeenCalledOnce();
  });
  it("refuses failed registration before readback", async () => {
    const f = fixture(true);
    f.execute.mockResolvedValueOnce("").mockResolvedValueOnce(JSON.stringify({ ok: false }));
    await expect(f.run()).rejects.toThrow("Remote repo registration refused");
    expect(f.execute).toHaveBeenCalledTimes(2);
  });
});
