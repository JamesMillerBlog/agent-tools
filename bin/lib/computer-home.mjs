// Orca persists its workspace root on first start. A profile first created while
// HOME=/root keeps /root/orca/workspaces, which the unprivileged agent cannot
// stat. Move only such a profile aside (never delete) so Orca recreates it under
// the agent HOME. Reads settings only; never prints their content.
import { rename, stat } from "node:fs/promises";
import { join } from "node:path";
export const ROOT_HOME_WORKSPACE = /^\/root(\/|$)/;
export function needsHomeMigration(settingsPayload) {
  try {
    const dir = JSON.parse(settingsPayload).workspaceDir;
    return typeof dir === "string" && ROOT_HOME_WORKSPACE.test(dir);
  } catch {
    return false;
  }
}
export async function migrateRootHomeProfile(userData, now = Date.now()) {
  const profile = join(userData, "profiles", "local-default");
  const database = join(profile, "profile-state.db");
  try {
    await stat(database);
  } catch {
    return false;
  }
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(database, { readOnly: true });
  let payload;
  try {
    payload = db
      .prepare("select payload from profile_state_documents where domain=?")
      .get("settings")?.payload;
  } finally {
    db.close();
  }
  if (!needsHomeMigration(String(payload ?? ""))) return false;
  await rename(profile, `${profile}.root-home-${now}`);
  return true;
}
