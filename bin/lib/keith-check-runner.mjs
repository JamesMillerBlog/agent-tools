// Runs INSIDE keith-computer as agent. One check per invocation, one JSON record on stdout:
// {exitCode, assertions:{verified}, evidence}. The host recomputes PASS/FAIL from this; a
// missing exit code or false assertion stays FAIL. No credential is read or printed.
//
// Live checks that depend on Keith's own tooling (Linear issue id, Patricia mailbox, item
// store, worker spec) read argv from the operator-owned config in bot home:
//   /home/agent/bot-home/keith-checks.json
//   { "<check>": { "argv": ["cmd", "arg", "{{correlationId}}"], "expectStdout": "regex" } }
// An unconfigured check FAILS (exitCode null); nothing is guessed or faked.
import fs from "node:fs";
import { spawnSync } from "node:child_process";

const CONFIG = "/home/agent/bot-home/keith-checks.json";
const DEFAULTS = {
  "mail-inbox": { argv: ["orca", "orchestration", "inbox", "--limit", "5", "--json"] },
};
const [check, ...rest] = process.argv.slice(2);
const flag = (name) => rest[rest.indexOf(name) + 1];
const correlationId = flag("--correlation-id");
const on = rest.includes("--on") ? flag("--on") : undefined;

const emit = (record) => {
  console.log(JSON.stringify(record));
  process.exit(0);
};
const fail = (why, extra = {}) =>
  emit({ exitCode: null, assertions: { verified: false }, evidence: { reason: why, ...extra } });

function builtin() {
  if (check === "vault-read") {
    const root = "/vault/agentic-sdlc";
    const file = fs.readdirSync(root, { withFileTypes: true }).find((e) => e.isFile());
    if (!file) fail("no readable file under vault mount");
    fs.readFileSync(`${root}/${file.name}`);
    return emit({ exitCode: 0, assertions: { verified: true }, evidence: { mount: root, readable: true } });
  }
  if (check === "vault-write-refused") {
    try {
      fs.writeFileSync("/vault/agentic-sdlc/.keith-write-probe", "x");
      fs.rmSync("/vault/agentic-sdlc/.keith-write-probe", { force: true });
      return emit({ exitCode: 1, assertions: { verified: false }, evidence: { error: "write succeeded" } });
    } catch (error) {
      const ok = error.code === "EROFS";
      return emit({ exitCode: ok ? 0 : 1, assertions: { verified: ok }, evidence: { error: error.code } });
    }
  }
  if (check === "only-app-token") {
    const r = spawnSync("node", ["/opt/sdlc-orca/keith-observe.mjs", "observe", "--relay", "unused"], { encoding: "utf8" });
    let o;
    try {
      o = JSON.parse(r.stdout);
    } catch {
      return fail("observer output unreadable");
    }
    const bad = ["GH_TOKEN", "GITHUB_TOKEN", "ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"];
    const verified =
      o.uid === 1001 &&
      o.appToken?.fsType === "tmpfs" &&
      o.appToken?.mode === 0o600 &&
      o.forbiddenPaths?.length === 0 &&
      o.keyringAvailable === false &&
      !o.envNames.some((n) => bad.includes(n));
    return emit({ exitCode: r.status ?? null, assertions: { verified }, evidence: { tokenPath: o.appToken?.path } });
  }
}
builtin();

const entry = (() => {
  try {
    return JSON.parse(fs.readFileSync(CONFIG, "utf8"))[check];
  } catch {
    return undefined;
  }
})() || DEFAULTS[check];
if (!entry?.argv?.length) fail("check not configured");
const sub = (value) =>
  String(value).replaceAll("{{correlationId}}", correlationId || "").replaceAll("{{on}}", on || "");
const argv = entry.argv.map(sub); // config uses {{on}} where the worker target belongs
const result = spawnSync(argv[0], argv.slice(1), { encoding: "utf8", maxBuffer: 4 << 20, timeout: 300000 });
const out = result.stdout || "";
const expect = entry.expectStdout ? new RegExp(sub(entry.expectStdout)) : undefined;
const matched = expect ? expect.test(out) : true;
const evidence = { command: argv[0], matched };
if (check === "patricia-roundtrip") evidence.correlationId = correlationId && out.includes(correlationId) ? correlationId : null;
if (check === "contained-worker") {
  const reported = /"target"\s*:\s*"([^"]+)"/.exec(out);
  evidence.target = reported ? reported[1] : "host";
}
emit({
  exitCode: result.status ?? null,
  assertions: { verified: result.status === 0 && matched },
  evidence,
});
