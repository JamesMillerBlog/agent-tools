// @ts-check
import { describe, expect, it, vi } from "vitest";
import { generateKeyPair, issueCert } from "../src/lib/attest.js";
import {
  canonical,
  evaluateResult,
  parseRecord,
  recorderKey,
  signRecord,
  verifyRecord,
  validateRecord,
} from "../src/lib/proof-record.js";
import {
  docsOnly,
  docsPath,
  evaluateProofs,
  parseDiff,
  parseProofMetadata,
  replayMatches,
} from "../src/lib/proof-gate.js";
import {
  escapeProof,
  renderArtifacts,
  safeProofUrl,
} from "../src/lib/proof-summary.js";
import { validateContext } from "../src/lib/proof-runtime.js";
import {
  snapshotDigest,
  artifactReference,
} from "../src/lib/proof-transport.js";
import { replayInSandbox } from "../src/lib/proof-replay.js";
import { runCli } from "../src/cli.js";

const NOW = 1800000000000;
const HEAD = "a".repeat(40);
const IMAGE = `sha256:${"b".repeat(64)}`;
const ca = generateKeyPair();
const container = generateKeyPair();
const cert = issueCert({
  caPem: ca.privatePem,
  repo: "owner/repo",
  cid: "c".repeat(64),
  pub: container.publicB64,
  now: NOW,
});
const key = recorderKey(
  container.privatePem,
  cert,
  "owner/repo",
  ca.publicB64,
  NOW,
);
const requirements = {
  "REQ-PROOF-1": "One independently checked requirement.",
};
const enrollment = {
  base: "d".repeat(40),
  ticket: "JAM-359",
  snapshotDigest: snapshotDigest(requirements),
  demoOnly: false,
};
function record() {
  return signRecord(
    {
      v: 1,
      requirement: { id: "REQ-PROOF-1", text: requirements["REQ-PROOF-1"] },
      claim: "Deterministic check succeeds",
      repo: "owner/repo",
      head: HEAD,
      image: IMAGE,
      createdAt: NOW,
      command: { argv: ["node", "test/check.mjs"], cwd: "." },
      result: evaluateResult({
        exitCode: 0,
        stdout: "ok\n",
        stderr: "",
        signal: null,
      }),
      cert,
      enrollment,
    },
    key,
  );
}
const options = () => ({
  anchor: ca.publicB64,
  at: NOW,
  repo: "owner/repo",
  head: HEAD,
  image: IMAGE,
});

describe("renderer single-pass entity regression", () => {
  it("escapes raw pipe, backtick, newline and hash without re-escaping inserted entity hashes", () => {
    expect(escapeProof("|`\n#")).toBe("&#124;&#96;&#10;&#35;");
    expect(escapeProof("&#124;")).toBe("&amp;&#35;124;");
    expect(escapeProof("<img>|`\n#bad")).toBe(
      "&lt;img&gt;&#124;&#96;&#10;&#35;bad",
    );
  });
});

describe("canonical proof schema and existing Ed25519 trust chain", () => {
  it("roundtrips canonical bytes and rejects duplicate keys/noncanonical whitespace", () => {
    const proof = record();
    expect(parseRecord(canonical(proof))).toEqual(proof);
    expect(() => parseRecord('{"v":1,"v":1}')).toThrow(/canonical/);
    expect(() => parseRecord(` ${canonical(proof)}`)).toThrow(/canonical/);
    expect(() => parseRecord(Buffer.from([0xff]))).toThrow();
  });
  it("binds every field and rejects wrong anchor, repo, head, image, key and signature", () => {
    const proof = record();
    expect(verifyRecord(proof, options()).ok).toBe(true);
    for (const field of [
      "requirement",
      "command",
      "result",
      "cert",
      "enrollment",
    ]) {
      const changed = structuredClone(proof);
      changed[field].unexpected = true;
      expect(verifyRecord(changed, options()).ok).toBe(false);
    }
    for (const field of ["repo", "head", "image", "anchor"])
      expect(verifyRecord(proof, { ...options(), [field]: "wrong" }).ok).toBe(
        false,
      );
    expect(() =>
      recorderKey(ca.privatePem, cert, "owner/repo", ca.publicB64, NOW),
    ).toThrow();
    expect(verifyRecord({ ...proof, sig: "" }, options()).ok).toBe(false);
  });
  it("does not trust self-asserted creation time for an expired cert; historical trusted receipt works", () => {
    const proof = record();
    expect(
      verifyRecord(proof, { ...options(), at: (cert.exp + 100) * 1000 }).ok,
    ).toBe(false);
    expect(
      verifyRecord(proof, {
        ...options(),
        at: (cert.exp + 100) * 1000,
        receiptAt: NOW + 1000,
      }).ok,
    ).toBe(true);
    expect(verifyRecord(proof, { ...options(), receiptAt: NOW - 1 }).ok).toBe(
      false,
    );
  });
  it("recomputes expected/actual assertions and rejects caller PASS with failure/negative exit", () => {
    for (const actual of [
      { exitCode: 7 },
      { exitCode: 0, signal: "SIGTERM" },
      { exitCode: 0, truncated: true },
      { exitCode: 0, error: true },
    ])
      expect(evaluateResult(actual).status).toBe("FAIL");
    const proof = record();
    proof.result.assertions[0].expected = 7;
    expect(() => validateRecord(proof)).toThrow();
  });
  it("preserves exact whitespace and stderr on replay; never scrubs nondeterministic output", () => {
    const proof = record();
    expect(replayMatches(proof, proof.result)).toBe(true);
    for (const result of [
      { ...proof.result, stdout: "ok" },
      { ...proof.result, stderr: "noise" },
      { ...proof.result, signal: "SIGTERM" },
    ])
      expect(replayMatches(proof, result)).toBe(false);
  });
});

