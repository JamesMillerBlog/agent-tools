// @ts-check
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { afterAll, describe, expect, it } from "vitest";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const PATCH_PATH = join(REPO_ROOT, "patches/jam381-slice-a/image.patch");
const SWITCH_SCRIPT = join(REPO_ROOT, "scripts/switch-on-jam381.mjs");

const EXPECTED_TARGETS = {
  x64: {
    url: "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.4-4620199824064512/linux-x64/cli_linux_x64.tar.gz",
    sha256: "67034c90fbd89a50bf474a1031c2aef8a4af9233ee9bab085a103636cd417ff0",
  },
  arm64: {
    url: "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.4-4620199824064512/linux-arm/cli_linux_arm64.tar.gz",
    sha256: "eeade1b2b4f13bb950c1eceea202ba3ed3476ddc09a356ee442c711293361564",
  },
};

const cleanups = [];
let patchedDirCache = null;

afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

/** Build a deterministic ustar tar.gz buffer in memory (no network or tar CLI). */
function makeTarGz(entries) {
  const blocks = [];
  for (const { name, content, mode = 0o755, typeflag = "0" } of entries) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
    const hdr = Buffer.alloc(512, 0);
    hdr.write(name, 0, Math.min(name.length, 100), "utf8");
    hdr.write(mode.toString(8).padStart(7, "0") + "\0", 100, 8, "ascii");
    hdr.write("0000000\0", 108, 8, "ascii");
    hdr.write("0000000\0", 116, 8, "ascii");
    hdr.write(data.length.toString(8).padStart(11, "0") + "\0", 124, 12, "ascii");
    hdr.write("00000000000\0", 136, 12, "ascii");
    hdr.fill(0x20, 148, 156);
    hdr.write(typeflag, 156, 1, "ascii");
    hdr.write("ustar\0", 257, 6, "ascii");
    hdr.write("00", 263, 2, "ascii");
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += hdr[i];
    hdr.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii");
    blocks.push(hdr);
    if (data.length > 0) {
      blocks.push(data);
      const rem = data.length % 512;
      if (rem !== 0) blocks.push(Buffer.alloc(512 - rem, 0));
    }
  }
  blocks.push(Buffer.alloc(1024, 0));
  return gzipSync(Buffer.concat(blocks));
}

function getPatchedDir() {
  if (patchedDirCache) return patchedDirCache;
  const liveDf = readFileSync(join(REPO_ROOT, "image/Dockerfile"), "utf8");
  if (liveDf.includes("install-antigravity.mjs")) {
    patchedDirCache = REPO_ROOT;
    return patchedDirCache;
  }
  if (!existsSync(PATCH_PATH)) {
    throw new Error(`Missing required prepared patch: ${PATCH_PATH}`);
  }
  const dir = mkdtempSync(join(tmpdir(), "jam381-a-"));
  cleanups.push(dir);
  for (const d of ["image", "src", "scripts", "test"]) {
    if (existsSync(join(REPO_ROOT, d))) {
      cpSync(join(REPO_ROOT, d), join(dir, d), { recursive: true });
    }
  }
  writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module" }));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["apply", "--check", PATCH_PATH], { cwd: dir });
  execFileSync("git", ["apply", PATCH_PATH], { cwd: dir });
  patchedDirCache = dir;
  return patchedDirCache;
}

