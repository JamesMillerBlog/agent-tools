// @ts-check
import { createHash, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  formatContractGateAnnotations,
  parseContractGateAnnotations,
  checkNoLockedPaths,
  evaluateContractAsGrant,
} from "../src/lib/contract-as-grant.js";
import { evaluateContractGate } from "../src/lib/contract-gate.js";
import {
  canonicalContract,
  contractGrantPayload,
  LOCKED,
} from "../src/lib/contract-format.js";
import { encodeContractGrant } from "../src/lib/contract-grant.js";
import { parseContract } from "../src/lib/proof-contract.js";
import { makeAuthenticator, b64u, sha256 } from "./fixtures/soft-authenticator.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const REPO = "JamesMillerBlog/agent-tools";
const TICKET = "JAM-398";
const BASE_SHA = "b".repeat(40);
const HEAD_SHA = "a".repeat(40);
const NOW = Date.parse("2026-12-31T12:00:00.000Z");
const APPROVED_AT = "2026-12-31T06:00:00.000Z";
const EXP_VALID = "2027-01-01T05:00:00.000Z";
const TEST_PATH = "test/agents-config.test.js";
const TEST_BYTES = Buffer.from('import { it, expect } from "vitest"; it("ok", () => expect(1).toBe(1));\n', "utf8");
const TEST_SHA = createHash("sha256").update(TEST_BYTES).digest("hex");

function toNoticeAnnotations(lines) {
  return lines.map((line) => {
    const m = /^::notice title=([^:]+)::([\s\S]+)$/.exec(line);
    if (!m) throw new Error(`unexpected annotation line: ${line}`);
    return { annotation_level: "notice", title: m[1], message: m[2] };
  });
}

describe("REQ-RFGF-1: contract-gate annotations carry and validate optional restrictedFiles", () => {
  it("REQ-RFGF-1 round-trips single-part and multipart annotations with restrictedFiles and fails closed on globs, non-locked paths, or allowedFiles mismatch", () => {
    const hash = "1".repeat(64);
    const allowedFiles = [
      ".sdlc/agents.json",
      "src/lib/sdlc-config.js",
      "bin/lib/start-agent.mjs",
    ];
    const restrictedFiles = [".sdlc/agents.json"];

    const lines = formatContractGateAnnotations({
      repo: REPO,
      ticket: TICKET,
      head: HEAD_SHA,
      hash,
      allowedFiles,
      restrictedFiles,
    });
    expect(lines.length).toBeGreaterThanOrEqual(1);
    const parsed = parseContractGateAnnotations(toNoticeAnnotations(lines), {
      repo: REPO,
      ticket: TICKET,
      head: HEAD_SHA,
    });
    expect(parsed.ok, parsed.reason).toBe(true);
    expect(parsed.restrictedFiles).toEqual([".sdlc/agents.json"]);
    expect(parsed.contract["restricted-files"]).toEqual([".sdlc/agents.json"]);
    expect(parsed.contract["allowed-files"]).toContain(".sdlc/agents.json");

    // Multipart round-trip (>4096 bytes) preserves restrictedFiles
    const manyAllowed = [
      ".sdlc/agents.json",
      ...Array.from({ length: 160 }, (_, i) => `src/lib/generated-module-${String(i).padStart(3, "0")}.js`),
    ];
    const multiLines = formatContractGateAnnotations({
      repo: REPO,
      ticket: TICKET,
      head: HEAD_SHA,
      hash,
      allowedFiles: manyAllowed,
      restrictedFiles,
    });
    expect(multiLines.length).toBeGreaterThan(1);
    const multiParsed = parseContractGateAnnotations(toNoticeAnnotations(multiLines), {
      repo: REPO,
      ticket: TICKET,
      head: HEAD_SHA,
    });
    expect(multiParsed.ok, multiParsed.reason).toBe(true);
    expect(multiParsed.contract["restricted-files"]).toEqual([".sdlc/agents.json"]);

    // Globs in restrictedFiles MUST fail closed
    expect(() =>
      formatContractGateAnnotations({
        repo: REPO,
        ticket: TICKET,
        head: HEAD_SHA,
        hash,
        allowedFiles: [".sdlc/**"],
        restrictedFiles: [".sdlc/**"],
      }),
    ).toThrow();

    // Non-locked path in restrictedFiles MUST fail closed
    expect(() =>
      formatContractGateAnnotations({
        repo: REPO,
        ticket: TICKET,
        head: HEAD_SHA,
        hash,
        allowedFiles: ["src/lib/sdlc-config.js"],
        restrictedFiles: ["src/lib/sdlc-config.js"],
      }),
    ).toThrow();

    // restrictedFiles entry missing from allowedFiles MUST fail closed
    expect(() =>
      formatContractGateAnnotations({
        repo: REPO,
        ticket: TICKET,
        head: HEAD_SHA,
        hash,
        allowedFiles: ["src/lib/sdlc-config.js"],
        restrictedFiles: [".sdlc/agents.json"],
      }),
    ).toThrow();

    // Tampered annotation payload with glob in restrictedFiles MUST fail closed on parse
    const badAnn = [
      {
        annotation_level: "notice",
        title: "sdlc-contract-gate-output-v1",
        message: canonicalContract({
          v: 1,
          repo: REPO,
          ticket: TICKET,
          head: HEAD_SHA,
          hash,
          allowedFiles: [".sdlc/**"],
          restrictedFiles: [".sdlc/**"],
        }),
      },
    ];
    expect(
      parseContractGateAnnotations(badAnn, { repo: REPO, ticket: TICKET, head: HEAD_SHA }).ok,
    ).toBe(false);
  });
});

