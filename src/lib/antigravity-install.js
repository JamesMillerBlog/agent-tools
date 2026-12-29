// @ts-check
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

export const VERSION = "1.6.4";

export const TARGETS = Object.freeze({
  x64: Object.freeze({
    url: "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.4-4620199824064512/linux-x64/cli_linux_x64.tar.gz",
    sha256: "67034c90fbd89a50bf474a1031c2aef8a4af9233ee9bab085a103636cd417ff0",
    sha512:
      "ec5844c3130cd78b9ccdb10ec9bf6f6ec960933b4cc3efe7c23c6a80b4635591d2a4b3cc9d8e25c5afe0b60adddca3452cbea67112bade42f09240ad5e1d3272",
    format: "tar.gz",
  }),
  arm64: Object.freeze({
    url: "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.4-4620199824064512/linux-arm/cli_linux_arm64.tar.gz",
    sha256: "eeade1b2b4f13bb950c1eceea202ba3ed3476ddc09a356ee442c711293361564",
    sha512:
      "4ccca64dd7eb8aafcc0513350f4d7f3b46c71c2a71751eca329a0c492b4c59fe627d9e741786dcba0fb02c70143747392eb1380573ce0629690868afee409265",
    format: "tar.gz",
  }),
});

const SHA256_RE = /^[0-9a-f]{64}$/i;
const SHA512_RE = /^[0-9a-f]{128}$/i;
const EXPECTED_MEMBER = "antigravity";

/**
 * Parse a ustar tar header field up to the first NUL byte.
 * @param {Buffer} buf
 * @param {number} start
 * @param {number} end
 */
function readAsciiField(buf, start, end) {
  const slice = buf.subarray(start, end);
  const nul = slice.indexOf(0);
  const trimmed = nul === -1 ? slice : slice.subarray(0, nul);
  return trimmed.toString("utf8");
}

/**
 * Validate a tar header checksum (bytes 148..156 treated as ASCII spaces).
 * @param {Buffer} hdr
 */
function verifyTarChecksum(hdr) {
  const raw = readAsciiField(hdr, 148, 156).trim();
  if (!/^[0-7]+$/.test(raw)) {
    throw new Error("Invalid archive header checksum");
  }
  const expected = Number.parseInt(raw, 8);
  let actual = 0;
  for (let i = 0; i < 512; i++) {
    actual += i >= 148 && i < 156 ? 0x20 : hdr[i];
  }
  if (actual !== expected) {
    throw new Error("Invalid archive header checksum mismatch");
  }
}

/**
 * Decompress a tar.gz buffer and extract the single regular file member named `antigravity`.
 * Fails closed on wrong member name, extra members, symlinks, non-regular entries, or path tricks.
 * @param {Buffer} archive
 * @returns {Buffer}
 */
