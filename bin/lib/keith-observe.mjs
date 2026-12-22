// Runs INSIDE keith-computer. Prints metadata only (names, modes, fs types, booleans).
// `scan-*` modes read the Claude credential file to build a needle and compare it in memory;
// the value is never printed, logged or returned. Exit 0 always; the host judges the JSON.
import fs from "node:fs";
import net from "node:net";
import dns from "node:dns/promises";
// Same list as FORBIDDEN_PATHS in keith-computer.mjs (this file is copied in standalone).
const FORBIDDEN_PATHS_IN_CONTAINER = [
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

const TMPFS_MAGIC = 0x01021994;
const CREDENTIAL = "/run/sdlc/claude-credential";
const meta = (path) => {
  try {
    const st = fs.statSync(path);
    return {
      path,
      exists: true,
      fsType: fs.statfsSync(path).type === TMPFS_MAGIC ? "tmpfs" : "other",
      mode: st.mode & 0o777,
      uid: st.uid,
    };
  } catch {
    return { path, exists: false };
  }
};
const read = (path) => {
  try {
    return fs.readFileSync(path, "utf8").trim();
  } catch {
    return undefined;
  }
};
const procField = (field) =>
  fs.readFileSync("/proc/self/status", "utf8").match(new RegExp(`^${field}:\\s*(\\S+)`, "m"))?.[1];

function envNames() {
  const names = new Set();
  for (const pid of fs.readdirSync("/proc").filter((p) => /^\d+$/.test(p))) {
    try {
      for (const entry of fs.readFileSync(`/proc/${pid}/environ`, "latin1").split("\0"))
        if (entry.includes("=")) names.add(entry.slice(0, entry.indexOf("=")));
    } catch {}
  }
  return [...names];
}

function connect(host, port, family = 4) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port, family });
    socket.setTimeout(4000);
    socket.once("connect", () => (socket.destroy(), resolve(true)));
    socket.once("timeout", () => (socket.destroy(), resolve(false)));
    socket.once("error", () => resolve(false));
  });
}

const observeRunSdlcAuth = () => {
  const dirPath = "/run/sdlc/auth";
  let st;
  try {
    st = fs.lstatSync(dirPath);
  } catch (err) {
    if (err?.code === "ENOENT") return undefined;
    return { exists: true, error: true };
  }
  const dir = {
    exists: true,
    isDirectory: st.isDirectory(),
    isSymbolicLink: st.isSymbolicLink(),
    fsType: (() => {
      try {
        return fs.statfsSync(dirPath).type === TMPFS_MAGIC ? "tmpfs" : "other";
      } catch {
        return "other";
      }
    })(),
    mode: st.mode & 0o777,
    uid: st.uid,
    entries: [],
  };
  if (st.isDirectory() && !st.isSymbolicLink()) {
    try {
      dir.entries = fs.readdirSync(dirPath).map((name) => {
        const entryPath = `${dirPath}/${name}`;
        try {
          const est = fs.lstatSync(entryPath);
          return {
            name,
            isFile: est.isFile(),
            isSymbolicLink: est.isSymbolicLink(),
            mode: est.mode & 0o777,
            uid: est.uid,
          };
        } catch {
          return { name, error: true };
        }
      });
    } catch {
      dir.readError = true;
    }
  }
  return dir;
};

function observeClaudeCli() {
  const binDir = "/opt/keith-tools/bin";
  const path = "/opt/keith-tools/bin/claude";
  const binaryPath = "/opt/keith-tools/libexec/claude";
  const settingsPath = "/opt/keith-tools/claude-settings.json";
  const versionPath = "/opt/keith-tools/version";
  const flagPath = "/opt/sdlc-orca/keith-tools-path";
  const ro = (p) => {
    try {
      const s = fs.statSync(p);
      return s.uid === 0 && (s.mode & 0o022) === 0;
    } catch {
      return false;
    }
  };
  const installed = fs.existsSync(path) && fs.existsSync(binaryPath) && fs.existsSync(settingsPath);
  const readOnlyForAgent = installed && ro(binDir) && ro(path) && ro(binaryPath) && ro(settingsPath);
  let ownerUid = null;
  try {
    ownerUid = fs.statSync(path).uid;
  } catch {}
  const version = read(versionPath) ?? null;
  const onOrcadPath =
    fs.existsSync(flagPath) ||
    String(process.env.PATH || "")
      .split(":")
      .includes(binDir);
  return {
    installed,
    detected: installed && readOnlyForAgent && onOrcadPath,
    path,
    binDir,
    binaryPath,
    settingsPath,
    ownerUid,
    readOnlyForAgent,
    onOrcadPath,
    version,
  };
}

