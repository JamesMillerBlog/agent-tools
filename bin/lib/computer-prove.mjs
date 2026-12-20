// Lifecycle-owned live acceptance. No marker is minted from caller-supplied exits.
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { markerPath, writeMarker } from "./computer-proof-marker.mjs";
function json(text) {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("Proof command returned invalid JSON; raw output withheld");
  }
}
export async function proveComputer({
  state,
  name,
  container,
  root,
  cli,
  execute,
  restart,
  inspect,
}) {
  await rm(markerPath(name), { force: true });
  const environmentId = async () => {
    const listing = json(await execute(cli, ["environment", "list", "--json"]));
    const found = listing.result?.environments?.find(
      (row) => row.name === name,
    );
    if (!found?.id) throw new Error("Proof requires a saved computer pairing");
    return found.id;
  };
  const before = await environmentId();
  await restart(state);
  if ((await environmentId()) !== before)
    throw new Error("Restart changed saved pairing identity");
  const info = await inspect(state);
  const resources = "/Applications/Orca.app/Contents/Resources/orcad-template";
  const manifest = json(
    await readFile(join(resources, "orcad-template.json"), "utf8"),
  );
  const arch = (
    await execute("docker", ["exec", container, "uname", "-m"])
  ).trim();
  const target = arch === "aarch64" ? "linux-arm64-glibc" : "linux-x64-glibc";
  const pin = (
    await readFile(join(resources, "targets", target, ".runtime-node"), "utf8")
  ).trim();
  const verifyCode = `import{verifyManifest}from'/opt/sdlc-orca/computer-verify.mjs';import{artifactVersion}from'/opt/sdlc-orca/computer-startup.mjs';import{createHash}from'node:crypto';let text='';for await(const c of process.stdin)text+=c;const{manifest,target,pin}=JSON.parse(text);const files=Object.fromEntries(Object.entries({...manifest.commonSha256,...manifest.targets[target].files}).map(([p,h])=>['sdlc-orca/'+p,h]));files['runtimes/node-'+pin+'/bin/node']=pin;const result=await verifyManifest('/opt',files);if(!result.issues.length){const version=await artifactVersion('/opt/sdlc-orca',manifest,target);const extra=await verifyManifest('/opt',{'sdlc-orca/.version':createHash('sha256').update(version+'\\n').digest('hex')});result.checked+=extra.checked;result.issues.push(...extra.issues)}console.log(JSON.stringify(result));`;
  const verified = json(
    await execute(
      "docker",
      [
        "exec",
        "-i",
        "--user",
        "agent",
        container,
        "node",
        "--input-type=module",
        "-e",
        verifyCode,
      ],
      JSON.stringify({ manifest, target, pin }),
    ),
  );
  if (verified.issues.length)
    throw new Error(
      `Proof manifest mismatch: ${verified.issues.map((x) => `${x.path}:${x.issue}`).join(", ")}`,
    );
  const model = await execute("docker", [
    "exec",
    "--user",
    "agent",
    "--workdir",
    "/work/agent-tools",
    container,
    "pi",
    "--print",
    "--no-session",
    "--no-extensions",
    "--no-skills",
    "--no-prompt-templates",
    "--no-context-files",
    "--no-tools",
    "--provider",
    "opencode",
    "--model",
    "glm-5.3",
    "--thinking",
    "medium",
    "Reply exactly CONTAINER_GLM_53_OK. Do not use tools.",
  ]);
  if (model.trim() !== "CONTAINER_GLM_53_OK")
    throw new Error(
      "Container GLM did not return the exact proof marker; output withheld",
    );
  await execute("docker", [
    "cp",
    join(root, "bin/lib/computer-probes.mjs"),
    `${container}:/opt/sdlc-orca/computer-probes.mjs`,
  ]);
  const prefix = `/tmp/sdlc-proof-${randomUUID()}`;
  let terminal;
  let probes;
  try {
    const launched = json(
      await execute(cli, [
        "terminal",
        "create",
        "--environment",
        name,
        "--worktree",
        "path:/work/agent-tools",
        "--title",
        "lifecycle-computer-proof",
        "--command",
        `node /opt/sdlc-orca/computer-probes.mjs > ${prefix}.json; code=$?; printf '%s\\n' "$code" > ${prefix}.exit; exit "$code"`,
        "--json",
      ]),
    );
    terminal = launched.result?.terminal?.handle;
    if (!launched.ok || !terminal)
      throw new Error("Proof terminal creation refused");
    let exit;
    for (let attempt = 0; attempt < 90; attempt++) {
      try {
        exit = (
          await execute("docker", [
            "exec",
            "--user",
            "agent",
            container,
            "cat",
            `${prefix}.exit`,
          ])
        ).trim();
        break;
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    if (exit !== "0")
      throw new Error(`Containment proof exit ${exit ?? "not observed"}`);
    probes = json(
      await execute("docker", [
        "exec",
        "--user",
        "agent",
        container,
        "cat",
        `${prefix}.json`,
      ]),
    );
    if (
      probes.hostname !== state.id.slice(0, 12) ||
      probes.uid !== 1001 ||
      !Object.values(probes.checks).every(Boolean) ||
      !probes.network.every((x) => x.pass)
    )
      throw new Error("Containment proof did not match owned computer");
  } finally {
    if (terminal)
      await execute(cli, [
        "terminal",
        "close",
        "--environment",
        name,
        "--terminal",
        terminal,
        "--json",
      ]);
    await execute("docker", [
      "exec",
      "--user",
      "agent",
      container,
      "rm",
      "-f",
      `${prefix}.json`,
      `${prefix}.exit`,
    ]);
  }
  const record = {
    schemaVersion: 1,
    computer: name,
    containerId: state.id,
    environmentId: before,
    imageId: info.Image,
    model: "opencode/glm-5.3",
    effort: "medium",
    recordedAt: new Date().toISOString(),
    evidence: {
      restartExit: 0,
      modelExit: 0,
      probesExit: 0,
      manifestExit: 0,
      checkedFiles: verified.checked,
    },
  };
  const path = await writeMarker(name, record);
  return {
    marker: path,
    ...record,
    containment: probes.checks,
    network: probes.network,
  };
}
