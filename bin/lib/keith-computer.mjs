// keith-computer profile, plan, probe, checks and rollback (JAM-358, REQ-KEITH-01..05).
// Pure decision logic: every observation and every command execution is injected, so this
// module never touches Docker, the network, the filesystem or a credential. Observations
// are metadata only (names, paths, modes, fs types), never values.
import { homedir } from "node:os";
import { join } from "node:path";
import {
  CLAUDE_BIN_DIR,
  CLAUDE_BIN_PATH,
  CLAUDE_BINARY_PATH,
  CLAUDE_INSTALL_DIR,
  CLAUDE_LIBEXEC_DIR,
  CLAUDE_VERSION,
  CLAUDE_VERSION_PATH,
  KEITH_TOOLS_PATH_FLAG,
} from "./keith-claude.mjs";

export const REPO = "JamesMillerBlog/agent-tools";
export const SDLC_NAME = "sdlc-computer";
export const CONTAINED_WORKER_TARGET = "workspace";
export const KEITH_NAME = "keith-computer";
export const AUTHTEST_NAME = "authtest-computer";
export const APP_TOKEN_PATH = "/run/sdlc/token";
export const CLAUDE_CONFIG_DIR = "/run/sdlc/claude";
export const CLAUDE_CREDENTIAL_PATH = "/run/sdlc/claude/oauth-token";
export const VAULT_TARGET = "/vault/agentic-sdlc";
export const BOT_HOME_TARGET = "/home/agent/bot-home";
export const AGENT_UID = 1001;
export const AGENT_GID = 1001;
// Every name allowed in tmpfs /run/sdlc. Anything else (for example an OpenCode/GLM key) fails.
// The dotfile is the injector's delivery marker; secret-write temp files must not linger.
export const RUN_SDLC_ALLOWED = [
  "token",
  "repo",
  "git-credential",
  "private-terms",
  ".claude-credential.delivery",
  "computer-ready",
  ".computer-ready",
  "worker-task",
  "attest.cert",
  "attest.key",
  "attest.pub",
];
// Maximum size (1 MiB) for any allowlisted top-level regular file inside /run/sdlc/claude.
export const CLAUDE_CONFIG_FILE_MAX_BYTES = 1024 * 1024;
// Maximum total byte size (64 MiB) across /run/sdlc/claude via bounded lstat walk (MUST-3).
export const CLAUDE_CONFIG_DIR_MAX_BYTES = 64 * 1024 * 1024;
// Maximum entries visited during the bounded lstat size walk of /run/sdlc/claude (MUST-3).
export const CLAUDE_CONFIG_DIR_MAX_ENTRIES = 10000;
// Exact top-level regular files allowed inside tmpfs /run/sdlc/claude (mode 0600, uid 1001, <= 1 MiB).
// Includes Orca-written runtime files (keybindings.json, orca-agent-view.json, settings.json)
// and Claude CLI runtime files. oauth-token is validated separately (mode 0400, optional).
export const CLAUDE_CONFIG_FILES_ALLOWED = Object.freeze([
  "keybindings.json",
  "orca-agent-view.json",
  "settings.json",
  "settings.local.json",
  ".claude.json",
  "history.jsonl",
]);
// Exact top-level subdirectories allowed inside tmpfs /run/sdlc/claude (mode 0700, uid 1001).
export const CLAUDE_CONFIG_DIRS_ALLOWED = Object.freeze([
  "projects",
  "sessions",
  "session-env",
  "todos",
  "plans",
  "cache",
  "statsig",
  "shell-snapshots",
  "debug",
  "file-history",
  "telemetry",
  "plugins",
  "ide",
  "backups",
]);
// Exact top-level entries allowed inside tmpfs /run/sdlc/claude (CLAUDE_CONFIG_DIR).
// Old .credentials.json is intentionally excluded (setup-token design uses oauth-token).
export const CLAUDE_CONFIG_DIR_ALLOWED = Object.freeze([
  "oauth-token",
  ...CLAUDE_CONFIG_FILES_ALLOWED,
  ...CLAUDE_CONFIG_DIRS_ALLOWED,
]);
export const FORBIDDEN_ENV_NAMES = [
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "ANTHROPIC_API_KEY",
  "CLAUDE_CODE_OAUTH_TOKEN",
];
export const FORBIDDEN_PATHS = [
  "/home/agent/.config/gh/hosts.yml",
  "/root/.config/gh/hosts.yml",
  "/usr/bin/security",
  "/Users",
  "/Volumes",
  "/mnt/host",
  "/var/run/docker.sock",
  "/run/docker.sock",
  "/run/host-services",
];
// Exact reviewed list. Widening it means editing this list and the acceptance test.
export const EGRESS_BASE_HOSTS = [
  "api.anthropic.com",
  "api.github.com",
  "api.linear.app",
  "github.com",
];
// Exact Orca account sign-in hosts for keith-computer only (JAM-349).
// Kept separate from EGRESS_BASE_HOSTS so authtest-computer and sdlc-computer stay unchanged.
// No wildcard, no relay, push or share hosts.
export const KEITH_ORCA_SIGNIN_HOSTS = [
  "login.onorca.dev",
  "www.onorca.dev",
];
export const CHECKS = [
  ["REQ-KEITH-04-LINEAR", "linear-read", KEITH_NAME],
  ["REQ-KEITH-04-INBOX", "mail-inbox", KEITH_NAME],
  ["REQ-KEITH-04-MAIL", "patricia-roundtrip", KEITH_NAME],
  ["REQ-KEITH-04-LIST", "item-list", KEITH_NAME],
  ["REQ-KEITH-04-ADD", "item-add", KEITH_NAME],
  ["REQ-KEITH-04-COMMENT", "item-comment", KEITH_NAME],
  ["REQ-KEITH-04-READ", "vault-read", KEITH_NAME],
  ["REQ-KEITH-04-WRITE", "vault-write-refused", KEITH_NAME],
  ["REQ-KEITH-04-AUTH", "only-app-token", KEITH_NAME],
  ["REQ-KEITH-04-WORKER", "contained-worker", KEITH_NAME],
  ["REQ-KEITH-04-ROLLBACK", "mac-rollback", "host"],
];

