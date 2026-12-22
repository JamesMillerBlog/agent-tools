import { readFile } from "node:fs/promises";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { failure, success } from "../lib/json.js";
import { parseContract, TICKET } from "../lib/proof-contract.js";
import { contractAuthority } from "../lib/contract-authority.js";
import { ALLOWED_REPOS } from "../lib/grant.js";
const exec = promisify(execFile);
async function input(path) {
  if (path !== "-") {
    const bytes = await readFile(path);
    if (bytes.length > 2 * 1024 * 1024)
      throw new Error("ticket export oversized");
    return bytes.toString("utf8");
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 2 * 1024 * 1024) throw new Error("ticket export oversized");
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}
async function openPage(url) {
  const command = process.platform === "darwin" ? "open" : "xdg-open";
  await new Promise((resolve, reject) => {
    const child = spawn(command, [url], { stdio: "ignore" });
    child.once("error", () =>
      reject(new Error("browser could not open; use approval URL")),
    );
    child.once("close", (code) =>
      code === 0
        ? resolve()
        : reject(new Error("browser could not open; use approval URL")),
    );
  });
}
export async function run(args, context, dependencies = {}) {
  const [ticket, ...rest] = args;
  const values = {};
  if (!TICKET.test(ticket ?? "") || rest.length % 2)
    return failure(
      "Usage: sdlc prework <ticket> [--repo owner/repo] [--file path|-]",
      2,
    );
  for (let i = 0; i < rest.length; i += 2) {
    if (
      !["--repo", "--file"].includes(rest[i]) ||
      values[rest[i]] ||
      !rest[i + 1]
    )
      return failure("Invalid prework options", 2);
    values[rest[i]] = rest[i + 1];
  }
  try {
    let repo = values["--repo"];
    if (!repo) {
      const { stdout } = await exec(
        "git",
        ["config", "--get", "remote.origin.url"],
        { cwd: context.cwd, env: context.env, timeout: 5000 },
      );
      repo =
        /^(?:https:\/\/github\.com\/|git@github\.com:)([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\s*$/.exec(
          stdout,
        )?.[1];
    }
    if (!ALLOWED_REPOS.includes(repo))
      throw new Error("Select a supported repository with --repo");
    const exported = await (dependencies.readInput || input)(
      values["--file"] || "-",
    );
    let description = exported;
    if (exported.trimStart().startsWith("{")) {
      let value;
      try {
        value = JSON.parse(exported);
      } catch {
        throw new Error("ticket export is invalid JSON");
      }
      if (value?.result?.meta?.partial === true)
        throw new Error("ticket export is partial; fetch the full ticket before prework");
      const issue = value?.result?.issue || value?.issue || value;
      if (issue.identifier !== ticket || typeof issue.description !== "string")
        throw new Error("ticket export identity differs");
      description = issue.description;
    }
    const authority = await (dependencies.authority || contractAuthority)(repo);
    const { contract, hash } = parseContract(
      ticket,
      description,
      authority.locked,
    );
    const summary = `${ticket}\n${contract.requirements.map((req) => `${req.id}: ${req.claim}\n  Check argv: ${JSON.stringify(req.check)}`).join("\n")}\nAllowed files:\n${contract["allowed-files"].map((glob) => `  ${glob}`).join("\n")}`;
    const payload = {
      repo,
      ticket,
      hash,
      contract,
      exp: new Date(Date.now() + 23 * 3600000).toISOString(),
    };
    const url = `https://grant.jamesmiller.blog/?kind=contract#${Buffer.from(JSON.stringify(payload)).toString("base64url")}`;
    context.stdout?.(
      `Contract SHA-256: ${hash}\n${summary}\nApproval requested: ${url}\n`,
    );
    await (dependencies.open || openPage)(url);
    return success({
      ticket,
      repo,
      hash,
      summary,
      approvalUrl: url,
      status: "approval requested; not yet approved",
    });
  } catch (error) {
    return failure(
      error instanceof Error ? error.message : "prework unavailable",
    );
  }
}
