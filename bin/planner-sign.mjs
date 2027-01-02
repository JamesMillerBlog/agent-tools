#!/usr/bin/env node
// @ts-check
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseContract } from "../src/lib/proof-contract.js";
import {
  DEFAULT_KEY_ID,
  DEFAULT_RELAY_PLAN_RECORD_URL,
  assertHostEnvironment,
  initPlannerKey,
  postPlanRecordComment,
  postPlanRecordToRelay,
  readPlannerPublicCredential,
  resolveLedgerIssue,
  signPlanRecordFromKeychain,
} from "../src/lib/planner-signer.js";

const SCRIPT_REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Default command runner for `/usr/bin/security` with optional stdin.
 * @param {string} command
 * @param {string[]} args
 * @param {string} [stdin]
 * @returns {Promise<string>}
 */
function defaultExecute(command, args, stdin) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(stdout);
      else reject(new Error(stderr.trim() || `${command} exited with code ${code}`));
    });
    if (stdin !== undefined) {
      child.stdin.write(stdin);
    }
    child.stdin.end();
  });
}

/**
 * Redact known secrets from any error text before writing to stderr.
 * @param {string} text
 * @param {Record<string, string | undefined>} env
 */
function redact(text, env) {
  let out = String(text);
  for (const key of ["SDLC_GH_TOKEN", "SDLC_ACCESS_CLIENT_SECRET"]) {
    const secret = env[key];
    if (typeof secret === "string" && secret.length > 0) {
      out = out.split(secret).join("[REDACTED]");
    }
  }
  out = out.replace(
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    "[REDACTED PRIVATE KEY]",
  );
  return out;
}

/**
 * Parse simple CLI flags (`--flag value` and boolean `--post`, `--post-relay`).
 * @param {string[]} args
 */
function parseFlags(args) {
  /** @type {Record<string, string | boolean>} */
  const flags = {};
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--post") {
      flags.post = true;
      continue;
    }
    if (arg === "--post-relay") {
      flags["post-relay"] = true;
      continue;
    }
    if (!arg.startsWith("--")) {
      throw new Error(`Unexpected argument: ${arg}`);
    }
    const next = args[i + 1];
    if (next === undefined || next.startsWith("--")) {
      throw new Error(`Missing value for flag: ${arg}`);
    }
    flags[arg.slice(2)] = next;
    i += 1;
  }
  return flags;
}

/**
 * @param {string[]} argv
 * @param {{
 *   execute?: (command: string, args: string[], stdin?: string) => Promise<string>,
 *   platform?: string,
 *   env?: Record<string, string | undefined>,
 *   exists?: (p: string) => boolean,
 *   now?: () => number,
 *   fetcher?: typeof globalThis.fetch,
 *   stdout?: (text: string) => void,
 *   stderr?: (text: string) => void,
 *   cwd?: string,
 * }} [deps]
 * @returns {Promise<number>}
 */