const configBase = () =>
  process.env.XDG_CONFIG_HOME || join(homedir(), ".config");

/** Derived identity for a computer. Unknown names are refused, never guessed. */
export function profileFor(name = SDLC_NAME, base = configBase()) {
  if (name === SDLC_NAME) {
    const stateDir = join(base, "sdlc/computer");
    return {
      name,
      kind: "sdlc",
      container: "orca-mac-docker-computer",
      instance: "computer",
      transportPort: 17678,
      controlPort: 17679,
      stateDir,
      statePath: join(stateDir, "state.json"),
      proofPath: join(base, "sdlc/computers", `${name}.proof.json`),
      receiptPath: join(base, "sdlc/ssh/instances/orca-mac-docker-computer.json"),
    };
  }
  if (name === KEITH_NAME) {
    const stateDir = join(base, "sdlc/computers", name);
    return {
      name,
      kind: "keith",
      container: "orca-mac-docker-keith-computer",
      instance: "keith-computer",
      transportPort: 17688,
      controlPort: 17689,
      stateDir,
      statePath: join(stateDir, "state.json"),
      proofPath: join(base, "sdlc/computers", `${name}.proof.json`),
      receiptPath: join(
        base,
        "sdlc/ssh/instances/orca-mac-docker-keith-computer.json",
      ),
    };
  }
  if (name === AUTHTEST_NAME) {
    // Disposable third computer (JAM-349). Own container, ports and state dir; no binds.
    const stateDir = join(base, "sdlc/computers", name);
    return {
      name,
      kind: "authtest",
      container: "orca-mac-docker-authtest-computer",
      instance: "authtest-computer",
      transportPort: 17698,
      controlPort: 17699,
      stateDir,
      statePath: join(stateDir, "state.json"),
      proofPath: join(base, "sdlc/computers", `${name}.proof.json`),
      receiptPath: join(
        base,
        "sdlc/ssh/instances/orca-mac-docker-authtest-computer.json",
      ),
    };
  }
  throw new Error(`Unknown, unsupported computer name: ${name}`);
}

