#!/usr/bin/env node
// Trusted HOST provisioner; never run from PR-controlled code in a privileged CI job.
import { spawn } from "node:child_process";
import { loadEnrollment } from "../src/lib/proof-transport.js";
import { canonical } from "../src/lib/proof-record.js";

/** Called by reviewed recipe-create host step AFTER trusted base clone and image validation.
 * Context contains no secrets and is root-owned 0400 until chown to agent; existing /run/sdlc
 * directory is tmpfs. No caller-supplied requirement text or image digest accepted.
 * @param {{id:string, repo:string, cwd:string, base:string, ticket:string, image:string, execute?:any, readTrustedBase?:(path:string)=>Promise<string>}} input */
export async function provisionProofContext(input) {
  if (
    !/^[a-f0-9]{64}$/.test(input.id) ||
    !/^[a-f0-9]{40,64}$/.test(input.base) ||
    !/^sha256:[a-f0-9]{64}$/.test(input.image)
  )
    throw new Error("proof provisioning identity invalid");
  const { identity } = await loadEnrollment(
    { cwd: input.cwd, env: process.env },
    input.base,
    input.ticket,
    input.repo,
    input.image,
    input.readTrustedBase,
  );
  const execute =
    input.execute ??
    ((args, bytes) =>
      new Promise((resolve, reject) => {
        const child = spawn("docker", args, {
          stdio: ["pipe", "ignore", "ignore"],
        });
        child.on("error", () =>
          reject(new Error("proof provisioning unavailable")),
        );
        child.on("close", (code) =>
          code === 0
            ? resolve(undefined)
            : reject(new Error("proof provisioning refused")),
        );
        child.stdin.on("error", () => {});
        child.stdin.end(bytes);
      }));
  await execute(
    [
      "exec",
      "-i",
      input.id,
      "sh",
      "-c",
      'set -eu; test "$(stat -f -c %T /run/sdlc)" = tmpfs; test ! -e /run/sdlc/proof-context.json; umask 077; cat > /run/sdlc/.proof-context.new; chmod 400 /run/sdlc/.proof-context.new; chown agent:agent /run/sdlc/.proof-context.new; mv /run/sdlc/.proof-context.new /run/sdlc/proof-context.json',
    ],
    canonical(identity),
  );
  return {
    provisioned: true,
    base: input.base,
    snapshotDigest: identity.snapshotDigest,
  };
}

// No permissive host CLI: recipe passes authenticated container identity plus trusted base.
// Demo provisioning is deliberately a separate coordinator-approved step, never this production API.