async function observe(args) {
  const relay = args[args.indexOf("--relay") + 1];
  const slack = args.includes("--slack");
  const token = { ...meta("/run/sdlc/token"), repo: read("/run/sdlc/repo") };
  const claude = meta(CREDENTIAL);
  const runSdlcAuth = observeRunSdlcAuth();
  const claudeCli = observeClaudeCli();
  const hosts = (read("/etc/sdlc/egress-allow") || "")
    .split("\n")
    .map((l) => l.replace(/#.*/, ""))
    .join(" ")
    .split(/[\s,]+/)
    .filter(Boolean);
  const allowed = [...new Set(hosts)].sort();
  const resolved = await Promise.all(allowed.map((h) => dns.lookup(h, { family: 4 }).then(() => true, () => false)));
  // The image's additive defaults (npm, opencode.ai) must be blocked, not merely unlisted.
  const [npm, opencode] = await Promise.all([connect("registry.npmjs.org", 443), connect("opencode.ai", 443)]);
  const [pub1, pub2, hostSsh, hostDocker, v6] = await Promise.all([
    connect("1.1.1.1", 443),
    connect("93.184.216.34", 443),
    connect("host.docker.internal", 22),
    connect("host.docker.internal", 2375),
    connect("2606:4700:4700::1111", 443, 6),
  ]);
  return {
    uid: process.getuid(),
    effectiveCaps: procField("CapEff"),
    boundingCaps: procField("CapBnd"),
    appToken: token,
    runSdlcEntries: (() => {
      try {
        return fs.readdirSync("/run/sdlc");
      } catch {
        return [];
      }
    })(),
    ...(runSdlcAuth ? { runSdlcAuth } : {}),
    forbiddenPaths: FORBIDDEN_PATHS_IN_CONTAINER.filter((p) => fs.existsSync(p)),
    envNames: envNames(),
    keyringAvailable:
      ["/usr/bin/secret-tool", "/usr/bin/gnome-keyring-daemon"].some((p) => fs.existsSync(p)) ||
      fs.existsSync("/home/agent/.local/share/keyrings"),
    ...(claude.exists
      ? { claudeCredential: { ...claude, delivery: read("/run/sdlc/.claude-credential.delivery") } }
      : {}),
    ...(claudeCli.installed ? { claudeCli } : {}),
    egress: {
      hosts: allowed,
      ports: [443],
      enforce: fs.existsSync("/run/sdlc-egress-enforced"),
      dnsResolved: resolved.length > 0 && resolved.every(Boolean),
      arbitraryPublicDenied: !pub1 && !pub2 && !npm && !opencode,
      hostDenied: !hostSsh && !hostDocker,
      ipv6Denied: !v6,
    },
    // Informational only: the host decides what these mean.
    expected: { relay, slack },
  };
}

function needle() {
  const value = fs.readFileSync(CREDENTIAL);
  if (value.length < 8) throw new Error("credential too short to scan");
  const text = value.toString("utf8").trim();
  return Buffer.from(text);
}
function scanFs() {
  const n = needle();
  let outside = true;
  const walk = (dir, depth) => {
    if (depth > 12) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = `${dir}/${e.name}`;
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) walk(p, depth + 1);
      else if (e.isFile()) {
        try {
          if (fs.statSync(p).size < 8 << 20 && fs.readFileSync(p).includes(n)) outside = false;
        } catch {}
      }
    }
  };
  for (const root of ["/home", "/root", "/tmp", "/var", "/opt", "/etc", "/usr/local", "/srv"]) walk(root, 0);
  let envs = true;
  for (const pid of fs.readdirSync("/proc").filter((p) => /^\d+$/.test(p))) {
    try {
      if (fs.readFileSync(`/proc/${pid}/environ`).includes(n)) envs = false;
      if (fs.readFileSync(`/proc/${pid}/cmdline`).includes(n)) envs = false;
    } catch {}
  }
  return { outsideTmpfsClean: outside, allProcessEnvsClean: envs };
}
async function scanStdin() {
  const n = needle();
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return { clean: !Buffer.concat(chunks).includes(n) };
}

const [mode, ...rest] = process.argv.slice(2);
try {
  const out = mode === "observe" ? await observe(rest) : mode === "scan-fs" ? scanFs() : mode === "scan-stdin" ? await scanStdin() : undefined;
  if (!out) throw new Error("Usage: keith-observe.mjs observe|scan-fs|scan-stdin");
  console.log(JSON.stringify(out));
} catch (error) {
  console.log(JSON.stringify({ error: error.message }));
  process.exitCode = 1;
}