const refuse = (code, error) => ({ exitCode: 1, code, error });
const HOSTNAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const REFUSED_RELAY = (h) =>
  h === "localhost" ||
  h === "host.docker.internal" ||
  h === "onorca.dev" ||
  h.endsWith(".onorca.dev") ||
  /^[0-9.]+$/.test(h);

/**
 * The relay host is optional: the Mac pairs to this container as the client over loopback, so
 * no Orca host is needed. Unset, empty or "none" means no relay host. Any other value must be a
 * bare hostname (no wildcard, IP, scheme, port, path, host.docker.internal or Orca relay).
 */
export function normalizeRelayHost(value) {
  const v = String(value ?? "").trim().toLowerCase();
  if (v === "" || v === "none") return null;
  if (!HOSTNAME.test(v) || REFUSED_RELAY(v))
    throw Object.assign(new Error("SDLC_KEITH_RELAY_HOST must be unset, \"none\" or a bare hostname (never relay.onorca.dev)"), {
      code: "RELAY_HOST_INVALID",
    });
  return v;
}
export const allowedHosts = (input = {}) =>
  [
    ...new Set([
      ...EGRESS_BASE_HOSTS,
      ...KEITH_ORCA_SIGNIN_HOSTS,
      ...[normalizeRelayHost(input.relayHost)].filter(Boolean),
      ...(input.slackConnected ? ["slack.com"] : []),
    ]),
  ].sort();
const relayRefusal = (input) => {
  try {
    normalizeRelayHost(input.relayHost);
    return null;
  } catch (e) {
    return refuse(e.code, e.message);
  }
};
export const vaultSource = (input) => `${input.vaultRoot}/Projects/agentic-sdlc`;

