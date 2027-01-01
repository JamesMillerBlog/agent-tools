// @ts-check
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { main as checkContractTests } from "../bin/check-contract-tests.mjs";

const cleanups = [];

afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

function makeFixture() {
  const dir = mkdtempSync(join(tmpdir(), "jam455-guard-"));
  cleanups.push(dir);
  mkdirSync(join(dir, "src/lib"), { recursive: true });
  mkdirSync(join(dir, "test"), { recursive: true });
  writeFileSync(join(dir, "src/lib/widget.js"), "export const x = 1;\n");
  writeFileSync(
    join(dir, "test/widget.test.js"),
    'import { x } from "../src/lib/widget.js";\n',
  );
  writeFileSync(
    join(dir, "test/unrelated.test.js"),
    "export const y = 2;\n",
  );
  return dir;
}

describe("REQ-CCT-1: check-contract-tests fails when allowed files have uncovered existing tests", () => {
  it("REQ-CCT-1 fails naming uncovered test files, passes when covered in allowed-files or plannerTests or forbidden-files", async () => {
    const root = makeFixture();
    const contractMissing = join(root, "contract-missing.md");
    writeFileSync(
      contractMissing,
      '## Proof contract\n\n```json\n{"v":1,"allowed-files":["src/lib/widget.js"],"requirements":[{"id":"REQ-X-1","claim":"ok","check":["node","-e","0"]}]}\n```\n',
    );

    const run = async (contractPath) => {
      const out = [];
      const err = [];
      const code = await checkContractTests(
        ["--contract", contractPath, "--repo-root", root],
        { stdout: (s) => out.push(s), stderr: (s) => err.push(s) },
      );
      return { code, out: out.join("\n"), err: err.join("\n") };
    };

    const failRes = await run(contractMissing);
    expect(failRes.code).toBe(1);
    expect(failRes.err).toContain("test/widget.test.js");
    expect(failRes.err).not.toContain("test/unrelated.test.js");

    const contractAllowed = join(root, "contract-allowed.md");
    writeFileSync(
      contractAllowed,
      '## Proof contract\n\n```json\n{"v":1,"allowed-files":["src/lib/widget.js","test/widget.test.js"],"requirements":[{"id":"REQ-X-1","claim":"ok","check":["node","-e","0"]}]}\n```\n',
    );
    expect((await run(contractAllowed)).code).toBe(0);

    const contractForbidden = join(root, "contract-forbidden.md");
    writeFileSync(
      contractForbidden,
      '## Proof contract\n\n```json\n{"v":1,"allowed-files":["src/lib/widget.js"],"forbidden-files":["test/widget.test.js"],"requirements":[{"id":"REQ-X-1","claim":"ok","check":["node","-e","0"]}]}\n```\n',
    );
    expect((await run(contractForbidden)).code).toBe(0);
  });
});