describe("REQ-RFGF-2: contract-gate.js and run-contract-gate.mjs.txt propagate restrictedFiles cleanly", () => {
  it("REQ-RFGF-2 includes restrictedFiles in evaluateContractGate contractSummary and wires run-contract-gate.mjs.txt without crashing", async () => {
    const contractObj = {
      v: 1,
      requirements: [
        { id: "REQ-AGD-1", claim: "agents config valid", check: ["node", "-e", "0"] },
      ],
      "allowed-files": [".sdlc/agents.json", "src/lib/sdlc-config.js"],
      "restricted-files": [".sdlc/agents.json"],
      plannerTests: [{ path: TEST_PATH, sha256: TEST_SHA }],
    };
    const linearDesc = `Summary\n\n## Proof contract\n\n\`\`\`json\n${JSON.stringify(contractObj, null, 2)}\n\`\`\`\n`;
    const parsedContract = parseContract(TICKET, linearDesc, LOCKED);
    const hash = parsedContract.hash;

    const auth = makeAuthenticator();
    const grantBase = {
      kind: "contract",
      repo: REPO,
      ticket: TICKET,
      hash,
      approvedAt: APPROVED_AT,
      exp: EXP_VALID,
    };
    const challenge = sha256(
      Buffer.from(contractGrantPayload(grantBase), "utf8"),
    ).toString("base64url");
    const authData = Buffer.concat([
      sha256(auth.credential.rpId),
      Buffer.from([0x05]),
      Buffer.alloc(4),
    ]);
    const cd = Buffer.from(
      JSON.stringify({
        type: "webauthn.get",
        challenge,
        origin: auth.credential.origin,
      }),
      "utf8",
    );
    const signature = sign(
      "sha256",
      Buffer.concat([authData, sha256(cd)]),
      auth.privateKey,
    );
    const grantLine = encodeContractGrant({
      ...grantBase,
      credId: auth.credential.credentialId,
      authenticatorData: b64u(authData),
      clientDataJSON: b64u(cd),
      signature: b64u(signature),
    });

    const proofRecord = {
      repo: REPO,
      head: HEAD_SHA,
      requirement: { id: "REQ-AGD-1", text: contractObj.requirements[0].claim },
      command: { argv: contractObj.requirements[0].check, cwd: "." },
      contract: { ticket: TICKET, hash, approvedAt: APPROVED_AT },
      result: { status: "PASS", exitCode: 0 },
    };

    const gateRes = await evaluateContractGate(
      {
        repo: REPO,
        ticket: TICKET,
        prNumber: 190,
        baseSha: BASE_SHA,
        headSha: HEAD_SHA,
        files: [
          { filename: ".sdlc/agents.json", status: "added" },
          { filename: "src/lib/sdlc-config.js", status: "modified" },
          { filename: TEST_PATH, status: "added" },
        ],
        now: NOW,
      },
      {
        readLinear: async () => linearDesc,
        authority: async () => ({
          base: BASE_SHA,
          credential: auth.credential,
          locked: LOCKED,
          comments: [{ body: grantLine }],
        }),
        loadProofs: vi.fn(async () => [proofRecord]),
        verifyRecord: vi.fn(async () => ({ ok: true, message: "ok" })),
        verifyPlannerTestsUnchanged: vi.fn(async () => ({
          ok: true,
          verifiedPlannerTests: [TEST_PATH],
        })),
      },
    );

    expect(gateRes.ok).toBe(true);
    expect(gateRes.exitCode).toBe(0);
    expect(gateRes.contractSummary?.restrictedFiles).toEqual([".sdlc/agents.json"]);

    // Feeding contractSummary directly into formatContractGateAnnotations must not crash
    const lines = formatContractGateAnnotations({
      repo: gateRes.contractSummary.repo,
      ticket: gateRes.contractSummary.ticket,
      head: gateRes.contractSummary.headSha,
      hash: gateRes.contractSummary.hash,
      allowedFiles: gateRes.contractSummary.allowedFiles,
      restrictedFiles: gateRes.contractSummary.restrictedFiles,
    });
    expect(lines.length).toBe(1);

    const runnerSrc = readFileSync(
      join(REPO_ROOT, "patches/proofs-activation-v3/run-contract-gate.mjs.txt"),
      "utf8",
    );
    expect(runnerSrc).toContain("restrictedFiles");
  });
});

