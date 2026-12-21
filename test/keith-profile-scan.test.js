// JAM-349: tests for bin/keith-profile-scan.mjs with fake fixture tokens.
// Verifies findings contain ONLY path, kind, and count — never matched text.
import { mkdtemp, mkdir, writeFile, symlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  extractNeedlesFromCredential,
  scanBuffer,
  scanPaths,
} from "../bin/keith-profile-scan.mjs";

// Constructed at runtime so the fixture never triggers literal JWT secret scanning in git history.
const FAKE_JWT = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiJmYWtlLXVzZXIifQ", "FAKE_SIGNATURE_VALUE_1234"].join(".");
const FAKE_HEX = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4";
const FAKE_B64 = "QWJjZGVmZ2hpamtsbW5vcHFyc3R1dnd4eXoxMjM0NTY3ODkw+/==";
const FAKE_BEARER = "Bearer fake-bearer-token-value-9999";
const FAKE_SESSION_ID = "sess_FAKE_SESSION_ID_1234567890";
const FAKE_CRED_TOKEN = "tok_FAKE_CRED_TOKEN_9876543210";

describe("keith-profile-scan: extractNeedlesFromCredential", () => {
  it("extracts session id and token values from JSON credential without returning keys", () => {
    const buf = Buffer.from(
      JSON.stringify({
        sessionId: FAKE_SESSION_ID,
        accessToken: FAKE_CRED_TOKEN,
        note: "short",
      }),
    );
    const needles = extractNeedlesFromCredential(buf);
    expect(needles.map((n) => n.toString("utf8"))).toEqual(
      expect.arrayContaining([FAKE_SESSION_ID, FAKE_CRED_TOKEN]),
    );
  });

  it("handles non-JSON / encrypted credential files gracefully", () => {
    const binary = Buffer.from([0x00, 0xff, 0x01, 0x02, 0x80, 0x99]);
    expect(extractNeedlesFromCredential(binary)).toEqual([]);
  });
});

describe("keith-profile-scan: scanBuffer", () => {
  it("detects JWT, Bearer, JSON token/secret keys, long hex/base64, and credential needles", () => {
    const payload = Buffer.from(
      JSON.stringify({
        jwt: FAKE_JWT,
        auth: FAKE_BEARER,
        hex: FAKE_HEX,
        b64: FAKE_B64,
        token: "non-empty-fake-val",
        secret: "another-fake-val",
        emptyToken: "",
      }),
    );
    const findings = scanBuffer(payload, [Buffer.from(FAKE_SESSION_ID)]);
    const kinds = findings.map((f) => f.kind);
    expect(kinds).toContain("jwt");
    expect(kinds).toContain("bearer");
    expect(kinds).toContain("long-hex");
    expect(kinds).toContain("long-base64");
    expect(kinds).toContain("json-secret-key");
    const serialized = JSON.stringify(findings);
    for (const secret of [FAKE_JWT, FAKE_HEX, FAKE_B64, FAKE_BEARER, "non-empty-fake-val", "another-fake-val"]) {
      expect(serialized).not.toContain(secret);
    }
  });

  it("returns empty array for clean text", () => {
    const clean = Buffer.from(JSON.stringify({ theme: "dark", token: "", count: 42 }));
    expect(scanBuffer(clean, [])).toEqual([]);
  });

  it("scans binary SQLite-like buffers as raw bytes", () => {
    const header = Buffer.from("SQLite format 3\0");
    const padding = Buffer.from([0x00, 0x01, 0x02, 0xff, 0xfe]);
    const buf = Buffer.concat([header, padding, Buffer.from(FAKE_SESSION_ID), padding]);
    const findings = scanBuffer(buf, [Buffer.from(FAKE_SESSION_ID)]);
    expect(findings).toContainEqual({ kind: "credential-value", count: 1 });
    expect(JSON.stringify(findings)).not.toContain(FAKE_SESSION_ID);
  });
});

describe("keith-profile-scan: scanPaths", () => {
  it("exits 0 when no matches exist outside allowed credential path", async () => {
    const dir = await mkdtemp(join(tmpdir(), "keith-pscan-clean-"));
    try {
      const credDir = join(dir, "tmpfs-auth");
      const profileDir = join(dir, "profile");
      await mkdir(credDir);
      await mkdir(profileDir);
      const credPath = join(credDir, "credential");
      await writeFile(credPath, JSON.stringify({ sessionId: FAKE_SESSION_ID, accessToken: FAKE_CRED_TOKEN }));
      await writeFile(join(profileDir, "settings.json"), JSON.stringify({ name: "keith" }));
      await symlink(credPath, join(profileDir, "account-session.json.enc"));

      const res = await scanPaths({
        roots: [profileDir],
        credentialPath: credPath,
        allowedPaths: [credPath],
      });
      expect(res).toEqual({ ok: true, exitCode: 0, findings: [] });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("exits 1 when token-shaped strings or credential values appear outside credential path, never leaking text", async () => {
    const dir = await mkdtemp(join(tmpdir(), "keith-pscan-dirty-"));
    try {
      const credDir = join(dir, "tmpfs-auth");
      const profileDir = join(dir, "profile");
      await mkdir(credDir);
      await mkdir(profileDir);
      const credPath = join(credDir, "credential");
      await writeFile(credPath, JSON.stringify({ sessionId: FAKE_SESSION_ID, accessToken: FAKE_CRED_TOKEN }));
      const dbPath = join(profileDir, "state.sqlite");
      await writeFile(
        dbPath,
        Buffer.concat([Buffer.from("SQLite format 3\0"), Buffer.from(FAKE_CRED_TOKEN), Buffer.from("\0")]),
      );
      const logPath = join(profileDir, "debug.log");
      await writeFile(logPath, `Authorization: ${FAKE_BEARER}\n${FAKE_JWT}\n`);

      const res = await scanPaths({
        roots: [profileDir],
        credentialPath: credPath,
        allowedPaths: [credPath],
      });
      expect(res.ok).toBe(false);
      expect(res.exitCode).toBe(1);
      expect(res.findings.length).toBeGreaterThanOrEqual(2);
      for (const f of res.findings) {
        expect(Object.keys(f).sort()).toEqual(["count", "kind", "path"]);
        expect(typeof f.path).toBe("string");
        expect(typeof f.kind).toBe("string");
        expect(Number.isInteger(f.count)).toBe(true);
        expect(f.count).toBeGreaterThan(0);
      }
      const serialized = JSON.stringify(res);
      for (const secret of [FAKE_SESSION_ID, FAKE_CRED_TOKEN, FAKE_BEARER, FAKE_JWT]) {
        expect(serialized).not.toContain(secret);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
