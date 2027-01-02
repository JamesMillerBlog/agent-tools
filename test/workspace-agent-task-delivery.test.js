// @ts-check
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { afterAll, describe, expect, it } from "vitest";
import {
  ANTIGRAVITY_HEADLESS_SETTINGS,
  MAX_SPEC_BYTES,
  SPEC_CONTAINER_PATH,
  WorkspaceAgentError,
  harnessCommandFor,
  launchWorkspaceAgent,
  parseWorkspaceAgentArgs,
  readTaskSpec,
  validateTaskSpec,
} from "../src/lib/workspace-agent.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const CID = "a".repeat(64);
const RECIPE_OK = JSON.stringify({
  userData: { containerId: CID },
  connection: { projectRoot: "/work/agent-tools" },
});
const cleanups = [];

afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

describe("REQ-WTD-1: parseWorkspaceAgentArgs task-delivery flags", () => {
  it("REQ-WTD-1 accepts --spec-file and --spec-stdin and rejects invalid combinations", () => {
    const withFile = parseWorkspaceAgentArgs([
      "--ticket", "JAM-439",
      "--repo", "JamesMillerBlog/agent-tools",
      "--harness", "pi",
      "--spec-file", "/tmp/task.md",
    ]);
    expect(withFile.specFile).toBe("/tmp/task.md");
    expect(withFile.specStdin).toBe(false);

    const withEq = parseWorkspaceAgentArgs([
      "--ticket=JAM-439",
      "--repo=JamesMillerBlog/agent-tools",
      "--harness=antigravity",
      "--spec-file=/tmp/task.md",
    ]);
    expect(withEq.specFile).toBe("/tmp/task.md");
    expect(withEq.specStdin).toBe(false);

    const withStdin = parseWorkspaceAgentArgs([
      "--ticket", "JAM-439",
      "--repo", "JamesMillerBlog/agent-tools",
      "--harness", "pi",
      "--spec-stdin",
    ]);
    expect(withStdin.specStdin).toBe(true);
    expect(withStdin.specFile).toBeUndefined();

    expect(() =>
      parseWorkspaceAgentArgs([
        "--ticket", "JAM-439",
        "--repo", "JamesMillerBlog/agent-tools",
        "--harness", "pi",
        "--spec-file", "/tmp/task.md",
        "--spec-stdin",
      ]),
    ).toThrow(WorkspaceAgentError);

    expect(() =>
      parseWorkspaceAgentArgs([
        "--ticket", "JAM-439",
        "--repo", "JamesMillerBlog/agent-tools",
        "--harness", "pi",
        "--spec-stdin=yes",
      ]),
    ).toThrow(WorkspaceAgentError);

    expect(() =>
      parseWorkspaceAgentArgs([
        "--ticket", "JAM-439",
        "--repo", "JamesMillerBlog/agent-tools",
        "--harness", "pi",
        "--spec-file", "",
      ]),
    ).toThrow(WorkspaceAgentError);

    expect(() =>
      parseWorkspaceAgentArgs([
        "--ticket", "JAM-439",
        "--repo", "JamesMillerBlog/agent-tools",
        "--harness", "claude",
        "--spec-stdin",
      ]),
    ).toThrow(/claude|JAM-432/i);
  });
});

describe("REQ-WTD-2: spec validation, size cap, and safe reading", () => {
  it("REQ-WTD-2 enforces MAX_SPEC_BYTES, rejects empty/NUL/symlinks/non-regular files, and bounds stdin", async () => {
    expect(MAX_SPEC_BYTES).toBe(262144);
    expect(SPEC_CONTAINER_PATH).toBe("/run/sdlc/task-spec.md");

    expect(validateTaskSpec("Implement JAM-439")).toBeInstanceOf(Buffer);
    expect(() => validateTaskSpec("")).toThrow(WorkspaceAgentError);
    expect(() => validateTaskSpec("   \n\t  ")).toThrow(WorkspaceAgentError);
    expect(() => validateTaskSpec(Buffer.from("abc\0def"))).toThrow(WorkspaceAgentError);
    expect(() => validateTaskSpec("x".repeat(MAX_SPEC_BYTES + 1))).toThrow(WorkspaceAgentError);
    expect(validateTaskSpec("x".repeat(MAX_SPEC_BYTES)).length).toBe(MAX_SPEC_BYTES);

    const dir = mkdtempSync(join(tmpdir(), "jam439-spec-"));
    cleanups.push(dir);
    const regular = join(dir, "task.md");
    const link = join(dir, "link.md");
    const sub = join(dir, "subdir");
    writeFileSync(regular, "Do the work\n");
    symlinkSync(regular, link);
    mkdirSync(sub);

    expect((await readTaskSpec({ specFile: regular }))?.toString("utf8")).toBe("Do the work\n");
    expect(await readTaskSpec({})).toBeNull();
    await expect(readTaskSpec({ specFile: link })).rejects.toThrow(WorkspaceAgentError);
    await expect(readTaskSpec({ specFile: sub })).rejects.toThrow(WorkspaceAgentError);

    const goodStdin = Readable.from(["Task from stdin\n"]);
    expect((await readTaskSpec({ specStdin: true }, { stdin: goodStdin }))?.toString("utf8")).toBe(
      "Task from stdin\n",
    );

    const bigStdin = Readable.from([Buffer.alloc(MAX_SPEC_BYTES + 1, 0x61)]);
    await expect(readTaskSpec({ specStdin: true }, { stdin: bigStdin })).rejects.toThrow(
      WorkspaceAgentError,
    );
  });
});

