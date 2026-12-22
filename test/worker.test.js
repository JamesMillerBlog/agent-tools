import { afterEach, expect, it, vi } from "vitest";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  PI_WRAPPER,
  appendRun,
  run,
  streamDocker,
} from "../src/commands/worker.js";
import { runCli } from "../src/cli.js";

const homes = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const home of homes.splice(0))
    await rm(home, { recursive: true, force: true });
});
async function fixture() {
  const home = await mkdtemp(join(tmpdir(), "sdlc-worker-"));
  homes.push(home);
  const task = join(home, "task.txt");
  await writeFile(task, "Print hello.");
  const id = "a".repeat(64);
  const recipe = vi.fn(async ([operation]) =>
    operation === "create"
      ? {
          exitCode: 0,
          errors: [],
          data: {
            userData: { containerId: id, instanceId: "unused" },
            connection: { projectRoot: "/work/blog" },
          },
        }
      : { exitCode: 0, errors: [], data: { removed: 1 } },
  );
  const processRunner = vi.fn(async () => "");
  const streamRunner = vi.fn(async (_args, log) => {
    await log(
      '{"type":"message_end","message":{"role":"assistant","stopReason":"stop"}}\n',
    );
    return 0;
  });
  return {
    home,
    task,
    id,
    recipe,
    processRunner,
    streamRunner,
    context: { env: { HOME: home }, json: true, stderr: vi.fn() },
    // Contract authority has its own live-read/signature tests; keep mechanics isolated.
    deps: {
      recipe,
      processRunner,
      streamRunner,
      approveContract: async () => ({}),
    },
    args: [
      "start",
      "--repo",
      "JamesMillerBlog/blog",
      "--ticket",
      "JAM-362",
      "--task-file",
      task,
    ],
  };
}