describe("REQ-RFGF-3: evaluateContractAsGrant gates locked paths strictly on restrictedGrantVerified + contract restricted-files", () => {
  it("REQ-RFGF-3 fails closed by default, permits listed restricted-files only when restrictedGrantVerified=true, and rejects unlisted locked paths or renames", async () => {
    const hash = "2".repeat(64);
    const pr = {
      number: 190,
      state: "open",
      changed_files: 2,
      body: `Summary\n\nTicket: [${TICKET}](https://linear.app/james-miller-home-lab/issue/${TICKET})\n`,
      base: { ref: "main", sha: BASE_SHA, repo: { full_name: REPO } },
      head: { sha: HEAD_SHA, ref: `sdlc/${TICKET}/agents`, repo: { full_name: REPO } },
      user: { login: "agent-sdlc-tools[bot]", type: "Bot" },
    };
    const baseInput = {
      pr,
      headCommitMessage: `feat: add agents config\n\nTicket: ${TICKET}\n`,
      repo: REPO,
      head: HEAD_SHA,
      files: [
        { filename: ".sdlc/agents.json", status: "added" },
        { filename: TEST_PATH, status: "added" },
      ],
      contract: {
        hash,
        "allowed-files": [".sdlc/agents.json"],
        "restricted-files": [".sdlc/agents.json"],
      },
      approval: {
        repo: REPO,
        ticket: TICKET,
        hash,
        mergeGrant: true,
        approvedAt: APPROVED_AT,
        exp: EXP_VALID,
        plannerTests: [{ path: TEST_PATH, sha256: TEST_SHA }],
      },
      contractGateResult: { ok: true, runId: 500 },
      readFileAtHead: async (p) => (p === TEST_PATH ? TEST_BYTES : null),
      now: NOW,
    };

    // Default (restrictedGrantVerified omitted / false) MUST fail closed
    const deniedDefault = await evaluateContractAsGrant(baseInput);
    expect(deniedDefault.valid).toBe(false);
    expect(deniedDefault.code).toBe("locked_path_changed");

    const deniedFalse = await evaluateContractAsGrant({
      ...baseInput,
      restrictedGrantVerified: false,
    });
    expect(deniedFalse.valid).toBe(false);
    expect(deniedFalse.code).toBe("locked_path_changed");

    // Explicit restrictedGrantVerified: true with matching contract['restricted-files'] passes
    const allowed = await evaluateContractAsGrant({
      ...baseInput,
      restrictedGrantVerified: true,
    });
    expect(allowed.valid, allowed.reason).toBe(true);

    // Extra unlisted locked file MUST STILL fail closed even with restrictedGrantVerified: true
    const deniedUnlisted = await evaluateContractAsGrant({
      ...baseInput,
      files: [
        { filename: ".sdlc/agents.json", status: "added" },
        { filename: ".sdlc/protected-paths", status: "modified" },
        { filename: TEST_PATH, status: "added" },
      ],
      restrictedGrantVerified: true,
    });
    expect(deniedUnlisted.valid).toBe(false);
    expect(deniedUnlisted.code).toBe("locked_path_changed");

    // Rename touching an unlisted locked previous_filename MUST fail closed
    const deniedRename = await evaluateContractAsGrant({
      ...baseInput,
      files: [
        {
          filename: ".sdlc/agents.json",
          previous_filename: ".sdlc/protected-paths",
          status: "renamed",
        },
        { filename: TEST_PATH, status: "added" },
      ],
      restrictedGrantVerified: true,
    });
    expect(deniedRename.valid).toBe(false);
    expect(deniedRename.code).toBe("locked_path_changed");

    // Missing contract['restricted-files'] MUST fail closed even with restrictedGrantVerified: true
    const deniedMissingField = await evaluateContractAsGrant({
      ...baseInput,
      contract: { hash, "allowed-files": [".sdlc/agents.json"] },
      restrictedGrantVerified: true,
    });
    expect(deniedMissingField.valid).toBe(false);
    expect(deniedMissingField.code).toBe("locked_path_changed");
  });
});

