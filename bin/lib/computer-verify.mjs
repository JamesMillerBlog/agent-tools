// Verify every expected payload file in one pass. Reports paths, never contents.
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
export async function verifyManifest(root, files) {
  const issues = [];
  for (const [path, expected] of Object.entries(files)) {
    if (
      path.startsWith("/") ||
      path.split("/").includes("..") ||
      !/^[a-f0-9]{64}$/.test(expected)
    ) {
      issues.push({ path, issue: "invalid-manifest-entry" });
      continue;
    }
    try {
      const bytes = await readFile(join(root, path));
      const actual = createHash("sha256").update(bytes).digest("hex");
      if (actual !== expected) issues.push({ path, issue: "mismatch" });
      else if (
        (path === ".version" || path.endsWith("/.version")) &&
        !/^\d+\.\d+\.\d+\+[a-f0-9]{12}$/.test(bytes.toString("utf8").trim())
      )
        issues.push({ path, issue: "invalid-artifact-version" });
    } catch {
      issues.push({ path, issue: "missing" });
    }
  }
  return { checked: Object.keys(files).length, issues };
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    let input = "";
    for await (const chunk of process.stdin) {
      input += chunk;
      if (input.length > 1024 * 1024) throw new Error("Manifest too large");
    }
    const result = await verifyManifest("/opt", JSON.parse(input));
    console.log(JSON.stringify(result));
    process.exitCode =
      result.issues.length && !process.argv.includes("--report") ? 1 : 0;
  } catch {
    console.error("Installed manifest verification failed; raw input withheld");
    process.exitCode = 1;
  }
}