export async function runCli(argv, deps = {}) {
  const execute = deps.execute ?? defaultExecute;
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  const exists = deps.exists ?? existsSync;
  const now = deps.now ?? (() => Date.now());
  const fetcher = deps.fetcher ?? globalThis.fetch;
  const stdout = deps.stdout ?? ((t) => process.stdout.write(t));
  const stderr = deps.stderr ?? ((t) => process.stderr.write(t));

  const hostOpts = { platform, env, exists };

  try {
    const [cmd, ...rest] = argv;
    if (!cmd) {
      throw new Error(
        "Usage: planner-sign.mjs <init|pub|sign> [options]",
      );
    }

    assertHostEnvironment(hostOpts);
    const flags = parseFlags(rest);
    const keyId =
      typeof flags["key-id"] === "string" ? flags["key-id"] : DEFAULT_KEY_ID;

    if (cmd === "init") {
      const cred = await initPlannerKey(execute, { ...hostOpts, keyId });
      stdout(`${JSON.stringify(cred, null, 2)}\n`);
      return 0;
    }

    if (cmd === "pub") {
      const cred = await readPlannerPublicCredential(execute, {
        ...hostOpts,
        keyId,
      });
      stdout(`${JSON.stringify(cred, null, 2)}\n`);
      return 0;
    }

    if (cmd === "sign") {
      const repo = typeof flags.repo === "string" ? flags.repo : "";
      const ticket = typeof flags.ticket === "string" ? flags.ticket : "";
      const prevHash =
        typeof flags["prev-hash"] === "string" ? flags["prev-hash"] : "";
      const contractFile =
        typeof flags["contract-file"] === "string"
          ? flags["contract-file"]
          : "";
      if (!repo || !ticket || !prevHash || !contractFile) {
        throw new Error(
          "sign requires --repo, --ticket, --prev-hash, and --contract-file",
        );
      }

      const hasGhToken =
        typeof env.SDLC_GH_TOKEN === "string" &&
        env.SDLC_GH_TOKEN.trim().length > 0;
      const hasAccessCreds =
        typeof env.SDLC_ACCESS_CLIENT_ID === "string" &&
        env.SDLC_ACCESS_CLIENT_ID.trim().length > 0 &&
        typeof env.SDLC_ACCESS_CLIENT_SECRET === "string" &&
        env.SDLC_ACCESS_CLIENT_SECRET.trim().length > 0;

      const postRelay =
        flags["post-relay"] === true ||
        (flags.post === true && !hasGhToken && hasAccessCreds);
      const postDirect = flags.post === true && !postRelay;

      if (postRelay && !hasAccessCreds) {
        throw new Error(
          "SDLC_ACCESS_CLIENT_ID and SDLC_ACCESS_CLIENT_SECRET are required when using --post-relay",
        );
      }
      if (postDirect && !hasGhToken) {
        throw new Error("SDLC_GH_TOKEN is required when using --post");
      }

      const relayUrl =
        typeof flags["relay-url"] === "string"
          ? flags["relay-url"]
          : DEFAULT_RELAY_PLAN_RECORD_URL;

      const ttlSeconds =
        typeof flags.ttl === "string" ? Number(flags.ttl) : undefined;
      if (flags.ttl !== undefined && !Number.isSafeInteger(ttlSeconds)) {
        throw new Error("--ttl must be an integer number of seconds");
      }

      const ledgerIssue =
        typeof flags["ledger-issue"] === "string"
          ? Number(flags["ledger-issue"])
          : postDirect
            ? resolveLedgerIssue(SCRIPT_REPO_ROOT, repo)
            : undefined;
      if (
        ledgerIssue !== undefined &&
        (!Number.isSafeInteger(ledgerIssue) || ledgerIssue < 1)
      ) {
        throw new Error("--ledger-issue must be a positive integer");
      }

      const markdown = readFileSync(contractFile, "utf8");
      const parsed = parseContract(ticket, markdown);
      const plannerTests = parsed.contract.plannerTests;

      const signed = await signPlanRecordFromKeychain(execute, {
        ...hostOpts,
        keyId,
        repo,
        ticket,
        prevHash,
        hash: parsed.hash,
        plannerTests,
        ttlSeconds,
        now,
      });

      /** @type {Record<string, unknown>} */
      const output = {
        repo,
        ticket,
        prevHash,
        hash: parsed.hash,
        keyId: signed.credential.keyId,
        line: signed.line,
      };

      if (postRelay) {
        const posted = await postPlanRecordToRelay({
          relayUrl,
          line: signed.line,
          accessClientId: env.SDLC_ACCESS_CLIENT_ID,
          accessClientSecret: env.SDLC_ACCESS_CLIENT_SECRET,
          fetcher,
        });
        output.status = posted.status;
        output.ledgerIssue = posted.ledgerIssue;
        output.commentId = posted.commentId;
      } else if (postDirect) {
        const posted = await postPlanRecordComment({
          repo,
          ledgerIssue,
          commentBody: signed.commentBody,
          token: env.SDLC_GH_TOKEN,
          fetcher,
        });
        output.ledgerIssue = posted.ledgerIssue;
        output.commentId = posted.commentId;
        output.url = posted.url;
      }

      stdout(`${JSON.stringify(output, null, 2)}\n`);
      return 0;
    }

    throw new Error(`Unknown command: ${cmd}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    stderr(`${redact(message, env)}\n`);
    return 1;
  }
}

const isMain =
  typeof process.argv[1] === "string" &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
