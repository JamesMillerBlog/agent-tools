#!/usr/bin/env node
// Trusted HOST provisioner; never run from PR-controlled code in a privileged CI job.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { loadEnrollment } from "../src/lib/proof-transport.js";
import { canonical } from "../src/lib/proof-record.js";
import { validateContext } from "../src/lib/proof-runtime.js";
import {
  contractAuthority,
  githubContractAPI,
  readLinearViaOrca,
} from "../src/lib/contract-authority.js";
import { approvedContract } from "../src/lib/contract-grant.js";
import { parseContract, preworkMessage, TICKET } from "../src/lib/proof-contract.js";

// Trust boundary: /run/sdlc is tmpfs owned by agent:agent (0700) and the context file is
// chowned to agent:agent (0400), so a compromised container process could replace it locally.
// CI/host enforcement (bindRecordsToContract) never trusts this file: it re-fetches the approved
// contract from Linear + passkey ledger and verifies ticket, hash, approvedAt, argv, and sig.
const WRITE_CONTEXT_CMD =
  'set -eu; test "$(stat -f -c %T /run/sdlc)" = tmpfs; test ! -e /run/sdlc/proof-context.json; umask 077; cat > /run/sdlc/.proof-context.new; chmod 400 /run/sdlc/.proof-context.new; chown agent:agent /run/sdlc/.proof-context.new; mv /run/sdlc/.proof-context.new /run/sdlc/proof-context.json';

function defaultExecute(args, bytes) {
  return new Promise((resolve, reject) => {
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
  });
}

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
  const execute = input.execute ?? defaultExecute;
  await execute(
    ["exec", "-i", input.id, "sh", "-c", WRITE_CONTEXT_CMD],
    canonical(identity),
  );
  return {
    provisioned: true,
    base: input.base,
    snapshotDigest: identity.snapshotDigest,
  };
}

/** Trusted HOST provisioner for the v3 Linear contract flow.
 * Reads the contract from Linear on the host and verifies its approval signature
 * against the real ledger issue (configured in rules/contract-grants.json on trusted base).
 * Never reads PR bodies or forwards Linear/James credentials into the container.
 * @param {{id:string, repo:string, base?:string, ticket:string, image:string, githubToken?:string, env?:NodeJS.ProcessEnv, now?:()=>number, execute?:any, readLinear?:(ticket:string)=>Promise<string>, authority?:(repo:string, opts?:any)=>Promise<any>}} input */
export async function provisionContractProofContext(input) {
  if (
    !/^[a-f0-9]{64}$/.test(input.id) ||
    (input.base !== undefined && !/^[a-f0-9]{40}$/.test(input.base)) ||
    !/^sha256:[a-f0-9]{64}$/.test(input.image) ||
    !TICKET.test(input.ticket ?? "")
  )
    throw new Error("proof provisioning identity invalid");
  const env = input.env ?? process.env;
  const now = (input.now ?? Date.now)();
  const authorityFn = input.authority ?? contractAuthority;
  const api = input.githubToken ? githubContractAPI(input.githubToken) : undefined;
  const authority = await authorityFn(input.repo, {
    ...(api ? { api } : {}),
    ...(input.base ? { base: input.base } : {}),
  });
  const base = authority.base ?? input.base;
  if (!/^[a-f0-9]{40}$/.test(base ?? ""))
    throw new Error("trusted contract base invalid");
  const readLinear = input.readLinear ?? ((id) => readLinearViaOrca(id, { env }));
  const description = await readLinear(input.ticket);
  const parsed = parseContract(input.ticket, description, authority.locked);
  const approval = approvedContract(
    authority.comments,
    authority.credential,
    {
      repo: input.repo,
      ticket: input.ticket,
      hash: parsed.hash,
      ...(parsed.contract.plannerTests
        ? { plannerTests: parsed.contract.plannerTests }
        : {}),
    },
    now,
    { plannerCredential: authority.plannerCredential },
  );
  if (!approval) throw new Error(preworkMessage(input.ticket));
  const requirements = Object.fromEntries(
    parsed.contract.requirements.map((req) => [req.id, req.claim]),
  );
  const snapshotDigest = `sha256:${createHash("sha256").update(canonical(requirements)).digest("hex")}`;
  const identity = validateContext(
    {
      v: 1,
      repo: input.repo,
      image: input.image,
      base,
      ticket: input.ticket,
      requirements,
      snapshotDigest,
      source: `linear:${input.ticket}#contract:${parsed.hash}`,
      demoOnly: false,
      contract: {
        ticket: input.ticket,
        hash: parsed.hash,
        approvedAt: approval.approvedAt,
      },
    },
    { production: true },
  );
  const execute = input.execute ?? defaultExecute;
  await execute(
    ["exec", "-i", input.id, "sh", "-c", WRITE_CONTEXT_CMD],
    canonical(identity),
  );
  return {
    provisioned: true,
    base,
    snapshotDigest: identity.snapshotDigest,
    contract: identity.contract,
  };
}

// No permissive host CLI: recipe passes authenticated container identity plus trusted base.
// Demo provisioning is deliberately a separate coordinator-approved step, never this production API.
