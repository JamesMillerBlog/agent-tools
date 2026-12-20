// Startup metadata and diagnostic rules for the pinned schema-5 Orca payload.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

// Mirrors shipped orcadArtifactFilenames ordering (not filesystem/locale order).
// .version is generated AFTER hashing, never an input to its own digest.
export function artifactOrder(manifest, target) {
  if (manifest.schemaVersion !== 5 || !manifest.targets?.[target])
    throw new Error("Unsupported artifact version schema");
  const files = [];
  for (const path of Object.keys(manifest.commonSha256)) {
    if (
      path.startsWith("out/mobile-web/") &&
      path !== "out/mobile-web/manifest.json"
    )
      continue;
    if (path === "node_modules/@parcel/watcher/index.js")
      files.push(".server-target", ".runtime-node");
    files.push(path);
    if (path === "node_modules/@parcel/watcher/index.js")
      files.push("node_modules/@parcel/watcher/watcher.node");
  }
  files.push(
    ...Object.keys(manifest.targets[target].files).filter(
      (path) => !files.includes(path),
    ),
  );
  files.push(
    ...Object.keys(manifest.commonSha256)
      .filter(
        (path) =>
          path.startsWith("out/mobile-web/") &&
          path !== "out/mobile-web/manifest.json",
      )
      .sort(),
  );
  return files;
}
export async function artifactVersion(root, manifest, target) {
  const digest = createHash("sha256");
  for (const path of artifactOrder(manifest, target))
    digest.update(await readFile(join(root, path)));
  return `0.1.0+${digest.digest("hex").slice(0, 12)}`;
}

// Only the startup error title can reach logs/proof. Raw stderr, causes, URLs,
// tokens and pairing offers are never persisted. No model/tool output belongs here.
export function safeStartupError(line) {
  const value = line.trim();
  if (!/^orcad: failed (?:to start|to launch):/.test(value)) return null;
  if (
    /pair|token|secret|password|credential|api.?key|authorization|bearer|(?:https?|wss?|orca):\/\//i.test(
      value,
    )
  )
    return "orcad: failed to start: sensitive diagnostic withheld";
  return value.slice(0, 2048);
}
