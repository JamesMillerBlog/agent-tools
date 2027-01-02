// @ts-check
import { createPublicKey } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { contractAuthority } from "../src/lib/contract-authority.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const CRED_PATH = join(REPO_ROOT, "rules/planner-credential.json");

describe("REQ-PLNCRED-1: rules/planner-credential.json holds a valid ES256 public JWK with zero private key material", () => {
  it("REQ-PLNCRED-1 validates rules/planner-credential.json schema, P-256 public coordinates, absence of d, and contractAuthority loading", async () => {
    expect(existsSync(CRED_PATH)).toBe(true);
    const raw = readFileSync(CRED_PATH, "utf8");
    expect(raw).not.toContain("PRIVATE KEY");
    const cred = JSON.parse(raw);

    expect(Object.keys(cred).sort()).toEqual(["keyId", "publicKeyJwk", "v"]);
    expect(cred.v).toBe(1);
    expect(typeof cred.keyId).toBe("string");
    expect(cred.keyId.trim().length).toBeGreaterThan(0);

    const jwk = cred.publicKeyJwk;
    expect(jwk.kty).toBe("EC");
    expect(jwk.crv).toBe("P-256");
    expect(jwk.alg).toBe("ES256");
    expect(jwk.x).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(jwk.y).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect("d" in jwk).toBe(false);
    expect(() => createPublicKey({ key: jwk, format: "jwk" })).not.toThrow();

    // Verify contractAuthority parses rules/planner-credential.json into a non-null plannerCredential
    const b64 = (obj) => ({
      type: "file",
      encoding: "base64",
      content: Buffer.from(typeof obj === "string" ? obj : JSON.stringify(obj), "utf8").toString("base64"),
    });
    const baseSha = "a".repeat(40);
    const authority = await contractAuthority("JamesMillerBlog/agent-tools", {
      base: baseSha,
      api: async (path) => {
        if (path.includes("rules/contract-grants.json")) {
          return b64(readFileSync(join(REPO_ROOT, "rules/contract-grants.json"), "utf8"));
        }
        if (path.includes("rules/grant-credential.json")) {
          return b64(readFileSync(join(REPO_ROOT, "rules/grant-credential.json"), "utf8"));
        }
        if (path.includes("rules/planner-credential.json")) {
          return b64(raw);
        }
        if (path.includes(".sdlc/protected-paths")) {
          return b64(readFileSync(join(REPO_ROOT, ".sdlc/protected-paths"), "utf8"));
        }
        if (path.endsWith("/issues/115")) {
          return { number: 115 };
        }
        if (path.includes("/issues/115/comments")) {
          return [];
        }
        throw new Error(`unexpected path: ${path}`);
      },
    });
    expect(authority.plannerCredential).toEqual(cred);
  });
});