describe("REQ-PROOF-6 strict trusted Markdown classification", () => {
  const entry = (path, extra = {}) => ({
    paths: [path],
    oldMode: "100644",
    newMode: "100644",
    status: "M",
    ...extra,
  });
  it.each([
    "README.md",
    "CHANGELOG.md",
    "docs/guide.md",
    "docs/nested/design.md",
  ])("allows regular Markdown %s", (path) =>
    expect(docsOnly([entry(path)])).toBe(true),
  );
  it.each([
    "test/README.md",
    ".github/workflows/README.md",
    ".sdlc/x.md",
    "docs/check.js",
    "README.MD",
    "docs//a.md",
    "docs/./a.md",
    "docs/../a.md",
    "docs/.hidden.md",
    "/README.md",
    "docs\\x.md",
    "docs/x\0.md",
  ])("refuses %s", (path) => expect(docsPath(path)).toBe(false));
  it("refuses empty, symlink, submodule, type-change and rename from non-docs paths", () => {
    expect(docsOnly([])).toBe(false);
    for (const item of [
      entry("docs/link.md", { oldMode: "120000", newMode: "120000" }),
      entry("docs/sub.md", { newMode: "160000" }),
      entry("docs/x.md", { newMode: "100755" }),
      entry("docs/x.md", { paths: ["test/x.md", "docs/x.md"], status: "R" }),
    ])
      expect(docsOnly([item])).toBe(false);
    expect(
      docsOnly([entry("docs/old.md", { status: "D", newMode: "000000" })]),
    ).toBe(true);
    expect(
      docsOnly([entry("docs/new.md", { status: "A", oldMode: "000000" })]),
    ).toBe(true);
  });
  it("parses trusted raw rename/modes and fails on incomplete enumeration", () => {
    const raw = `:100644 100644 ${HEAD} ${HEAD} R100\0docs/a.md\0docs/b.md\0`;
    expect(docsOnly(parseDiff(raw))).toBe(true);
    expect(() => parseDiff(raw.slice(0, -1))).toThrow();
    expect(() =>
      parseDiff(`:120000 100644 ${HEAD} ${HEAD} T\0docs/a.md\0`),
    ).toThrow();
  });
});