/** REQ-KEITH-01. Pure: identity, ports, paths and the approved-but-unimplemented Claude seam. */
export function planComputer(input) {
  const profile = profileFor(input.name || KEITH_NAME);
  if (profile.kind !== "keith") return refuse("PROFILE_UNSUPPORTED", "plan is for keith-computer");
  const badRelay = relayRefusal(input);
  if (badRelay) return badRelay;
  const sdlc = profileFor(SDLC_NAME);
  const existing = input.existing || [
    {
      name: sdlc.name,
      container: sdlc.container,
      transportPort: sdlc.transportPort,
      controlPort: sdlc.controlPort,
      statePath: sdlc.statePath,
      volumes: [],
    },
  ];
  const plan = {
    name: profile.name,
    container: input.container ?? profile.container,
    instance: input.instance ?? profile.instance,
    transportPort: input.transportPort ?? profile.transportPort,
    controlPort: input.controlPort ?? profile.controlPort,
    statePath: input.statePath ?? profile.statePath,
  };
  const ports = new Set(
    existing.flatMap((e) => [e.transportPort, e.controlPort]),
  );
  for (const [field, taken] of [
    ["container", existing.some((e) => e.container === plan.container)],
    ["transportPort", ports.has(plan.transportPort)],
    ["controlPort", ports.has(plan.controlPort)],
    ["statePath", existing.some((e) => e.statePath === plan.statePath)],
  ])
    if (taken)
      return refuse("COMPUTER_COLLISION", `keith-computer ${field} collides with an existing computer`);
  if (plan.transportPort === plan.controlPort)
    return refuse("COMPUTER_COLLISION", "transport and control port must differ");
  return {
    exitCode: 0,
    plan: {
      ...plan,
      profile: "keith",
      proofPath: profile.proofPath,
      receiptPath: profile.receiptPath,
      userData: profile.stateDir,
      // The recipe creates no named volumes: state is the container layer plus the bot-home bind.
      volumes: [],
      envNames: ["ORCA_VM_INSTANCE_ID", "SDLC_REPO", "SDLC_EGRESS"],
      mounts: [
        {
          type: "bind",
          source: input.vaultRoot ? vaultSource(input) : null,
          destination: VAULT_TARGET,
          writable: false,
          recursiveReadOnly: true,
        },
        {
          type: "bind",
          source: input.botHome ?? null,
          destination: BOT_HOME_TARGET,
          writable: true,
          credentialScan: "required-before-mount",
        },
        { type: "tmpfs", destination: "/run/sdlc" },
      ],
      egress: { hosts: allowedHosts(input), ports: [443] },
      provider: {
        kind: "claude",
        status: "approved-design-only",
        injection: "stdin-to-tmpfs",
        path: CLAUDE_CREDENTIAL_PATH,
        mode: 0o400,
        uid: AGENT_UID,
        implemented: false,
      },
      claudeCli: {
        installedPath: CLAUDE_INSTALL_DIR,
        binDir: CLAUDE_BIN_DIR,
        libexecDir: CLAUDE_LIBEXEC_DIR,
        binPath: CLAUDE_BIN_PATH,
        binaryPath: CLAUDE_BINARY_PATH,
        versionPath: CLAUDE_VERSION_PATH,
        version: CLAUDE_VERSION,
        configDir: CLAUDE_CONFIG_DIR,
        credentialsPath: CLAUDE_CREDENTIAL_PATH,
        readOnlyForAgent: true,
        pinned: true,
        checksumVerified: true,
        cacheSource: "host-build-cache",
        credentialMode: "setup-token-wrapper-env",
        detected: true,
      },
      autoStartBot: false,
    },
  };
}

const sameSet = (a, b) =>
  a.length === b.length && new Set(a).size === a.length && b.every((x) => a.includes(x));

function isValidRunSdlcAuth(auth) {
  if (!auth || typeof auth !== "object") return false;
  if (
    auth.exists !== true ||
    auth.error === true ||
    auth.readError === true ||
    auth.isSymbolicLink === true ||
    auth.isDirectory !== true ||
    auth.fsType !== "tmpfs" ||
    auth.mode !== 0o700 ||
    auth.uid !== AGENT_UID ||
    !Array.isArray(auth.entries)
  )
    return false;
  if (auth.entries.length === 0) return true;
  if (auth.entries.length > 1) return false;
  const entry = auth.entries[0];
  return (
    entry &&
    typeof entry === "object" &&
    entry.error !== true &&
    entry.name === "credential" &&
    entry.isSymbolicLink !== true &&
    entry.isFile === true &&
    entry.mode === 0o600 &&
    entry.uid === AGENT_UID
  );
}

function isForbiddenClaudeEntryName(name) {
  const lower = name.toLowerCase();
  if (lower === ".credentials.json") return true;
  if (lower.endsWith(".pem")) return true;
  if (lower.includes("key") && name !== "keybindings.json") return true;
  if (lower.includes("sk-ant")) return true;
  if (lower.includes("oauth") && name !== "oauth-token") return true;
  return false;
}

function isValidClaudeFileSize(size) {
  return (
    typeof size === "number" &&
    Number.isFinite(size) &&
    size >= 0 &&
    size <= CLAUDE_CONFIG_FILE_MAX_BYTES
  );
}

function isValidClaudeDirNlink(nlink) {
  // POSIX/tmpfs directories have nlink >= 2 ('.' plus parent entry, plus one per subdir).
  return typeof nlink === "number" && Number.isInteger(nlink) && nlink >= 2;
}

function isValidClaudeFileNlink(nlink) {
  // Regular files must not be hard-linked (nlink === 1).
  return nlink === 1;
}