describe("REQ-WTD-3: per-harness command construction with specPath", () => {
  it("REQ-WTD-3 appends harness-specific flags for pi and antigravity and restricts specPath to /run/sdlc", () => {
    expect(harnessCommandFor({ harness: "pi", model: "opencode/glm-5.3" })).toEqual([
      "pi", "--model", "opencode/glm-5.3",
    ]);
    expect(
      harnessCommandFor({
        harness: "pi",
        model: "opencode/glm-5.3",
        specPath: SPEC_CONTAINER_PATH,
      }),
    ).toEqual(["pi", "--model", "opencode/glm-5.3", "-p", `@${SPEC_CONTAINER_PATH}`]);
    expect(
      harnessCommandFor({
        harness: "antigravity",
        model: "gemini-helium",
        specPath: SPEC_CONTAINER_PATH,
      }),
    ).toEqual([
      "agy",
      "--model",
      "Gemini Helium (Medium)",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--settings",
      ANTIGRAVITY_HEADLESS_SETTINGS,
    ]);

    expect(() =>
      harnessCommandFor({
        harness: "pi",
        model: "opencode/glm-5.3",
        specPath: "/tmp/evil.md",
      }),
    ).toThrow(WorkspaceAgentError);
    expect(() =>
      harnessCommandFor({
        harness: "pi",
        model: "opencode/glm-5.3",
        specPath: "/run/sdlc/../etc/passwd",
      }),
    ).toThrow(WorkspaceAgentError);
    expect(() =>
      harnessCommandFor({
        harness: "claude",
        model: "claude-sonnet-5-5",
        specPath: SPEC_CONTAINER_PATH,
      }),
    ).toThrow(/claude|JAM-432/i);
  });
});

describe("REQ-WTD-4: launchWorkspaceAgent delivers spec and always cleans up", () => {
  it("REQ-WTD-4 delivers spec bytes via deliverSpec before runHarness, never leaks content in env/argv, and destroys on failure", async () => {
    const events = [];
    const secretMarker = "UNIQUE_SPEC_BODY_MARKER_439";
    const opts = {
      ticket: "JAM-439",
      repo: "JamesMillerBlog/agent-tools",
      harness: "pi",
      model: "opencode/glm-5.3",
      spec: Buffer.from(secretMarker, "utf8"),
    };

    const res = await launchWorkspaceAgent(opts, {
      runRecipe: async (args) => {
        events.push(["recipe", args[0]]);
        return { exitCode: 0, stdout: args[0] === "create" ? RECIPE_OK : "{}" };
      },
      deliverSpec: async ({ containerId, specPath, bytes }) => {
        events.push(["deliver", containerId, specPath, bytes.toString("utf8")]);
      },
      runHarness: async ({ argv, env }) => {
        events.push(["harness", argv, env]);
        expect(argv.join(" ")).not.toContain(secretMarker);
        expect(JSON.stringify(env)).not.toContain(secretMarker);
        expect(argv).toContain(`@${SPEC_CONTAINER_PATH}`);
        return { exitCode: 0 };
      },
    });
    expect(res.exitCode).toBe(0);
    expect(events.map((e) => e[0])).toEqual(["recipe", "deliver", "harness", "recipe"]);
    expect(events[1]).toEqual(["deliver", CID, SPEC_CONTAINER_PATH, secretMarker]);

    const failEvents = [];
    await expect(
      launchWorkspaceAgent(opts, {
        runRecipe: async (args) => {
          failEvents.push(args[0]);
          return { exitCode: 0, stdout: args[0] === "create" ? RECIPE_OK : "{}" };
        },
        deliverSpec: async () => {
          throw new WorkspaceAgentError("delivery failed", 1);
        },
        runHarness: async () => {
          failEvents.push("harness-should-not-run");
          return { exitCode: 0 };
        },
      }),
    ).rejects.toThrow(/delivery failed/i);
    expect(failEvents).toEqual(["create", "destroy"]);
  });
});

describe("REQ-WTD-5: bin/workspace-agent.mjs static safety", () => {
  it("REQ-WTD-5 writes spec via docker exec -i stdin to /run/sdlc tmpfs with no host mounts or secret forwarding", () => {
    const src = readFileSync(join(REPO_ROOT, "bin/workspace-agent.mjs"), "utf8");
    expect(src).toMatch(/exec[\s\S]*-i/);
    expect(src).toContain("tmpfs");
    expect(src).toMatch(/chmod\s+400/);
    expect(src).not.toContain("spawnSync");
    expect(src).not.toContain("--mount");
    expect(src).not.toMatch(/GH_TOKEN|GITHUB_TOKEN/);
  });
});