function extractSingleAntigravity(archive) {
  let tar;
  try {
    tar = gunzipSync(archive);
  } catch (err) {
    throw new Error(`Invalid tar.gz archive: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (tar.length < 512 || tar.length % 512 !== 0) {
    throw new Error("Invalid tar archive length");
  }

  /** @type {Array<{ name: string, data: Buffer }>} */
  const entries = [];
  let offset = 0;
  while (offset + 512 <= tar.length) {
    const hdr = tar.subarray(offset, offset + 512);
    let allZero = true;
    for (let i = 0; i < 512; i++) {
      if (hdr[i] !== 0) {
        allZero = false;
        break;
      }
    }
    if (allZero) break;

    verifyTarChecksum(hdr);
    const name = readAsciiField(hdr, 0, 100);
    const prefix = readAsciiField(hdr, 345, 500);
    const fullName = prefix ? `${prefix}/${name}` : name;
    const typeflag = String.fromCharCode(hdr[156]);
    const sizeRaw = readAsciiField(hdr, 124, 136).trim();
    if (!/^[0-7]*$/.test(sizeRaw)) {
      throw new Error(`Invalid archive member size for ${fullName}`);
    }
    const size = sizeRaw ? Number.parseInt(sizeRaw, 8) : 0;

    if (
      !fullName ||
      fullName.includes("..") ||
      fullName.startsWith("/") ||
      fullName.includes("\\") ||
      fullName.includes("\0")
    ) {
      throw new Error(`Invalid archive member path: ${fullName}`);
    }
    if (typeflag !== "0" && typeflag !== "\0") {
      throw new Error(`Invalid archive member type for ${fullName}: ${typeflag}`);
    }
    if (fullName !== EXPECTED_MEMBER) {
      throw new Error(`Unexpected archive member: ${fullName}; expected single ${EXPECTED_MEMBER}`);
    }

    const dataStart = offset + 512;
    const dataEnd = dataStart + size;
    const nextOffset = dataStart + Math.ceil(size / 512) * 512;
    if (dataEnd > tar.length || nextOffset > tar.length) {
      throw new Error(`Truncated archive member: ${fullName}`);
    }

    entries.push({ name: fullName, data: tar.subarray(dataStart, dataEnd) });
    if (entries.length > 1) {
      throw new Error(`Archive must contain a single ${EXPECTED_MEMBER} member`);
    }
    offset = nextOffset;
  }

  if (entries.length !== 1) {
    throw new Error(`Archive must contain exactly one ${EXPECTED_MEMBER} member (found ${entries.length})`);
  }
  return entries[0].data;
}

/**
 * Download, verify, and atomically install the pinned Antigravity CLI binary as `destDir/agy` (0755).
 * @param {{
 *   destDir: string,
 *   arch: string,
 *   targets?: Record<string, { url: string, sha256: string, sha512?: string, format?: string }>,
 *   fetchImpl?: typeof fetch,
 * }} opts
 */
export async function installAntigravity({ destDir, arch, targets = TARGETS, fetchImpl = fetch }) {
  if (typeof arch !== "string" || !targets || !Object.prototype.hasOwnProperty.call(targets, arch)) {
    throw new Error(`Unsupported architecture: ${String(arch)}`);
  }
  const target = targets[arch];
  if (!target || typeof target.url !== "string" || !target.url.startsWith("https://")) {
    throw new Error(`Refusing non-HTTPS URL for arch ${arch}`);
  }
  if (typeof target.sha256 !== "string" || !SHA256_RE.test(target.sha256)) {
    throw new Error(`Invalid sha256 digest pin for arch ${arch}`);
  }
  if (target.sha512 !== undefined && (typeof target.sha512 !== "string" || !SHA512_RE.test(target.sha512))) {
    throw new Error(`Invalid sha512 digest pin for arch ${arch}`);
  }
  if (target.format !== undefined && target.format !== "tar.gz") {
    throw new Error(`Unsupported archive format for arch ${arch}: ${String(target.format)}`);
  }

  const maxRedirects = 5;
  let currentUrl = target.url;
  let res;
  for (let redirects = 0; ; redirects++) {
    res = await fetchImpl(currentUrl, { redirect: "manual" });
    if (!res) {
      throw new Error("HTTP download failed with status unknown");
    }
    if (res.status >= 300 && res.status < 400) {
      if (redirects >= maxRedirects) {
        throw new Error(`Too many redirects (max ${maxRedirects})`);
      }
      const location =
        res.headers && typeof res.headers.get === "function" ? res.headers.get("location") : undefined;
      if (!location) {
        throw new Error(`HTTP redirect ${res.status} missing Location header`);
      }
      let nextUrl;
      try {
        nextUrl = new URL(location, currentUrl);
      } catch {
        throw new Error(`Invalid redirect Location URL: ${location}`);
      }
      if (nextUrl.protocol !== "https:") {
        throw new Error(`Refusing non-HTTPS redirect URL: ${nextUrl.toString()}`);
      }
      currentUrl = nextUrl.toString();
      continue;
    }
    break;
  }
  if (!res.ok) {
    throw new Error(`HTTP download failed with status ${res.status}`);
  }
  const archive = Buffer.from(await res.arrayBuffer());

  const actualSha256 = createHash("sha256").update(archive).digest("hex");
  if (actualSha256 !== target.sha256.toLowerCase()) {
    throw new Error(`SHA-256 digest mismatch: expected ${target.sha256}, got ${actualSha256}`);
  }
  if (target.sha512) {
    const actualSha512 = createHash("sha512").update(archive).digest("hex");
    if (actualSha512 !== target.sha512.toLowerCase()) {
      throw new Error(`SHA-512 digest mismatch: expected ${target.sha512}, got ${actualSha512}`);
    }
  }

  const binary = extractSingleAntigravity(archive);
  mkdirSync(destDir, { recursive: true });
  const finalPath = join(destDir, "agy");
  const tmpPath = join(destDir, `.agy.tmp.${process.pid}.${randomBytes(6).toString("hex")}`);
  try {
    writeFileSync(tmpPath, binary, { mode: 0o600 });
    chmodSync(tmpPath, 0o755);
    renameSync(tmpPath, finalPath);
  } catch (err) {
    rmSync(tmpPath, { force: true });
    throw err;
  }
  return { path: finalPath, version: VERSION, arch, sha256: actualSha256 };
}