describe("REQ-AGA-1: pinned agy 1.6.4 per-arch HTTPS tar.gz targets", () => {
  it("REQ-AGA-1 pins VERSION 1.6.4 with real HTTPS tar.gz URLs and SHA-256 TARGETS for x64 and arm64", async () => {
    const mod = await import("../src/lib/antigravity-install.js");
    expect(mod.VERSION).toBe("1.6.4");
    expect(mod.TARGETS).toBeTruthy();
    for (const arch of ["x64", "arm64"]) {
      const t = mod.TARGETS[arch];
      expect(t, arch).toBeTruthy();
      expect(t.url).toBe(EXPECTED_TARGETS[arch].url);
      expect(t.url).toMatch(/^https:\/\//);
      expect(t.url).not.toMatch(/npmjs\.org|registry\.npm/i);
      expect(t.sha256).toBe(EXPECTED_TARGETS[arch].sha256);
      expect(t.format).toBe("tar.gz");
    }
    expect(mod.TARGETS.x64.sha256).not.toBe(mod.TARGETS.arm64.sha256);
  });
});

describe("REQ-AGA-2: installAntigravity verifies tar.gz SHA-256 and extracts single antigravity file to agy 0755", () => {
  it("REQ-AGA-2 verifies archive SHA-256 and atomically installs extracted antigravity binary at destDir/agy mode 0755 on x64 and arm64", async () => {
    const mod = await import("../src/lib/antigravity-install.js");
    const fakeBin = Buffer.from("#!/bin/sh\necho 1.6.4\n", "utf8");
    const archive = makeTarGz([{ name: "antigravity", content: fakeBin }]);
    const sha = createHash("sha256").update(archive).digest("hex");
    for (const arch of ["x64", "arm64"]) {
      const dest = mkdtempSync(join(tmpdir(), `aga2-${arch}-`));
      cleanups.push(dest);
      await mod.installAntigravity({
        destDir: dest,
        arch,
        targets: {
          [arch]: { url: `https://releases.example.invalid/agy-1.6.4-${arch}.tar.gz`, sha256: sha, format: "tar.gz" },
        },
        fetchImpl: async () => ({ ok: true, status: 200, arrayBuffer: async () => archive }),
      });
      const installed = join(dest, "agy");
      expect(existsSync(installed)).toBe(true);
      expect(statSync(installed).mode & 0o777).toBe(0o755);
      expect(readFileSync(installed, "utf8")).toBe(fakeBin.toString("utf8"));
    }
  });
});

describe("REQ-AGA-3: fail closed on SHA-256 mismatch or invalid archive contents", () => {
  it("REQ-AGA-3 rejects digest mismatch, wrong member name, extra members, and path traversal leaving dest clean", async () => {
    const mod = await import("../src/lib/antigravity-install.js");
    const dest = mkdtempSync(join(tmpdir(), "aga3-"));
    cleanups.push(dest);

    const goodArchive = makeTarGz([{ name: "antigravity", content: "bin" }]);
    await expect(
      mod.installAntigravity({
        destDir: dest,
        arch: "x64",
        targets: {
          x64: { url: "https://releases.example.invalid/agy.tar.gz", sha256: "a".repeat(64), format: "tar.gz" },
        },
        fetchImpl: async () => ({ ok: true, status: 200, arrayBuffer: async () => goodArchive }),
      }),
    ).rejects.toThrow(/sha256|digest|mismatch/i);

    const badCases = [
      makeTarGz([{ name: "wrong-name", content: "bin" }]),
      makeTarGz([
        { name: "antigravity", content: "bin" },
        { name: "extra", content: "x" },
      ]),
      makeTarGz([{ name: "../antigravity", content: "bin" }]),
    ];
    for (const badArchive of badCases) {
      const sha = createHash("sha256").update(badArchive).digest("hex");
      await expect(
        mod.installAntigravity({
          destDir: dest,
          arch: "x64",
          targets: {
            x64: { url: "https://releases.example.invalid/agy.tar.gz", sha256: sha, format: "tar.gz" },
          },
          fetchImpl: async () => ({ ok: true, status: 200, arrayBuffer: async () => badArchive }),
        }),
      ).rejects.toThrow(/member|entry|archive|antigravity|path|single|invalid/i);
    }
    expect(existsSync(join(dest, "agy"))).toBe(false);
  });
});

describe("REQ-AGA-4: fail closed on unsupported arch, prototype keys, non-HTTPS, or non-2xx", () => {
  it("REQ-AGA-4 refuses bad arch, prototype keys, http URL, and HTTP 404 with nothing installed", async () => {
    const mod = await import("../src/lib/antigravity-install.js");
    const dest = mkdtempSync(join(tmpdir(), "aga4-"));
    cleanups.push(dest);
    const fakeFetch = async () => ({ ok: true, status: 200, arrayBuffer: async () => Buffer.from("x") });

    for (const badArch of ["mips", "constructor", "__proto__", "toString"]) {
      await expect(
        mod.installAntigravity({ destDir: dest, arch: badArch, fetchImpl: fakeFetch }),
      ).rejects.toThrow(/arch|unsupported/i);
    }
    await expect(
      mod.installAntigravity({
        destDir: dest,
        arch: "x64",
        targets: { x64: { url: "http://insecure.example.invalid/agy.tar.gz", sha256: "a".repeat(64), format: "tar.gz" } },
        fetchImpl: fakeFetch,
      }),
    ).rejects.toThrow(/https/i);
    await expect(
      mod.installAntigravity({
        destDir: dest,
        arch: "x64",
        targets: { x64: { url: "https://releases.example.invalid/agy.tar.gz", sha256: "a".repeat(64), format: "tar.gz" } },
        fetchImpl: async () => ({ ok: false, status: 404, arrayBuffer: async () => Buffer.alloc(0) }),
      }),
    ).rejects.toThrow(/404|http/i);
    expect(existsSync(join(dest, "agy"))).toBe(false);
  });
});

describe("REQ-AGA-5: prepared image patch and switch-on script", () => {
  it("REQ-AGA-5 wires Dockerfile and test-image.sh via prepared patch and provides safe switch-on script", async () => {
    const dir = getPatchedDir();
    const df = readFileSync(join(dir, "image/Dockerfile"), "utf8");
    expect(df).toContain("image/install-antigravity.mjs");
    expect(df).toContain("rm -f /tmp/install-antigravity.mjs");
    const ti = readFileSync(join(dir, "image/test-image.sh"), "utf8");
    expect(ti).toContain("agy --version");
    expect(ti).toContain("1.6.4");

    expect(existsSync(SWITCH_SCRIPT)).toBe(true);
    const swSrc = readFileSync(SWITCH_SCRIPT, "utf8");
    expect(swSrc).not.toMatch(/git\s+push|--admin|--bypass|--force/);
    const sw = await import(pathToFileURL(SWITCH_SCRIPT).href);
    const inCont = await sw.runSwitchOn({
      cwd: REPO_ROOT,
      patchPath: PATCH_PATH,
      apply: true,
      insideContainer: true,
    });
    expect(inCont.ok).toBe(false);
    expect(inCont.code).toBe("CONTAINER_REFUSED");
  });
});

describe("REQ-AGA-6: minimal credential, egress, and dual-model start bootstrap", () => {
  it("REQ-AGA-6 provides tmpfs credential wrapper, closed SDLC_EGRESS_BASE whitelist, egress-allow-antigravity, and dual-model start check for gemini-neon and gemini-helium", async () => {
    const prov = await import("../src/lib/antigravity-provider.js");
    expect(prov.ANTIGRAVITY_TMPFS_MOUNT).toMatch(/\/run\/sdlc\/antigravity:.*size=64m/);
    expect(prov.ANTIGRAVITY_BOOTSTRAP_WRITE).toMatch(/tmpfs/);
    expect(prov.ANTIGRAVITY_BOOTSTRAP_WRITE).toContain("0400");
    const wrapper = prov.renderAntigravityWrapper();
    expect(wrapper).toMatch(/^#!\/bin\/sh/);
    expect(wrapper).toContain("/run/sdlc/antigravity/credential");
    expect(wrapper).toContain("XDG_CONFIG_HOME=/run/sdlc/antigravity");
    expect(wrapper).not.toMatch(/export\s+(GEMINI_API_KEY|GOOGLE_API_KEY|ANTIGRAVITY_TOKEN)/);

    const seen = [];
    const okRes = await prov.bootstrapStartCheck({
      runModel: async (model) => {
        seen.push(model);
        return { ok: true, output: "OK" };
      },
    });
    expect(okRes.ok).toBe(true);
    expect(seen).toEqual(["gemini-neon", "gemini-helium"]);

    const failRes = await prov.bootstrapStartCheck({
      runModel: async (model) => ({ ok: model !== "gemini-helium", output: model === "gemini-helium" ? "err" : "OK" }),
    });
    expect(failRes.ok).toBe(false);
    expect(failRes.failedModel).toBe("gemini-helium");

    const epPath = join(REPO_ROOT, "recipes/mac-docker/entrypoint.sh");
    const ep = readFileSync(epPath, "utf8");
    expect(ep).toContain("/etc/sdlc/egress-allow-antigravity");
    expect(ep).toContain("unsupported SDLC_EGRESS_BASE");
    expect(spawnSync("sh", ["-n", epPath], { encoding: "utf8" }).status).toBe(0);

    const dir = getPatchedDir();
    const allow = readFileSync(join(dir, "image/egress-allow-antigravity"), "utf8");
    const hosts = allow
      .split(/\r?\n/)
      .map((l) => l.replace(/#.*/, "").trim())
      .filter(Boolean);
    expect(hosts.length).toBeGreaterThanOrEqual(2);
    expect(hosts).not.toContain("opencode.ai");
    expect(hosts).not.toContain("storage.googleapis.com");
    expect(hosts.every((h) => !h.includes("*"))).toBe(true);
    const df = readFileSync(join(dir, "image/Dockerfile"), "utf8");
    expect(df).toContain("image/egress-allow-antigravity");
  });
});
