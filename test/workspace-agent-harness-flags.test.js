// @ts-check
import { spawn } from "node:child_process";
import {
  chmodSync,
  constants as fsConstants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it, vi } from "vitest";
import * as wsMod from "../src/lib/workspace-agent.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const CID = "b".repeat(64);
const PROJECT_ROOT = "/work/agent-tools";
const RECIPE_OK = JSON.stringify({
  userData: { containerId: CID },
  connection: { projectRoot: PROJECT_ROOT },
});

const cleanups = [];
afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

/**
 * Create a stub sdlc script and a stub docker wrapper (backed by Node) in a temp dir.
 * @param {string} dir
 * @param {string} logFile
 * @param {{ blockOnDeliveryReadyFile?: string }} [opts]
 */
function createStubBinaries(dir, logFile, { blockOnDeliveryReadyFile } = {}) {
  const stubSdlc = join(dir, "stub-sdlc.mjs");
  const stubDockerImpl = join(dir, "stub-docker.mjs");
  const stubDocker = join(dir, "stub-docker.sh");

  writeFileSync(
    stubSdlc,
    [
      'import { appendFileSync } from "node:fs";',
      `appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ kind: "sdlc", argv: process.argv.slice(2), instance: process.env.ORCA_VM_INSTANCE_ID }) + "\\n");`,
      'if (process.argv[2] === "recipe" && process.argv[3] === "create") {',
      `  process.stdout.write(${JSON.stringify(RECIPE_OK + "\n")});`,
      "} else {",
      '  process.stdout.write("{}\\n");',
      "}",
    ].join("\n"),
  );

  writeFileSync(
    stubDockerImpl,
    [
      'import { appendFileSync, writeFileSync } from "node:fs";',
      "const args = process.argv.slice(2);",
      'const isDelivery = args.includes("sh") && args.includes("-c");',
      "const chunks = [];",
      "if (!process.stdin.isTTY) {",
      "  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));",
      "}",
      'const stdinText = Buffer.concat(chunks).toString("utf8");',
      `appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ kind: "docker", isDelivery, args, stdinText }) + "\\n");`,
      ...(blockOnDeliveryReadyFile
        ? [
            "if (isDelivery) {",
            `  writeFileSync(${JSON.stringify(blockOnDeliveryReadyFile)}, "ready");`,
            '  process.on("SIGINT", () => process.exit(130));',
            '  process.on("SIGTERM", () => process.exit(143));',
            "  setInterval(() => {}, 1000);",
            "}",
          ]
        : []),
    ].join("\n"),
  );

  writeFileSync(
    stubDocker,
    [
      "#!/bin/sh",
      `exec ${JSON.stringify(process.execPath)} ${JSON.stringify(stubDockerImpl)} "$@"`,
    ].join("\n") + "\n",
  );
  chmodSync(stubDocker, 0o755);

  return { stubSdlc, stubDocker };
}