it("requires explicit test-mode opt-in before any container work", async () => {
  const f = await fixture();
  const result = await run(
    [...f.args, "--test-agent-cmd", "sh /run/sdlc/worker-task"],
    f.context,
    f.deps,
  );
  expect(result.exitCode).toBe(2);
  expect(result.errors.join(" ")).toContain("SDLC_WORKER_TEST_MODE=1");
  expect(f.recipe).not.toHaveBeenCalled();
});
it("runs test command only inside Docker and marks all artifacts as non-model proof", async () => {
  const f = await fixture();
  f.context.env.SDLC_WORKER_TEST_MODE = "1";
  f.streamRunner.mockImplementation(async (_args, log) => {
    await log("mechanics proof only\n");
    return 0;
  });
  const result = await run(
    [
      ...f.args,
      "--test-agent-cmd",
      "sh /run/sdlc/worker-task",
      "--notify",
      "Keith",
    ],
    f.context,
    f.deps,
  );
  expect(result.exitCode).toBe(0);
  expect(result.data).toMatchObject({
    executionMode: "test-command",
    model: null,
    notification: "sent",
  });
  const args = f.streamRunner.mock.calls[0][0];
  expect(args).toEqual(
    expect.arrayContaining([
      "exec",
      "--user",
      "agent",
      f.id,
      "sh /run/sdlc/worker-task",
    ]),
  );
  expect(args.join(" ")).not.toContain("exec pi");
  const records = (
    await readFile(join(f.home, ".sdlc/worker-runs.jsonl"), "utf8")
  )
    .trim()
    .split("\n")
    .map(JSON.parse);
  expect(records.map((r) => r.status)).toEqual(["started", "finished"]);
  expect(
    records.every(
      (r) => r.model === null && r.executionMode === "test-command",
    ),
  ).toBe(true);
  expect(
    f.processRunner.mock.calls.find(([cmd]) => cmd === "orca")[1],
  ).toContain("bot:Keith");
});
it.each(["--model", "--effort"])(
  "rejects %s with a test command",
  async (flag) => {
    const f = await fixture();
    f.context.env.SDLC_WORKER_TEST_MODE = "1";
    const result = await run(
      [
        ...f.args,
        "--test-agent-cmd",
        "true",
        flag,
        flag === "--model" ? "opencode/big-pickle" : "low",
      ],
      f.context,
      f.deps,
    );
    expect(result.exitCode).toBe(2);
    expect(f.recipe).not.toHaveBeenCalled();
  },
);
it("does not load provider credentials for public-clone test commands", async () => {
  const f = await fixture();
  f.context.env.SDLC_WORKER_TEST_MODE = "1";
  f.recipe.mockResolvedValue({
    exitCode: 0,
    data: { userData: { containerId: f.id, publicClone: true } },
  });
  const result = await run(
    [...f.args, "--test-agent-cmd", "true"],
    f.context,
    f.deps,
  );
  expect(result.exitCode).toBe(0);
  expect(f.processRunner.mock.calls).toHaveLength(1);
  expect(f.processRunner.mock.calls[0][0]).toBe("docker");
  expect(f.processRunner.mock.calls[0][1]).toContain("worker-task");
});
it("does not fall back to host execution when test-command Docker launch fails", async () => {
  const f = await fixture();
  f.context.env.SDLC_WORKER_TEST_MODE = "1";
  f.streamRunner.mockRejectedValue(new Error("Docker unavailable"));
  const result = await run(
    [...f.args, "--test-agent-cmd", "hostname"],
    f.context,
    f.deps,
  );
  expect(result.exitCode).toBe(1);
  expect(result.data.status).toBe("failed");
  expect(f.streamRunner).toHaveBeenCalledTimes(1);
  expect(
    f.processRunner.mock.calls.every(([command]) => command === "docker"),
  ).toBe(true);
});
it("preserves test-command failures without host retry or JSON-event requirement", async () => {
  const f = await fixture();
  f.context.env.SDLC_WORKER_TEST_MODE = "1";
  f.streamRunner.mockResolvedValue(9);
  const result = await run(
    [...f.args, "--test-agent-cmd", "exit 9"],
    f.context,
    f.deps,
  );
  expect(result.exitCode).toBe(9);
  expect(result.data.status).toBe("failed");
  expect(f.streamRunner).toHaveBeenCalledTimes(1);
});
it("records real exit zero and message receipt from a stub Orca executable for Keith", async () => {
  const f = await fixture();
  const bin = join(f.home, "bin");
  await mkdir(bin);
  const mailArgs = join(f.home, "mail-args");
  const orca = join(bin, "orca");
  await writeFile(
    orca,
    `#!/bin/sh\nprintf '%s\\n' "$@" > '${mailArgs}'\nprintf 'messageId=msg_stub_123\\n'\n`,
  );
  await chmod(orca, 0o700);
  await writeFile(join(bin, "docker"), "#!/bin/sh\n/bin/cat >/dev/null\n");
  await chmod(join(bin, "docker"), 0o700);
  vi.stubEnv("PATH", bin);
  f.context.env.SDLC_WORKER_TEST_MODE = "1";
  f.context.env.ORCA_CLI_COMMAND = orca;
  const result = await run(
    [...f.args, "--test-agent-cmd", "true", "--notify", "Keith"],
    f.context,
    {
      recipe: f.recipe,
      streamRunner: f.streamRunner,
      approveContract: f.deps.approveContract,
    },
  );
  expect(result.exitCode).toBe(0);
  expect(result.data).toMatchObject({
    notification: "sent",
    notificationExitCode: 0,
    notificationTarget: "Keith",
    notificationMessageId: "msg_stub_123",
  });
  const sent = await readFile(mailArgs, "utf8");
  expect(sent).toContain("--to\nbot:Keith\n--type\nstatus\n");
  expect(sent).toContain(result.data.resultFile);
  expect(sent).not.toContain("Print hello.");
});
it("registers worker command", async () => {
  expect(
    await runCli(["worker", "stop", "bad"], {
      stdout: () => {},
      stderr: () => {},
    }),
  ).toBe(2);
});
it.each([
  [],
  ["start"],
  ["start", "--repo", "a/b", "--task-file", "/missing"],
  ["start", "--repo", "a/b", "--task-file", "x", "--model", "openai/other"],
  ["start", "--repo", "a/b", "--task-file", "x", "--effort", "weird"],
  ["start", "--repo", "a/b", "--repo", "a/c", "--task-file", "x"],
  ["stop", "../../victim"],
  ["stop", "worker-" + "a".repeat(32), "extra"],
])("rejects invalid args before side effects: %j", async (...args) => {
  const f = await fixture();
  const result = await run(args, f.context, f.deps);
  expect(result.exitCode).toBe(2);
  expect(f.recipe).not.toHaveBeenCalled();
  expect(f.processRunner).not.toHaveBeenCalled();
});
it("delivers task through docker stdin, runs only container Pi, journals and saves private result", async () => {
  const f = await fixture();
  const r = await run(
    [...f.args, "--container-image-override", "sdlc-local"],
    f.context,
    f.deps,
  );
  expect(r.exitCode).toBe(0);
  expect(r.data.containerId).toBe(f.id);
  expect(f.recipe.mock.calls[0][1].env.SDLC_IMAGE).toBe("sdlc-local");
  const transfer = f.processRunner.mock.calls.find(([, args]) =>
    args.includes("worker-task"),
  );
  expect(transfer[0]).toBe("docker");
  expect(transfer[2].toString()).toBe("Print hello.");
  expect(f.streamRunner.mock.calls[0][0]).toEqual(
    expect.arrayContaining([
      "exec",
      "--user",
      "agent",
      f.id,
      "opencode/big-pickle",
    ]),
  );
  expect(f.streamRunner.mock.calls[0][0].join(" ")).not.toContain(
    "Print hello.",
  );
  const records = (
    await readFile(join(f.home, ".sdlc/worker-runs.jsonl"), "utf8")
  )
    .trim()
    .split("\n")
    .map(JSON.parse);
  expect(records.map((x) => x.status)).toEqual(["started", "finished"]);
  expect(records[0]).toMatchObject({
    repo: "JamesMillerBlog/blog",
    taskFile: f.task,
    model: "opencode/big-pickle",
    containerId: null,
    exitCode: null,
  });
  expect(records[0].taskHash).toMatch(/^[a-f0-9]{64}$/);
  expect(records[1]).toMatchObject({
    containerId: f.id,
    exitCode: 0,
    resultFile: r.data.resultFile,
  });
  expect(JSON.parse(await readFile(r.data.resultFile, "utf8")).status).toBe(
    "finished",
  );
  expect(await readFile(r.data.logPath, "utf8")).toContain("message_end");
  expect(f.processRunner.mock.calls.every(([cmd]) => cmd === "docker")).toBe(
    true,
  );
});
it("records Pi failure with nonzero exit and never retries on host", async () => {
  const f = await fixture();
  f.streamRunner.mockImplementation(async () => 17);
  const r = await run(f.args, f.context, f.deps);
  expect(r.exitCode).toBe(17);
  expect(r.data.status).toBe("failed");
  expect(f.streamRunner).toHaveBeenCalledTimes(1);
  expect(f.processRunner.mock.calls.every(([cmd]) => cmd === "docker")).toBe(
    true,
  );
});
it("treats provider error event as failure even when Pi exits zero", async () => {
  const f = await fixture();
  f.streamRunner.mockImplementation(async (_args, log) => {
    await log(
      '{"type":"message_end","message":{"role":"assistant","stopReason":"error","errorMessage":"rejected"}}\n',
    );
    return 0;
  });
  expect((await run(f.args, f.context, f.deps)).exitCode).toBe(1);
});
it("fails closed and cleans up task transfer failure", async () => {
  const f = await fixture();
  f.processRunner.mockRejectedValue(new Error("SENSITIVE subprocess error"));
  const r = await run(f.args, f.context, f.deps);
  expect(r.exitCode).toBe(1);
  expect(f.streamRunner).not.toHaveBeenCalled();
  expect(f.recipe.mock.calls.at(-1)[0]).toEqual(["destroy", "mac-docker"]);
  expect(JSON.stringify(r)).not.toContain("SENSITIVE");
});
it("records provisioning failure without starting Pi", async () => {
  const f = await fixture();
  f.recipe.mockResolvedValue({ exitCode: 1, data: null, errors: ["fixture"] });
  const r = await run(f.args, f.context, f.deps);
  expect(r.exitCode).toBe(1);
  expect(f.streamRunner).not.toHaveBeenCalled();
  const lines = (
    await readFile(join(f.home, ".sdlc/worker-runs.jsonl"), "utf8")
  )
    .trim()
    .split("\n")
    .map(JSON.parse);
  expect(lines.map((x) => x.status)).toEqual(["started", "failed"]);
});
it("notifies named bot without secrets and records mail failure without failing run", async () => {
  const f = await fixture();
  f.processRunner.mockImplementation(async (cmd) => {
    if (cmd !== "docker") throw Error("no orca");
    return "";
  });
  const r = await run([...f.args, "--notify", "patricia"], f.context, f.deps);
  expect(r.exitCode).toBe(0);
  expect(r.data.notification).toBe("failed");
  const mail = f.processRunner.mock.calls.find(([cmd]) => cmd === "orca");
  expect(mail[1]).toEqual(
    expect.arrayContaining([
      "orchestration",
      "send",
      "--to",
      "bot:patricia",
      "--type",
      "status",
      "--body",
    ]),
  );
  expect(mail[1].join(" ")).toContain(r.data.resultFile);
});
it("streams actual stub Docker process, never a host agent executable", async () => {
  const f = await fixture();
  const bin = join(f.home, "bin");
  await mkdir(bin);
  const docker = join(bin, "docker");
  await writeFile(
    docker,
    '#!/bin/sh\n[ "$1" = exec ] || exit 44\nprintf \'{"type":"message_end","message":{"role":"assistant","stopReason":"stop"}}\\n\'\nexit 23\n',
  );
  await chmod(docker, 0o700);
  vi.stubEnv("PATH", bin);
  const output = [];
  expect(
    await streamDocker(["exec", "--user", "agent", f.id, "pi"], (chunk) =>
      output.push(chunk),
    ),
  ).toBe(23);
  expect(output.join("")).toContain("assistant");
});
it("serializes concurrent journal appends without interleaved records", async () => {
  const f = await fixture();
  const path = join(f.home, "journal.jsonl");
  await Promise.all(
    Array.from({ length: 12 }, (_, i) => appendRun(path, { i })),
  );
  const lines = (await readFile(path, "utf8"))
    .trim()
    .split("\n")
    .map(JSON.parse);
  expect(new Set(lines.map((x) => x.i)).size).toBe(12);
});
it("sets private file permissions and records successful bot mail", async () => {
  const f = await fixture();
  const r = await run([...f.args, "--notify", "patricia"], f.context, f.deps);
  expect(r.data.notification).toBe("sent");
  for (const path of [
    r.data.resultFile,
    r.data.logPath,
    join(f.home, ".sdlc/worker-runs.jsonl"),
  ])
    expect((await stat(path)).mode & 0o777).toBe(0o600);
});
it("rejects non-UTF8 task before provisioning", async () => {
  const f = await fixture();
  await writeFile(f.task, Buffer.from([0xff]));
  expect((await run(f.args, f.context, f.deps)).exitCode).toBe(2);
  expect(f.recipe).not.toHaveBeenCalled();
});
it("rejects empty successful process without assistant event", async () => {
  const f = await fixture();
  f.streamRunner.mockResolvedValue(0);
  expect((await run(f.args, f.context, f.deps)).exitCode).toBe(1);
});
it("stops only recorded worker instance and is idempotent", async () => {
  const f = await fixture();
  const r = await run(f.args, f.context, f.deps);
  const stopped = await run(["stop", r.data.id], f.context, f.deps);
  expect(stopped.exitCode).toBe(0);
  expect(f.recipe.mock.calls.at(-1)[1].env.ORCA_VM_INSTANCE_ID).toBe(r.data.id);
  expect((await run(["stop", r.data.id], f.context, f.deps)).exitCode).toBe(0);
});

it("feeds the task to Pi on stdin without the unsupported -- separator", () => {
  expect(PI_WRAPPER).toContain("< /run/sdlc/worker-task");
  expect(PI_WRAPPER).not.toMatch(/ -- /);
  expect(PI_WRAPPER).not.toContain('"$(cat /run/sdlc/worker-task)"');
});
