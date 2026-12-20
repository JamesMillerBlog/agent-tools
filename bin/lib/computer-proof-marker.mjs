// Local functional-proof receipt, not cryptographic or hardware attestation.
import { constants } from "node:fs";
import { open, mkdir, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
export function markerPath(
  name,
  base = process.env.XDG_CONFIG_HOME || join(homedir(), ".config"),
) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,60}$/.test(name) || name === "host")
    throw new Error("Invalid computer target");
  return join(base, "sdlc/computers", `${name}.proof.json`);
}
export function validateMarker(value, name) {
  if (
    value?.schemaVersion !== 1 ||
    value.computer !== name ||
    !/^[a-f0-9]{64}$/.test(value.containerId || "") ||
    !value.environmentId ||
    value.model !== "opencode/glm-5.3" ||
    value.effort !== "medium" ||
    !Number.isFinite(Date.parse(value.recordedAt)) ||
    value.evidence?.restartExit !== 0 ||
    value.evidence?.modelExit !== 0 ||
    value.evidence?.probesExit !== 0 ||
    value.evidence?.manifestExit !== 0
  )
    throw new Error("Computer proof marker invalid or incomplete");
  return value;
}
export async function readMarker(name, base) {
  let handle;
  try {
    handle = await open(
      markerPath(name, base),
      constants.O_RDONLY | constants.O_NOFOLLOW,
    );
    const stat = await handle.stat();
    if (!stat.isFile() || stat.mode & 0o077 || stat.uid !== process.getuid())
      throw new Error("Unsafe proof marker permissions");
    return validateMarker(JSON.parse(await handle.readFile("utf8")), name);
  } catch {
    throw new Error(`Computer ${name} is unknown or unproven`);
  } finally {
    await handle?.close();
  }
}
export async function writeMarker(name, record, base) {
  const path = markerPath(name, base);
  validateMarker(record, name);
  const directory = join(path, "..");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temporary = `${path}.${randomUUID()}.tmp`;
  let handle;
  try {
    handle = await open(temporary, "wx", 0o600);
    await handle.writeFile(`${JSON.stringify(record)}\n`);
    await handle.sync();
    await handle.close();
    handle = null;
    await rename(temporary, path);
  } finally {
    await handle?.close();
    await rm(temporary, { force: true });
  }
  return path;
}