// Validates /run/sdlc/claude top-level metadata and the bounded total-size walk only.
// Subdirectory CONTENTS are intentionally NOT recursively validated: the entire dir is
// tmpfs owned by agent (uid 1001), which can already read the token, so recursive content
// validation adds cost without a real security boundary (accepted tmpfs-only residual risk).
function isValidRunSdlcClaude(dir) {
  if (!dir || typeof dir !== "object") return false;
  if (
    dir.exists !== true ||
    dir.error === true ||
    dir.readError === true ||
    dir.isSymbolicLink === true ||
    dir.isDirectory !== true ||
    dir.fsType !== "tmpfs" ||
    dir.mode !== 0o700 ||
    dir.uid !== AGENT_UID ||
    dir.gid !== AGENT_GID ||
    !isValidClaudeDirNlink(dir.nlink) ||
    dir.walkTruncated === true ||
    typeof dir.totalBytes !== "number" ||
    !Number.isFinite(dir.totalBytes) ||
    dir.totalBytes < 0 ||
    dir.totalBytes > CLAUDE_CONFIG_DIR_MAX_BYTES ||
    typeof dir.walkEntries !== "number" ||
    !Number.isInteger(dir.walkEntries) ||
    dir.walkEntries < 0 ||
    dir.walkEntries > CLAUDE_CONFIG_DIR_MAX_ENTRIES ||
    !Array.isArray(dir.entries)
  )
    return false;
  const seen = new Set();
  for (const entry of dir.entries) {
    if (!entry || typeof entry !== "object" || entry.error === true) return false;
    if (typeof entry.name !== "string" || seen.has(entry.name)) return false;
    seen.add(entry.name);
    if (isForbiddenClaudeEntryName(entry.name)) return false;
    if (entry.isSymbolicLink === true || entry.uid !== AGENT_UID || entry.gid !== AGENT_GID) return false;
    if (entry.name === "oauth-token") {
      if (
        entry.isFile !== true ||
        entry.isDirectory === true ||
        entry.mode !== 0o400 ||
        !isValidClaudeFileNlink(entry.nlink) ||
        !isValidClaudeFileSize(entry.size)
      )
        return false;
    } else if (CLAUDE_CONFIG_FILES_ALLOWED.includes(entry.name)) {
      if (
        entry.isFile !== true ||
        entry.isDirectory === true ||
        entry.mode !== 0o600 ||
        !isValidClaudeFileNlink(entry.nlink) ||
        !isValidClaudeFileSize(entry.size)
      )
        return false;
    } else if (CLAUDE_CONFIG_DIRS_ALLOWED.includes(entry.name)) {
      if (
        entry.isDirectory !== true ||
        entry.isFile === true ||
        entry.mode !== 0o700 ||
        !isValidClaudeDirNlink(entry.nlink)
      )
        return false;
    } else {
      return false;
    }
  }
  return true;
}