describe("enrollment, origin, rendering and gate negative controls", () => {
  it("requires reviewed snapshot digest and rejects DEMO-ONLY production context", () => {
    const context = {
      v: 1,
      repo: "owner/repo",
      image: IMAGE,
      ...enrollment,
      requirements,
      source: "test/recipe.test.js@reviewed-main",
    };
    expect(validateContext(context, { production: true })).toEqual(context);
    expect(() =>
      validateContext({ ...context, demoOnly: true }, { production: true }),
    ).toThrow();
    expect(() => validateContext({ ...context, requirements: {} })).toThrow();
    expect(() =>
      validateContext({ ...context, snapshotDigest: IMAGE }),
    ).toThrow();
    expect(() => validateContext({ ...context, unexpected: true })).toThrow();
  });
  it("restricts artifact origin, immutable SHA, path and unsafe Markdown", () => {
    const url = `https://github.com/owner/repo/blob/${HEAD}/80/record.json`;
    expect(artifactReference(url, "owner/repo").commit).toBe(HEAD);
    for (const bad of [
      url.replace(HEAD, "main"),
      url.replace("owner/repo", "other/repo"),
      url.replace("80/record.json", "../record.json"),
      "https://evil.test/record.json",
    ])
      expect(() => artifactReference(bad, "owner/repo")).toThrow();
    expect(safeProofUrl("javascript:alert(1)")).toBe("");
    const proof = record();
    const rendered = renderArtifacts(
      ["REQ-PROOF-1", "REQ-PROOF-2"],
      [{ ...proof, url, claim: "<img>|`\n#bad" }],
    );
    expect(rendered).not.toContain("<img>");
    expect(rendered).toContain("&#124;");
    expect(rendered).toContain("#### REQ-PROOF-2");
    expect(rendered).toContain("CI replay PENDING");
    expect(rendered).toContain(
      "| REQ-PROOF-2 | missing immutable record URL | FAIL |",
    );
  });
  it("rejects missing/duplicate managed metadata, unknown IDs and non-URL proof prose", () => {
    expect(() => parseProofMetadata("REQs: REQ-PROOF-1")).toThrow();
    const managed = (text) =>
      `<!-- sdlc:pr v1 -->\nTicket: [JAM-359](https://linear.app/issue/JAM-359)\nREQs: REQ-PROOF-1\nProofs:\n${text}\n<!-- /sdlc:pr -->`;
    expect(parseProofMetadata(managed("- None supplied")).urls).toEqual([]);
    const first = "https://example.test/proofs/REQ-PROOF-1.json";
    const second = "https://example.test/proofs/REQ-PROOF-2.json";
    expect(parseProofMetadata(managed(`- ${first}\n- ${second}`)).urls).toEqual(
      [first, second],
    );
    expect(parseProofMetadata(managed(`- ${first}\n- ${first}`)).urls).toEqual([
      first,
      first,
    ]);
    expect(() => parseProofMetadata(managed("- agent says passed"))).toThrow();
    expect(() =>
      parseProofMetadata(
        managed("- None supplied") + managed("- None supplied"),
      ),
    ).toThrow();
  });
  it("production enrollment rejects signed demo record before replay; docs do not hide supplied invalid proof", async () => {
    const proof = record();
    proof.enrollment.demoOnly = true;
    const replay = vi.fn();
    const input = {
      requirements,
      metadata: { reqs: Object.keys(requirements), urls: ["record"] },
      entries: [
        {
          paths: ["README.md"],
          status: "M",
          oldMode: "100644",
          newMode: "100644",
        },
      ],
      repo: "owner/repo",
      head: HEAD,
      image: IMAGE,
      enrollment,
    };
    const checks = await evaluateProofs(input, {
      loadRecords: async () => [proof],
      verifyRecord: async () => ({ ok: true }),
      replay,
    });
    expect(
      checks.some(
        (check) =>
          check.name === "proof:REQ-PROOF-1" && check.status === "fail",
      ),
    ).toBe(true);
    expect(replay).not.toHaveBeenCalled();
    const absent = await evaluateProofs(
      { ...input, metadata: { ...input.metadata, reqs: ["REQ-PROOF-2"] } },
      {},
    );
    expect(absent[0].status).toBe("fail");
  });
  it("router preserves proof argv delimiter and command-local global-looking flags", async () => {
    const handler = vi.fn(async () => ({ exitCode: 0, data: {}, errors: [] }));
    await runCli(
      [
        "proof",
        "run",
        "--req",
        "REQ-PROOF-1",
        "--json",
        "--",
        "node",
        "check.mjs",
        "--help",
      ],
      { stdout: () => {}, loadCommand: async () => ({ run: handler }) },
    );
    expect(handler.mock.calls[0][0]).toEqual([
      "run",
      "--req",
      "REQ-PROOF-1",
      "--",
      "node",
      "check.mjs",
      "--help",
    ]);
  });
});

describe("trusted sandbox launch mechanics (not live sandbox evidence)", () => {
  it("copies exact Git head with no mounts/network/token/key and pins image/resources", async () => {
    const proof = record();
    const id = "e".repeat(64);
    const execute = vi.fn(async (command, args) => {
      if (command === "git")
        return { stdout: Buffer.from("synthetic archive") };
      if (args[0] === "create") return { stdout: id };
      if (args[0] === "inspect")
        return {
          stdout: JSON.stringify({
            ExitCode: 0,
            Running: false,
            OOMKilled: false,
            Error: "",
          }),
        };
      return { stdout: "" };
    });
    const feed = vi.fn(async () => {});
    const runner = vi.fn(async () => proof.result);
    expect(
      (
        await replayInSandbox(proof, {
          cwd: "/fixture",
          env: {},
          head: HEAD,
          image: IMAGE,
          commands: [["node", "test/check.mjs"]],
          execute,
          feed,
          runner,
        })
      ).exitCode,
    ).toBe(0);
    const args = execute.mock.calls.find((call) => call[1][0] === "create")[1];
    expect(args).toContain(`ghcr.io/jamesmillerblog/agent-tools/sdlc@${IMAGE}`);
    expect(args).toEqual(
      expect.arrayContaining([
        "--network",
        "none",
        "--read-only",
        "--cap-drop",
        "ALL",
        "--user",
        "1000:1000",
        "--pids-limit",
        "128",
      ]),
    );
    expect(args.join(" ")).not.toMatch(
      /--mount|--volume|attest\.key|GITHUB_TOKEN|docker\.sock/,
    );
    expect(feed).toHaveBeenCalledWith(
      ["cp", "-", `${id}:/`],
      Buffer.from("synthetic archive"),
    );
    expect(execute).toHaveBeenLastCalledWith("docker", ["rm", "-f", id]);
  });
});