describe("REQ-RFGF-4: checkNoLockedPaths remains fail-closed by default and enforces exact restrictedFiles allowlist", () => {
  it("REQ-RFGF-4 rejects locked paths by default and permits only explicitly listed restrictedFiles when restrictedGrantVerified=true", () => {
    const files = [{ filename: ".sdlc/agents.json", status: "added" }];
    expect(checkNoLockedPaths(files, LOCKED).ok).toBe(false);
    expect(
      checkNoLockedPaths(files, LOCKED, {
        restrictedGrantVerified: false,
        restrictedFiles: [".sdlc/agents.json"],
      }).ok,
    ).toBe(false);
    expect(
      checkNoLockedPaths(files, LOCKED, {
        restrictedGrantVerified: true,
        restrictedFiles: [".sdlc/agents.json"],
      }).ok,
    ).toBe(true);
    expect(
      checkNoLockedPaths(files, LOCKED, {
        restrictedGrantVerified: true,
        restrictedFiles: ["image/test-image.sh"],
      }).ok,
    ).toBe(false);
  });
});

describe("REQ-RFGF-5: backwards compatibility for contracts without restricted-files", () => {
  it("REQ-RFGF-5 omits restrictedFiles key from annotations when absent so legacy v1 annotations remain byte-identical", () => {
    const hash = "3".repeat(64);
    const lines = formatContractGateAnnotations({
      repo: REPO,
      ticket: "JAM-397",
      head: HEAD_SHA,
      hash,
      allowedFiles: ["src/commands/recipe.js"],
    });
    expect(lines).toHaveLength(1);
    const jsonPart = lines[0].slice("::notice title=sdlc-contract-gate-output-v1::".length);
    const parsedObj = JSON.parse(jsonPart);
    expect(Object.keys(parsedObj).sort()).toEqual([
      "allowedFiles",
      "hash",
      "head",
      "repo",
      "ticket",
      "v",
    ]);
    const parsed = parseContractGateAnnotations(toNoticeAnnotations(lines), {
      repo: REPO,
      ticket: "JAM-397",
      head: HEAD_SHA,
    });
    expect(parsed.ok).toBe(true);
    expect(parsed.contract["restricted-files"]).toBeUndefined();
  });
});