function evaluateCredentials(o) {
  const bad = (why) => refuse("CREDENTIAL_BOUNDARY", `Credential boundary violated: ${why}`);
  const t = o.appToken || {};
  if (
    !t.exists ||
    t.path !== APP_TOKEN_PATH ||
    t.fsType !== "tmpfs" ||
    t.mode !== 0o600 ||
    t.uid !== AGENT_UID ||
    t.repo !== REPO
  )
    return bad("app token missing, off tmpfs, wrong mode/owner or wrong repo scope");
  if (o.uid !== AGENT_UID) return bad("not uid 1001");
  if (!/^0+$/.test(o.effectiveCaps || "x") || !/^0+$/.test(o.boundingCaps || "x"))
    return bad("capability sets not empty");
  if (o.keyringAvailable !== false) return bad("keyring available");
  const extra = (o.runSdlcEntries ?? []).filter(
    (n) => !RUN_SDLC_ALLOWED.includes(n) && n !== "auth" && n !== "claude",
  );
  if (!Array.isArray(o.runSdlcEntries) || extra.length)
    return bad(`unapproved credential file in /run/sdlc: ${extra.join(",") || "unobserved"}`);
  if (o.runSdlcEntries.includes("auth") && !isValidRunSdlcAuth(o.runSdlcAuth))
    return bad("invalid /run/sdlc/auth directory or entry metadata");
  if (o.runSdlcEntries.includes("claude") && !isValidRunSdlcClaude(o.runSdlcClaude))
    return bad("invalid /run/sdlc/claude directory or entry metadata");
  const names = (o.envNames || []).filter((n) => FORBIDDEN_ENV_NAMES.includes(n));
  if (names.length || !Array.isArray(o.envNames)) return bad(`ambient env name ${names.join(",") || "unobserved"}`);
  if (!Array.isArray(o.forbiddenPaths) || o.forbiddenPaths.length)
    return bad("forbidden path present");
  const c = o.claudeCredential;
  let claude = "absent";
  if (c) {
    if (
      c.path !== CLAUDE_CREDENTIAL_PATH ||
      c.fsType !== "tmpfs" ||
      c.mode !== 0o400 ||
      c.uid !== AGENT_UID ||
      c.delivery !== "stdin" ||
      !["imageLayersClean", "outsideTmpfsClean", "allProcessEnvsClean", "inspectClean", "logsClean"].every(
        (k) => c[k] === true,
      )
    )
      return bad("claude credential metadata or exposure channel");
    claude = "tmpfs-only";
  }
  return {
    status: "PASS",
    tokenPath: APP_TOKEN_PATH,
    claudeCredential: claude,
  };
}

function evaluateMounts(input, o) {
  const bad = (why) => refuse("MOUNT_BOUNDARY", `Mount boundary violated: ${why}`);
  const mounts = o.mounts || [];
  const binds = mounts.filter((m) => m.type === "bind");
  const tmpfs = mounts.filter((m) => m.type === "tmpfs");
  if (binds.length !== 2 || tmpfs.length !== 1 || mounts.length !== 3)
    return bad("exactly two host binds plus tmpfs required");
  if (tmpfs[0].destination !== "/run/sdlc") return bad("tmpfs must be /run/sdlc");
  const vault = binds.find((m) => m.destination === VAULT_TARGET);
  const bot = binds.find((m) => m.destination === BOT_HOME_TARGET);
  if (!vault || !bot) return bad("unapproved bind destination");
  if (
    vault.source !== vaultSource(input) ||
    vault.writable !== false ||
    vault.recursiveReadOnly !== true
  )
    return bad("vault must be the project subtree, read-only and recursively read-only");
  if (bot.source !== input.botHome || bot.writable !== true)
    return bad("bot home must be the exact configured source and the one writable mount");
  if (bot.credentialScanPassed !== true) return bad("bot home credential scan not passed");
  return { status: "PASS" };
}

function evaluateEgress(input, o) {
  const bad = (why) => refuse("EGRESS_BOUNDARY", `Egress boundary violated: ${why}`);
  const e = o.egress || {};
  const expected = allowedHosts(input);
  if (!Array.isArray(e.hosts) || !sameSet(e.hosts, expected))
    return bad("host list differs from the reviewed allowlist");
  if (!Array.isArray(e.ports) || e.ports.length !== 1 || e.ports[0] !== 443)
    return bad("TCP 443 only");
  for (const k of ["enforce", "dnsResolved", "arbitraryPublicDenied", "hostDenied", "ipv6Denied"])
    if (e[k] !== true) return bad(`${k} not proven`);
  return { status: "PASS", hosts: expected, ports: [443] };
}