describe("REQ-WHF-1: antigravity harness uses agy 1.6.4 stream-json stdin delivery", () => {
  it("REQ-WHF-1 emits stream-json flags (no --prompt-file), formats single-line NDJSON, and pipes spec via docker exec -i stdin", async () => {
    const {
      ANTIGRAVITY_HEADLESS_SETTINGS,
      SPEC_CONTAINER_PATH,
      WorkspaceAgentError,
      harnessCommandFor,
      launchWorkspaceAgent,
    } = wsMod;
    const formatAntigravityStreamInput = /** @type {any} */ (wsMod).formatAntigravityStreamInput;
    expect(typeof formatAntigravityStreamInput).toBe("function");

    // No-spec command maps to agy 1.6.4 medium variant with no --effort
    expect(harnessCommandFor({ harness: "antigravity", model: "gemini-helium" })).toEqual([
      "agy",
      "--model",
      "Gemini Helium (Medium)",
    ]);

    // With specPath: agy 1.6.4 supported stream-json headless stdin mode (never --prompt-file)
    for (const [model, cliModel] of [
      ["gemini-helium", "Gemini Helium (Medium)"],
      ["gemini-neon", "Gemini Neon (Medium)"],
    ]) {
      const cmd = harnessCommandFor({
        harness: "antigravity",
        model,
        specPath: SPEC_CONTAINER_PATH,
      });
      expect(cmd).toEqual([
        "agy",
        "--model",
        cliModel,
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--settings",
        ANTIGRAVITY_HEADLESS_SETTINGS,
      ]);
      expect(cmd).not.toContain("--prompt-file");
    }

    // Still rejects invalid specPath values
    expect(() =>
      harnessCommandFor({
        harness: "antigravity",
        model: "gemini-helium",
        specPath: "/tmp/outside.md",
      }),
    ).toThrow(WorkspaceAgentError);

    // NDJSON formatter encodes multiline spec into one newline-terminated user event
    const multilineSpec = "Line one: JAM-440\nLine two: \"quoted\" & marker\n";
    const ndjsonBuf = formatAntigravityStreamInput(Buffer.from(multilineSpec, "utf8"));
    expect(Buffer.isBuffer(ndjsonBuf)).toBe(true);
    const ndjsonStr = ndjsonBuf.toString("utf8");
    expect(ndjsonStr.endsWith("\n")).toBe(true);
    const lines = ndjsonStr.slice(0, -1).split("\n");
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toEqual({
      event: "user",
      message: { content: multilineSpec },
    });

    // launchWorkspaceAgent forwards stdinInput for antigravity while keeping spec out of argv/env
    const marker = "AGY_STREAM_SPEC_MARKER_440";
    /** @type {any} */
    let capturedHarness = null;
    await launchWorkspaceAgent(
      {
        ticket: "JAM-440",
        repo: "JamesMillerBlog/agent-tools",
        harness: "antigravity",
        model: "gemini-helium",
        spec: Buffer.from(marker, "utf8"),
      },
      {
        runRecipe: async (args) => ({
          exitCode: 0,
          stdout: args[0] === "create" ? RECIPE_OK : "{}",
        }),
        deliverSpec: async () => {},
        runHarness: async (ctx) => {
          capturedHarness = ctx;
          return { exitCode: 0 };
        },
      },
    );
    expect(capturedHarness).toBeTruthy();
    expect(capturedHarness.argv).toEqual([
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
    expect(capturedHarness.argv.join(" ")).not.toContain(marker);
    expect(JSON.stringify(capturedHarness.env)).not.toContain(marker);
    expect(Buffer.isBuffer(capturedHarness.stdinInput)).toBe(true);
    expect(JSON.parse(capturedHarness.stdinInput.toString("utf8").trim())).toEqual({
      event: "user",
      message: { content: marker },
    });

    // CLI end-to-end with stubbed sdlc & docker: passes -i and pipes NDJSON stdin
    const dir = mkdtempSync(join(tmpdir(), "whf-agy-"));
    cleanups.push(dir);
    const specFile = join(dir, "task.md");
    const logFile = join(dir, "calls.log");
    writeFileSync(specFile, `${marker}\nSecond line\n`);
    const { stubSdlc, stubDocker } = createStubBinaries(dir, logFile);

    const { runCli } = await import("../bin/workspace-agent.mjs");
    const code = await runCli(
      [
        "--ticket", "JAM-440",
        "--repo", "JamesMillerBlog/agent-tools",
        "--harness", "antigravity",
        "--model", "gemini-helium",
        "--spec-file", specFile,
      ],
      { sdlcPath: stubSdlc, dockerBin: stubDocker, stderr: { write: () => {} } },
    );
    expect(code).toBe(0);

    const entries = readFileSync(logFile, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    const harnessDocker = entries.find((e) => e.kind === "docker" && !e.isDelivery);
    expect(harnessDocker, "missing antigravity harness docker exec").toBeTruthy();
    expect(harnessDocker.args.slice(0, 7)).toEqual([
      "exec",
      "-i",
      "--user",
      "agent",
      "--workdir",
      PROJECT_ROOT,
      CID,
    ]);
    expect(harnessDocker.args.slice(7)).toEqual([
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
    expect(harnessDocker.args.join(" ")).not.toContain(marker);
    expect(JSON.parse(harnessDocker.stdinText.trim())).toEqual({
      event: "user",
      message: { content: `${marker}\nSecond line\n` },
    });
  });
});

describe("REQ-WHF-2: pi harness uses pi 0.78.0 supported -p @file input", () => {
  it("REQ-WHF-2 emits -p @/run/sdlc/task-spec.md (no --spec-file), keeps spec out of argv/env, and executes cleanly via CLI", async () => {
    const {
      ANTIGRAVITY_HEADLESS_SETTINGS,
      SPEC_CONTAINER_PATH,
      WorkspaceAgentError,
      harnessCommandFor,
      launchWorkspaceAgent,
    } = wsMod;

    // No-spec command stays unchanged
    expect(harnessCommandFor({ harness: "pi", model: "opencode/glm-5.3" })).toEqual([
      "pi",
      "--model",
      "opencode/glm-5.3",
    ]);

    // With specPath: pi 0.78.0 supported print mode + @file input (never --spec-file)
    const cmd = harnessCommandFor({
      harness: "pi",
      model: "opencode/glm-5.3",
      specPath: SPEC_CONTAINER_PATH,
    });
    expect(cmd).toEqual([
      "pi",
      "--model",
      "opencode/glm-5.3",
      "-p",
      `@${SPEC_CONTAINER_PATH}`,
    ]);
    expect(cmd).not.toContain("--spec-file");

    // Still rejects invalid specPath values
    for (const badPath of ["/tmp/evil.md", "/run/sdlc/..", "/run/sdlc/.", "/run/sdlc/../etc/passwd"]) {
      expect(() =>
        harnessCommandFor({
          harness: "pi",
          model: "opencode/glm-5.3",
          specPath: badPath,
        }),
      ).toThrow(WorkspaceAgentError);
    }

    // launchWorkspaceAgent passes -p @/run/sdlc/task-spec.md and undefined stdinInput for pi
    const marker = "PI_AT_FILE_MARKER_440";
    /** @type {any} */
    let capturedHarness = null;
    await launchWorkspaceAgent(
      {
        ticket: "JAM-440",
        repo: "JamesMillerBlog/agent-tools",
        harness: "pi",
        model: "opencode/glm-5.3",
        spec: Buffer.from(marker, "utf8"),
      },
      {
        runRecipe: async (args) => ({
          exitCode: 0,
          stdout: args[0] === "create" ? RECIPE_OK : "{}",
        }),
        deliverSpec: async () => {},
        runHarness: async (ctx) => {
          capturedHarness = ctx;
          return { exitCode: 0 };
        },
      },
    );
    expect(capturedHarness.argv).toEqual([
      "pi",
      "--model",
      "opencode/glm-5.3",
      "--thinking",
      "medium",
      "-p",
      `@${SPEC_CONTAINER_PATH}`,
    ]);
    expect(capturedHarness.stdinInput).toBeUndefined();
    expect(capturedHarness.argv.join(" ")).not.toContain(marker);
    expect(JSON.stringify(capturedHarness.env)).not.toContain(marker);

    // CLI end-to-end with stubbed sdlc & docker
    const dir = mkdtempSync(join(tmpdir(), "whf-pi-"));
    cleanups.push(dir);
    const specFile = join(dir, "task.md");
    const logFile = join(dir, "calls.log");
    writeFileSync(specFile, `${marker}\n`);
    const { stubSdlc, stubDocker } = createStubBinaries(dir, logFile);

    const { runCli } = await import("../bin/workspace-agent.mjs");
    const code = await runCli(
      [
        "--ticket", "JAM-440",
        "--repo", "JamesMillerBlog/agent-tools",
        "--harness", "pi",
        "--spec-file", specFile,
      ],
      { sdlcPath: stubSdlc, dockerBin: stubDocker, stderr: { write: () => {} } },
    );
    expect(code).toBe(0);

    const entries = readFileSync(logFile, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    const deliveryDocker = entries.find((e) => e.kind === "docker" && e.isDelivery);
    const harnessDocker = entries.find((e) => e.kind === "docker" && !e.isDelivery);
    expect(deliveryDocker?.stdinText).toBe(`${marker}\n`);
    expect(harnessDocker?.args).toEqual([
      "exec",
      "--user",
      "agent",
      "--workdir",
      PROJECT_ROOT,
      CID,
      "pi",
      "--model",
      "opencode/glm-5.3",
      "--thinking",
      "medium",
      "-p",
      `@${SPEC_CONTAINER_PATH}`,
    ]);
  });
});

describe("REQ-WHF-3: signal forwarding during spec delivery destroys container", () => {
  it("REQ-WHF-3 forwards SIGINT and SIGTERM to the blocked deliverSpec child, skips harness, and runs recipe destroy", async () => {
    const cliUrl = pathToFileURL(join(REPO_ROOT, "bin/workspace-agent.mjs")).href;

    for (const [sig, expectedCode] of /** @type {const} */ ([
      ["SIGINT", 130],
      ["SIGTERM", 143],
    ])) {
      const dir = mkdtempSync(join(tmpdir(), `whf-sig-${sig.toLowerCase()}-`));
      cleanups.push(dir);
      const specFile = join(dir, "task.md");
      const logFile = join(dir, "calls.log");
      const readyFile = join(dir, "delivery-ready");
      writeFileSync(specFile, "Blocked delivery signal test\n");

      const { stubSdlc, stubDocker } = createStubBinaries(dir, logFile, {
        blockOnDeliveryReadyFile: readyFile,
      });

      const runnerScript = [
        `import { runCli } from ${JSON.stringify(cliUrl)};`,
        "const code = await runCli(",
        `  ["--ticket", "JAM-440", "--repo", "JamesMillerBlog/agent-tools", "--harness", "pi", "--spec-file", ${JSON.stringify(specFile)}],`,
        `  { sdlcPath: ${JSON.stringify(stubSdlc)}, dockerBin: ${JSON.stringify(stubDocker)} },`,
        ");",
        "process.exit(code);",
      ].join("\n");

      const child = spawn(process.execPath, ["--input-type=module", "-e", runnerScript], {
        cwd: REPO_ROOT,
        stdio: ["ignore", "pipe", "pipe"],
      });

      let exitResult;
      try {
        const deadline = Date.now() + 4000;
        while (!existsSync(readyFile) && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 40));
        }
        expect(existsSync(readyFile), `${sig}: delivery child never became ready`).toBe(true);

        child.kill(sig);
        exitResult = await new Promise((res, rej) => {
          const timer = setTimeout(() => {
            try {
              child.kill("SIGKILL");
            } catch {
              // ignore
            }
            rej(new Error(`${sig}: launcher hung during blocked spec delivery`));
          }, 4000);
          child.on("close", (code, signal) => {
            clearTimeout(timer);
            res({ code, signal });
          });
        });
      } finally {
        if (child.exitCode === null && child.signalCode === null) {
          try {
            child.kill("SIGKILL");
          } catch {
            // ignore
          }
        }
      }

      expect(exitResult.code).toBe(expectedCode);

      const entries = readFileSync(logFile, "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l));
      const createCall = entries.find(
        (e) => e.kind === "sdlc" && e.argv[0] === "recipe" && e.argv[1] === "create",
      );
      const deliveryCall = entries.find((e) => e.kind === "docker" && e.isDelivery);
      const harnessCall = entries.find((e) => e.kind === "docker" && !e.isDelivery);
      const destroyCall = entries.find(
        (e) => e.kind === "sdlc" && e.argv[0] === "recipe" && e.argv[1] === "destroy",
      );

      expect(createCall, `${sig}: missing recipe create`).toBeTruthy();
      expect(deliveryCall, `${sig}: missing delivery docker exec`).toBeTruthy();
      expect(harnessCall, `${sig}: harness must not run after delivery interrupt`).toBeUndefined();
      expect(destroyCall, `${sig}: missing recipe destroy after delivery interrupt`).toBeTruthy();
      expect(destroyCall.argv).toEqual(["recipe", "destroy", "mac-docker", "--json"]);
      expect(destroyCall.instance).toBe(createCall.instance);
    }
  }, 20_000);
});

describe("REQ-WHF-4: single-descriptor O_NOFOLLOW + fstat spec reading (CWE-367)", () => {
  it("REQ-WHF-4 opens spec once with O_NOFOLLOW, validates fstat on that handle, reads via handle, and always closes in finally", async () => {
    const { MAX_SPEC_BYTES, WorkspaceAgentError, readTaskSpec } = wsMod;

    // 1. Injected openFn proves single open with O_NOFOLLOW + fstat + handle read + close
    const closeOk = vi.fn(async () => {});
    const statOk = vi.fn(async () => ({ isFile: () => true, size: 12 }));
    const data = Buffer.from("Handle spec\n", "utf8");
    let readOffset = 0;
    const readOk = vi.fn(async (buf, offset, length) => {
      const remaining = data.length - readOffset;
      if (remaining <= 0) return { bytesRead: 0, buffer: buf };
      const n = Math.min(length, remaining);
      data.copy(buf, offset, readOffset, readOffset + n);
      readOffset += n;
      return { bytesRead: n, buffer: buf };
    });
    const openOk = vi.fn(async () => ({
      stat: statOk,
      read: readOk,
      readFile: async () => data,
      close: closeOk,
    }));

    const out = await readTaskSpec({ specFile: "/virtual/task.md" }, /** @type {any} */ ({ openFn: openOk }));
    expect(out?.toString("utf8")).toBe("Handle spec\n");
    expect(openOk).toHaveBeenCalledTimes(1);
    const passedFlags = openOk.mock.calls[0][1];
    expect(typeof passedFlags).toBe("number");
    expect((passedFlags & fsConstants.O_NOFOLLOW) !== 0).toBe(true);
    expect(statOk).toHaveBeenCalledTimes(1);
    expect(closeOk).toHaveBeenCalledTimes(1);

    // 2. Handle is closed in finally when fstat reports non-regular file or oversized file
    for (const badStat of [
      { isFile: () => false, size: 10 },
      { isFile: () => true, size: MAX_SPEC_BYTES + 1 },
    ]) {
      const closeBad = vi.fn(async () => {});
      const openBad = vi.fn(async () => ({
        stat: async () => badStat,
        read: vi.fn(),
        readFile: vi.fn(),
        close: closeBad,
      }));
      await expect(
        readTaskSpec({ specFile: "/virtual/bad.md" }, /** @type {any} */ ({ openFn: openBad })),
      ).rejects.toThrow(WorkspaceAgentError);
      expect(closeBad).toHaveBeenCalledTimes(1);
    }

    // 3. ELOOP from O_NOFOLLOW maps to WorkspaceAgentError (exitCode 2)
    const openEloop = vi.fn(async () => {
      const err = Object.assign(new Error("ELOOP"), { code: "ELOOP" });
      throw err;
    });
    await expect(
      readTaskSpec({ specFile: "/virtual/symlink.md" }, /** @type {any} */ ({ openFn: openEloop })),
    ).rejects.toThrow(WorkspaceAgentError);

    // 4. Real filesystem checks: regular file passes, symlink and directory fail closed
    const dir = mkdtempSync(join(tmpdir(), "whf-nofollow-"));
    cleanups.push(dir);
    const regular = join(dir, "task.md");
    const link = join(dir, "link.md");
    const subdir = join(dir, "subdir");
    writeFileSync(regular, "Real regular spec\n");
    symlinkSync(regular, link);
    mkdirSync(subdir);

    expect((await readTaskSpec({ specFile: regular }))?.toString("utf8")).toBe("Real regular spec\n");
    await expect(readTaskSpec({ specFile: link })).rejects.toThrow(WorkspaceAgentError);
    await expect(readTaskSpec({ specFile: subdir })).rejects.toThrow(WorkspaceAgentError);

    // 5. Static check: src/lib/workspace-agent.js uses O_NOFOLLOW open handle, not lstat+readFile
    const libSrc = readFileSync(join(REPO_ROOT, "src/lib/workspace-agent.js"), "utf8");
    expect(libSrc).toContain("O_NOFOLLOW");
    expect(libSrc).not.toMatch(/\blstat\s*\(/);
  });
});

describe("REQ-WHF-5: clean removal of unsupported harness flags and preserved safety invariants", () => {
  it("REQ-WHF-5 removes --prompt-file and pi --spec-file from library and task-delivery test while preserving launcher safety", () => {
    const libSrc = readFileSync(join(REPO_ROOT, "src/lib/workspace-agent.js"), "utf8");
    const cliSrc = readFileSync(join(REPO_ROOT, "bin/workspace-agent.mjs"), "utf8");
    const wtdTestSrc = readFileSync(
      join(REPO_ROOT, "test/workspace-agent-task-delivery.test.js"),
      "utf8",
    );

    expect(libSrc).not.toContain("--prompt-file");
    expect(libSrc).not.toMatch(/specFlag\s*:\s*["']--spec-file["']/);
    expect(wtdTestSrc).not.toContain("--prompt-file");
    expect(wtdTestSrc).not.toContain('"--model", "opencode/glm-5.3", "--spec-file"');

    // Safety invariants preserved in bin/workspace-agent.mjs
    expect(cliSrc).toMatch(/exec[\s\S]*-i/);
    expect(cliSrc).toContain("tmpfs");
    expect(cliSrc).toMatch(/chmod\s+400/);
    expect(cliSrc).not.toMatch(/\bspawnSync\s*\(/);
    expect(cliSrc).not.toContain("--mount");
    expect(cliSrc).not.toMatch(/GH_TOKEN|GITHUB_TOKEN/);

    // Claude harness still fails closed until JAM-432
    expect(() =>
      wsMod.harnessCommandFor({
        harness: "claude",
        model: "claude-sonnet-5-5",
        specPath: wsMod.SPEC_CONTAINER_PATH,
      }),
    ).toThrow(/claude|JAM-432/i);
  });
});
