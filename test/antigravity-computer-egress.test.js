// @ts-check
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  dockerRunArgs,
  credentialPlan,
  antigravityModeFromEnv,
  validateWorkspaceContainer,
} from "../src/commands/recipe.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const SLICE_A_PATCH = join(REPO_ROOT, "patches/jam381-slice-a/image.patch");
const REPO = "JamesMillerBlog/agent-tools";
const WS_INSTANCE = "ws-jam-397-a1b2c3d4";
const WS_CONTAINER = `orca-mac-docker-${WS_INSTANCE}`;

const cleanups = [];
let imageDirCache = null;

afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

function getImageDir() {
  if (imageDirCache) return imageDirCache;
  if (existsSync(join(REPO_ROOT, "image/egress-allow-antigravity"))) {
    imageDirCache = REPO_ROOT;
    return imageDirCache;
  }
  if (!existsSync(SLICE_A_PATCH)) {
    throw new Error(`Missing Slice A image patch: ${SLICE_A_PATCH}`);
  }
  const dir = mkdtempSync(join(tmpdir(), "jam381-c-img-"));
  cleanups.push(dir);
  cpSync(join(REPO_ROOT, "image"), join(dir, "image"), { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["apply", "--check", SLICE_A_PATCH], { cwd: dir });
  execFileSync("git", ["apply", SLICE_A_PATCH], { cwd: dir });
  imageDirCache = dir;
  return imageDirCache;
}

describe("REQ-AGC-1: per-workspace antigravity placement decision (no shared named computer)", () => {
  it("REQ-AGC-1 enables antigravity mode only for workspace placements with SDLC_AGENT_HARNESS=antigravity and gemini-neon/gemini-helium, failing closed on invalid values or persistent profiles", () => {
    expect(typeof antigravityModeFromEnv).toBe("function");
    expect(
      antigravityModeFromEnv(
        { SDLC_AGENT_HARNESS: "antigravity", SDLC_AGENT_MODEL: "gemini-neon" },
        WS_INSTANCE,
      ),
    ).toBe(true);
    expect(
      antigravityModeFromEnv(
        { SDLC_AGENT_HARNESS: "antigravity", SDLC_AGENT_MODEL: "gemini-helium" },
        WS_INSTANCE,
      ),
    ).toBe(true);
    expect(antigravityModeFromEnv({}, WS_INSTANCE)).toBe(false);
    expect(antigravityModeFromEnv({ SDLC_AGENT_HARNESS: "pi" }, WS_INSTANCE)).toBe(false);

    expect(() =>
      antigravityModeFromEnv({ SDLC_AGENT_HARNESS: "unknown" }, WS_INSTANCE),
    ).toThrow(/harness|unsupported/i);
    expect(() =>
      antigravityModeFromEnv(
        { SDLC_AGENT_HARNESS: "antigravity", SDLC_AGENT_MODEL: "opencode/glm-5.3" },
        WS_INSTANCE,
      ),
    ).toThrow(/model/i);
    expect(() =>
      antigravityModeFromEnv(
        { SDLC_AGENT_HARNESS: "antigravity", SDLC_AGENT_MODEL: "gemini-neon" },
        "computer",
      ),
    ).toThrow(/persistent|workspace/i);
  });
});

describe("REQ-AGC-2: dockerRunArgs sets SDLC_EGRESS_BASE and tmpfs only for antigravity workspace placements", () => {
  it("REQ-AGC-2 passes SDLC_EGRESS_BASE=/etc/sdlc/egress-allow-antigravity and tmpfs with zero host binds for antigravity workspaces only", () => {
    const agArgs = dockerRunArgs({
      name: WS_CONTAINER,
      instance: WS_INSTANCE,
      repo: REPO,
      image: "img",
      publicKey: "k",
      ticket: "JAM-397",
      harness: "antigravity",
    });
    expect(agArgs).toContain("SDLC_EGRESS_BASE=/etc/sdlc/egress-allow-antigravity");
    expect(agArgs.join(" ")).toMatch(/--tmpfs\s+\/run\/sdlc\/antigravity:.*size=64m/);
    expect(agArgs).toContain("dev.sdlc.harness=antigravity");
    expect(agArgs).not.toContain("--mount");

    expect(() =>
      dockerRunArgs({
        name: WS_CONTAINER,
        instance: WS_INSTANCE,
        repo: REPO,
        image: "img",
        publicKey: "k",
        ticket: "JAM-397",
        harness: "antigravity",
        mounts: [{ source: "/host/secret", target: "/work/secret", readonly: true }],
      }),
    ).toThrow(/bind|mount/i);

    const defaultArgs = dockerRunArgs({
      name: WS_CONTAINER,
      instance: WS_INSTANCE,
      repo: REPO,
      image: "img",
      publicKey: "k",
      ticket: "JAM-397",
    });
    expect(defaultArgs.some((a) => String(a).startsWith("SDLC_EGRESS_BASE="))).toBe(false);
    expect(defaultArgs.join(" ")).not.toContain("/run/sdlc/antigravity");
    expect(credentialPlan(WS_INSTANCE, { harness: "antigravity" }).providerKey).toBe(false);
  });
});

describe("REQ-AGC-3: validateWorkspaceContainer enforces per-workspace egress, tmpfs, and zero-bind isolation", () => {
  it("REQ-AGC-3 allows antigravity egress+tmpfs only for antigravity workspaces and refuses SDLC_EGRESS_ALLOW_HOSTS or host binds", () => {
    expect(typeof validateWorkspaceContainer).toBe("function");
    const id = "a".repeat(64);
    const makeInfo = ({ env, tmpfs = { "/run/sdlc": "rw" }, mounts = [], harnessLabel }) => ({
      Name: `/${WS_CONTAINER}`,
      Id: id,
      Config: {
        Labels: {
          "dev.sdlc.recipe": "mac-docker",
          "dev.sdlc.instance": WS_INSTANCE,
          "dev.sdlc.repo": REPO,
          ...(harnessLabel ? { "dev.sdlc.harness": harnessLabel } : {}),
        },
        Env: env,
      },
      Mounts: mounts,
      HostConfig: {
        Tmpfs: tmpfs,
      },
    });

    expect(() =>
      validateWorkspaceContainer(
        makeInfo({
          env: ["SDLC_EGRESS=enforce", "SDLC_EGRESS_BASE=/etc/sdlc/egress-allow-antigravity"],
          tmpfs: { "/run/sdlc": "rw", "/run/sdlc/antigravity": "rw,size=64m" },
          harnessLabel: "antigravity",
        }),
        { expectedId: id, harness: "antigravity" },
      ),
    ).not.toThrow();

    // Default workspace must refuse antigravity egress base and antigravity tmpfs
    expect(() =>
      validateWorkspaceContainer(
        makeInfo({
          env: ["SDLC_EGRESS=enforce", "SDLC_EGRESS_BASE=/etc/sdlc/egress-allow-antigravity"],
          tmpfs: { "/run/sdlc": "rw" },
        }),
        { expectedId: id },
      ),
    ).toThrow(/egress/i);

    expect(() =>
      validateWorkspaceContainer(
        makeInfo({
          env: ["SDLC_EGRESS=enforce"],
          tmpfs: { "/run/sdlc": "rw", "/run/sdlc/antigravity": "rw,size=64m" },
        }),
        { expectedId: id },
      ),
    ).toThrow(/tmpfs|antigravity/i);

    // Antigravity workspace must refuse SDLC_EGRESS_ALLOW_HOSTS and host binds
    expect(() =>
      validateWorkspaceContainer(
        makeInfo({
          env: [
            "SDLC_EGRESS=enforce",
            "SDLC_EGRESS_BASE=/etc/sdlc/egress-allow-antigravity",
            "SDLC_EGRESS_ALLOW_HOSTS=evil.invalid",
          ],
          tmpfs: { "/run/sdlc": "rw", "/run/sdlc/antigravity": "rw,size=64m" },
          harnessLabel: "antigravity",
        }),
        { expectedId: id, harness: "antigravity" },
      ),
    ).toThrow(/egress/i);

    expect(() =>
      validateWorkspaceContainer(
        makeInfo({
          env: ["SDLC_EGRESS=enforce", "SDLC_EGRESS_BASE=/etc/sdlc/egress-allow-antigravity"],
          tmpfs: { "/run/sdlc": "rw", "/run/sdlc/antigravity": "rw,size=64m" },
          mounts: [{ Type: "bind", Source: "/host", Destination: "/work/h" }],
          harnessLabel: "antigravity",
        }),
        { expectedId: id, harness: "antigravity" },
      ),
    ).toThrow(/bind|mount/i);
  });
});

describe("REQ-AGC-4: entrypoint.sh enforces closed SDLC_EGRESS_BASE whitelist", () => {
  it("REQ-AGC-4 accepts only /etc/sdlc/egress-allow or /etc/sdlc/egress-allow-antigravity and fails closed on any other value", () => {
    const ep = readFileSync(
      join(REPO_ROOT, "recipes/mac-docker/entrypoint.sh"),
      "utf8",
    );
    expect(ep).toContain("/etc/sdlc/egress-allow-antigravity");
    expect(ep).toContain("unsupported SDLC_EGRESS_BASE");
    const chk = spawnSync("sh", ["-n", join(REPO_ROOT, "recipes/mac-docker/entrypoint.sh")], {
      encoding: "utf8",
    });
    expect(chk.status).toBe(0);
  });
});

describe("REQ-AGC-5: two-way egress separation in image/egress-allow-antigravity and image/egress-allow", () => {
  it("REQ-AGC-5 keeps opencode.ai, storage.googleapis.com, and wildcards out of antigravity egress and keeps antigravity API hosts out of default egress", () => {
    const dir = getImageDir();
    const agAllow = readFileSync(
      join(dir, "image/egress-allow-antigravity"),
      "utf8",
    );
    const defaultAllow = readFileSync(join(dir, "image/egress-allow"), "utf8");
    const df = readFileSync(join(dir, "image/Dockerfile"), "utf8");
    expect(agAllow).not.toContain("opencode.ai");
    expect(agAllow).not.toContain("storage.googleapis.com");
    expect(agAllow).not.toContain("*");
    expect(agAllow).toMatch(/googleapis\.com/);
    expect(defaultAllow).not.toContain("cloudcode-pa.googleapis.com");
    expect(df).toContain("image/egress-allow-antigravity");
    expect(df).toContain("/etc/sdlc/egress-allow-antigravity");
  });
});