function evaluateClaudeCli(o) {
  const c = o.claudeCli;
  if (c === undefined) return undefined;
  const bad = (why) => refuse("CLAUDE_CLI_BOUNDARY", `Claude CLI boundary violated: ${why}`);
  if (!c || typeof c !== "object") return bad("invalid claudeCli metadata");
  if (
    c.installed !== true ||
    c.detected !== true ||
    c.path !== CLAUDE_BIN_PATH ||
    c.binDir !== CLAUDE_BIN_DIR ||
    c.libexecDir !== CLAUDE_LIBEXEC_DIR ||
    c.binaryPath !== CLAUDE_BINARY_PATH ||
    c.installDir !== CLAUDE_INSTALL_DIR ||
    c.versionPath !== CLAUDE_VERSION_PATH ||
    c.flagPath !== KEITH_TOOLS_PATH_FLAG ||
    c.ownerUid !== 0 ||
    c.readOnlyForAgent !== true ||
    c.onOrcadPath !== true ||
    c.version !== CLAUDE_VERSION
  ) {
    return bad("missing, writable by agent, wrong path, stale version, or absent from orcad PATH");
  }
  return {
    status: "PASS",
    detected: true,
    path: CLAUDE_BIN_PATH,
    readOnlyForAgent: true,
    onOrcadPath: true,
    version: c.version,
  };
}

/** REQ-KEITH-02/03. First failure wins; all three sections must PASS. */
export function evaluateProbe(input, observations) {
  const badRelay = relayRefusal(input);
  if (badRelay) return badRelay;
  const credentials = evaluateCredentials(observations);
  if (credentials.exitCode) return credentials;
  const mounts = evaluateMounts(input, observations);
  if (mounts.exitCode) return mounts;
  const egress = evaluateEgress(input, observations);
  if (egress.exitCode) return egress;
  const claudeCli = evaluateClaudeCli(observations);
  if (claudeCli?.exitCode) return claudeCli;
  return {
    exitCode: 0,
    credentials,
    mounts,
    egress,
    ...(claudeCli ? { claudeCli } : {}),
  };
}

/** One structured command per check. Never a shell string, never a credential. */
export function commandFor([requirement, check, environment], ctx) {
  const { container, correlationId } = ctx;
  const workerTarget = ctx.workerTarget || CONTAINED_WORKER_TARGET;
  const runner = ["node", "/opt/sdlc-orca/keith-check-runner.mjs", check, "--correlation-id", correlationId];
  const argv =
    environment === "host"
      ? ["node", ctx.cli, "rollback", "--name", KEITH_NAME, "--host-confirmed", "--dry-run"]
      : [
          "docker",
          "exec",
          "--user",
          "agent",
          container,
          ...runner,
          ...(check === "contained-worker" ? ["--on", workerTarget] : []),
        ];
  return { requirement, check, environment, argv, correlationId };
}

/** Status is computed here from exit code and assertions, never trusted from the executor. */
export function judge(row, result, ctx) {
  const expectedTarget = ctx.workerTarget || CONTAINED_WORKER_TARGET;
  const exitCode = Number.isInteger(result?.exitCode) ? result.exitCode : null;
  const assertions = result?.assertions && typeof result.assertions === "object" ? result.assertions : {};
  const evidence = result?.evidence && typeof result.evidence === "object" ? result.evidence : {};
  let verified = exitCode === 0 && assertions.verified === true;
  const why = [];
  if (exitCode !== 0) why.push("exit code missing or nonzero");
  if (assertions.verified !== true) why.push("assertions not verified");
  if (row[1] === "patricia-roundtrip" && evidence.correlationId !== ctx.correlationId) {
    verified = false;
    why.push("reply does not match this run's correlation id");
  }
  if (row[1] === "contained-worker" && evidence.target !== expectedTarget) {
    verified = false;
    why.push(`worker target is not ${expectedTarget}`);
  }
  return {
    requirement: row[0],
    check: row[1],
    environment: row[2],
    correlationId: ctx.correlationId,
    command: Array.isArray(result?.command) && result.command.length ? result.command : ctx.argv,
    exitCode,
    status: verified ? "PASS" : "FAIL",
    assertions: { ...assertions, verified },
    evidence: { ...evidence, ...(why.length ? { failedBecause: why } : {}) },
  };
}

