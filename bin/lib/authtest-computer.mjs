// authtest-computer helpers (JAM-349): a disposable third computer for testing where an Orca
// account credential can live. Pure decisions with injected execution: this module never signs
// in, never reads a credential and never touches sdlc-computer or keith-computer.
import { basename, dirname, join } from "node:path";
import { AUTHTEST_NAME, EGRESS_BASE_HOSTS } from "./keith-computer.mjs";

export const AUTHTEST_EXTRA_EGRESS_ENV = "SDLC_AUTHTEST_EXTRA_EGRESS";
const HOSTNAME =
  /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const REFUSED = (h) =>
  h === "localhost" || h === "host.docker.internal" || /^[0-9.]+$/.test(h);
const VOLUME_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,254}$/;

/**
 * Egress allowlist for authtest-computer: the reviewed base hosts plus the hosts a human lists in
 * SDLC_AUTHTEST_EXTRA_EGRESS (comma or space separated). Empty by default, so nothing but the base
 * list is allowed. Bare hostnames only; nothing is added on this module's own initiative, and the
 * Orca account login hosts in particular are the human's call.
 */
export function authtestEgressHosts(env = process.env) {
  const raw = String(env[AUTHTEST_EXTRA_EGRESS_ENV] ?? "").trim().toLowerCase();
  const extra =
    raw === "none"
      ? []
      : raw.split(/[\s,]+/).filter(Boolean);
  for (const host of extra)
    if (!HOSTNAME.test(host) || REFUSED(host))
      throw new Error(
        `${AUTHTEST_EXTRA_EGRESS_ENV} entries must be bare hostnames (no wildcard, IP, scheme, port, path, localhost or host.docker.internal)`,
      );
  return [...new Set([...EGRESS_BASE_HOSTS, ...extra])].sort();
}

/** Volume names mounted on this exact container. A foreign container yields nothing. */
export function ownedVolumes(info, profile) {
  if (
    profile?.kind !== "authtest" ||
    info?.Name !== `/${profile.container}` ||
    info.Config?.Labels?.["dev.sdlc.instance"] !== profile.instance
  )
    return [];
  return (info.Mounts || []).filter((m) => m.Type === "volume" && m.Name).map((m) => m.Name);
}

/** The only paths destroy may delete for this profile, derived from the profile and checked. */
export function authtestOwnedPaths(profile) {
  const computers = dirname(profile?.stateDir ?? "");
  if (
    profile?.kind !== "authtest" ||
    profile.name !== AUTHTEST_NAME ||
    basename(profile.stateDir) !== AUTHTEST_NAME ||
    basename(computers) !== "computers" ||
    profile.statePath !== join(profile.stateDir, "state.json") ||
    profile.proofPath !== join(computers, `${AUTHTEST_NAME}.proof.json`)
  )
    throw new Error("Refusing authtest cleanup: not the authtest-computer profile");
  return {
    stateDir: profile.stateDir,
    proofPath: profile.proofPath,
    refreshLog: `${profile.receiptPath}.refresh.log`,
  };
}

/** After the container is removed: delete its own volumes, state dir, proof marker and watcher log. */
export async function cleanupAuthtest({ profile, volumes = [], execute, remove }) {
  const paths = authtestOwnedPaths(profile);
  for (const v of volumes)
    if (!VOLUME_NAME.test(v)) throw new Error("Refusing authtest cleanup: unsafe volume name");
  for (const v of volumes) await execute("docker", ["volume", "rm", v]);
  await remove(paths.stateDir, { recursive: true, force: true });
  await remove(paths.proofPath, { force: true });
  await remove(paths.refreshLog, { force: true });
}

export const usageForAuthtest = () =>
  `authtest-computer: create [--resources PATH] [--node-binary PATH] | status | restart | destroy (no host binds, no Claude/git credential injection; no --bot-home/--vault-root). Optional egress: ${AUTHTEST_EXTRA_EGRESS_ENV}=host1,host2 (empty by default)`;