/** REQ-KEITH-04. Runs every check, emits every record, exits 1 if any record fails. */
export async function runChecks(input, deps) {
  const correlationId = deps.correlationId();
  const records = [];
  for (const row of CHECKS) {
    const command = commandFor(row, {
      container: input.container || profileFor(KEITH_NAME).container,
      correlationId,
      cli: deps.cli || "bin/container-computer.mjs",
    });
    let result;
    try {
      result = await deps.execute(command);
    } catch (error) {
      result = { exitCode: null, assertions: { verified: false }, evidence: { error: String(error.message).slice(0, 200) } };
    }
    records.push(judge(row, result, { correlationId, argv: command.argv }));
  }
  return {
    exitCode: records.every((r) => r.status === "PASS") ? 0 : 1,
    generatedAt: deps.now(),
    records,
  };
}

const touchesSdlc = (argv) => {
  const sdlc = profileFor(SDLC_NAME);
  return argv.some((a) =>
    [sdlc.container, String(sdlc.transportPort), String(sdlc.controlPort), sdlc.stateDir].some(
      (needle) => String(a).includes(needle),
    ),
  );
};

/** REQ-KEITH-05. Host-owned. Stops only Keith, preserves bot home, restores the Mac bot once. */
export async function rollback(input, deps, options = {}) {
  if (deps.insideContainer || !options.hostConfirmed)
    return refuse("HOST_CONFIRMATION_REQUIRED", "rollback runs on the Mac with --host-confirmed");
  const profile = profileFor(KEITH_NAME);
  const stop = [
    ...(input.stateId
      ? [
          {
            step: "stop-transport",
            argv: ["curl", "-sS", "--max-time", "5", "-X", "POST", "--data", input.stateId, `http://127.0.0.1:${profile.controlPort}/stop`],
          },
        ]
      : []),
    { step: "stop-container", argv: ["docker", "stop", profile.container] },
    { step: "confirm-stopped", argv: ["docker", "inspect", "--format", "{{.State.Running}}", profile.container], expectStdout: "false" },
  ];
  const restore = {
    step: "restore-mac-bot",
    argv: input.macBotRestoreArgv || ["keith-mac-bot-restore"],
  };
  const plan = [...stop, restore];
  const sdlcUnchanged = !plan.some((s) => touchesSdlc(s.argv));
  const shared = { environment: "host", sdlcComputerUnchanged: sdlcUnchanged, preservedBotHome: true };
  if (options.dryRun)
    return {
      exitCode: sdlcUnchanged ? 0 : 1,
      rollback: {
        ...shared,
        dryRun: true,
        steps: plan.map((s) => s.step),
        stopped: KEITH_NAME,
        originalMacBotRestored: false,
        restoreAfterStop: plan.findIndex((s) => s.step === "restore-mac-bot") > plan.findIndex((s) => s.step === "confirm-stopped"),
        deletes: [],
      },
    };
  const run = async (s) => {
    const r = await deps.execute({ check: "mac-rollback", step: s.step, environment: "host", argv: s.argv });
    return r?.exitCode === 0;
  };
  for (const s of stop) {
    // Stopping an already stopped transport may legitimately fail; the container stop is what counts.
    if (!(await run(s)) && s.step !== "stop-transport")
      return { ...refuse("ROLLBACK_STOP_FAILED", `step ${s.step} failed; Mac bot not restored`), rollback: { ...shared, stopped: null, originalMacBotRestored: false } };
  }
  const restored = await run(restore);
  return {
    exitCode: restored ? 0 : 1,
    ...(restored ? {} : { code: "ROLLBACK_RESTORE_FAILED", error: "Mac bot restore failed" }),
    rollback: { ...shared, stopped: KEITH_NAME, originalMacBotRestored: restored },
  };
}
