// @ts-check
import { readFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { canonical, evaluateResult, REQ_ID } from "./proof-record.js";

const exec = promisify(execFile);
/** Strict case-sensitive Markdown allowlist. @param {any} path */
export function docsPath(path) {
  if (
    typeof path !== "string" ||
    path.includes("\\") ||
    path.includes("\0") ||
    path.startsWith("/") ||
    !path.endsWith(".md")
  )
    return false;
  const parts = path.split("/");
  return (
    parts.every((part) => part && !part.startsWith(".")) &&
    (parts.length === 1 || parts[0] === "docs")
  );
}
/** Trusted raw Git entries only; inspect both names and both modes of renames/copies/deletes.
 * @param {any[]} entries */
export function docsOnly(entries) {
  return (
    Array.isArray(entries) &&
    entries.length > 0 &&
    entries.every((entry) => {
      if (
        !entry ||
        !Array.isArray(entry.paths) ||
        !entry.paths.length ||
        !entry.paths.every(docsPath)
      )
        return false;
      if (!["A", "M", "D", "R", "C"].includes(entry.status)) return false;
      const modes = [entry.oldMode, entry.newMode];
      return (
        modes.every((mode) => ["000000", "100644", "100755"].includes(mode)) &&
        modes.some((mode) => mode !== "000000") &&
        (entry.status !== "M" || entry.oldMode === entry.newMode)
      );
    })
  );
}
/** Parse NUL-delimited raw diff without quoted names or extension-only inference.
 * @param {string} raw */
export function parseDiff(raw) {
  const tokens = raw.split("\0");
  if (tokens.pop() !== "") throw new Error("incomplete proof diff");
  const entries = [];
  for (let i = 0; i < tokens.length; ) {
    const match =
      /^:(\d{6}) (\d{6}) [a-f0-9]{40,64} [a-f0-9]{40,64} ([AMDRC])\d*$/.exec(
        tokens[i++],
      );
    if (!match) throw new Error("invalid proof diff");
    const paths = [tokens[i++]];
    if (["R", "C"].includes(match[3])) paths.push(tokens[i++]);
    if (paths.some((path) => typeof path !== "string" || !path))
      throw new Error("incomplete proof diff");
    entries.push({
      oldMode: match[1],
      newMode: match[2],
      status: match[3],
      paths,
    });
  }
  return entries;
}
/** @param {{cwd:string,env:NodeJS.ProcessEnv}} context @param {string} base @param {string} head */
export async function trustedDiff(context, base, head) {
  if (![base, head].every((sha) => /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha)))
    throw new Error("proof diff refs invalid");
  return parseDiff(
    (
      await exec(
        "git",
        [
          "-c",
          `safe.directory=${context.cwd}`,
          "diff",
          "--raw",
          "--no-abbrev",
          "-z",
          "--find-renames",
          "--find-copies",
          `${base}...${head}`,
          "--",
        ],
        { ...context, maxBuffer: 4 * 1024 * 1024 },
      )
    ).stdout,
  );
}
/** Only one bounded managed block is authority for declared reqs/proof references.
 * @param {string} body */
export function parseProofMetadata(body) {
  const matches = [
    ...body.matchAll(/<!-- sdlc:pr v1 -->([\s\S]*?)<!-- \/sdlc:pr -->/g),
  ];
  if (
    matches.length !== 1 ||
    body.split("<!-- sdlc:pr v1 -->").length !== 2 ||
    body.split("<!-- /sdlc:pr -->").length !== 2
  )
    throw new Error("proof metadata missing or ambiguous");
  const block = matches[0][1];
  const declarations = [...block.matchAll(/^REQs: ([^\n]*)$/gm)];
  if (declarations.length !== 1)
    throw new Error("proof requirement declaration missing");
  const reqs = declarations[0][1].split(",").map((id) => id.trim());
  if (
    !reqs.length ||
    reqs.some((id) => !REQ_ID.test(id)) ||
    new Set(reqs).size !== reqs.length
  )
    throw new Error("proof requirements invalid");
  const ticket = [...block.matchAll(/^Ticket: \[([A-Z][A-Z0-9]*-\d+)\]/gm)];
  if (ticket.length !== 1) throw new Error("proof ticket missing");
  const bodyLines = block.split("\n");
  const headings = bodyLines.flatMap((line, index) =>
    line === "Proofs:" ? [index] : [],
  );
  if (headings.length > 1) throw new Error("proof entries ambiguous");
  const lines = [];
  if (headings.length) {
    for (const line of bodyLines.slice(headings[0] + 1)) {
      if (!line.startsWith("- ")) break;
      lines.push(line);
    }
  }
  const urls =
    lines.length === 1 && lines[0] === "- None supplied"
      ? []
      : lines.map((line) => {
          if (!line.startsWith("- https://"))
            throw new Error("proof entry invalid");
          return line.slice(2);
        });
  return { reqs, urls, ticket: ticket[0][1] };
}
/** @param {any} proof @param {any} replay */
export function replayMatches(proof, replay) {
  const result = evaluateResult(
    replay,
    proof.result.assertions.length > 1
      ? { stdout: proof.result.assertions[1].expected }
      : {},
  );
  return canonical(result) === canonical(proof.result);
}
/** main resolver is injected trusted transport, never PR JSON/agent boolean in production.
 * @param {any} evidence @param {any} proof @param {any} input */
export function baselineMatches(evidence, proof, input) {
  return (
    evidence?.trusted === true &&
    evidence.source === "github-actions" &&
    evidence.repo === input.repo &&
    evidence.ref === "refs/heads/main" &&
    evidence.head === input.main &&
    Number.isSafeInteger(evidence.runId) &&
    evidence.runId > 0 &&
    evidence.conclusion === "failure" &&
    evidence.image === input.image &&
    canonical(evidence.command) === canonical(proof.command) &&
    typeof evidence.testId === "string" &&
    !!evidence.testId &&
    evidence.testId === evidence.prTestId &&
    typeof evidence.failureFingerprint === "string" &&
    !!evidence.failureFingerprint &&
    evidence.failureFingerprint === evidence.prFailureFingerprint
  );
}
/** Pure gate engine. Caller must resolve authority from trusted enrollment and immutable transport.
 * No default local execution, no signature bypass, no baseline prose interpretation.
 * @param {any} input @param {any} dependencies */
export async function evaluateProofs(input, dependencies) {
  /** @type {{name:string,status:string,message:string}[]} */
  const checks = [];
  const add = (
    /** @type {string} */ name,
    /** @type {string} */ status,
    /** @type {string} */ message,
  ) => checks.push({ name, status, message });
  const reqs = Object.keys(input.requirements).sort();
  const declared = [...input.metadata.reqs].sort();
  if (canonical(reqs) !== canonical(declared)) {
    add(
      "proofs-required",
      "fail",
      "declaration differs from authoritative requirement snapshot",
    );
    return checks;
  }
  const exempt = docsOnly(input.entries);
  if (!input.metadata.urls.length && exempt) {
    add(
      "proofs-required",
      "skip",
      `docs-only: ${input.entries.length} checked regular-file changes`,
    );
    for (const id of reqs)
      add(
        `proof:${id}`,
        "skip",
        "docs-only; absent proof obligation skipped, not proven",
      );
    return checks;
  }
  if (!input.metadata.urls.length) {
    add("proofs-required", "fail", `missing proof entries: ${reqs.join(", ")}`);
    for (const id of reqs)
      add(`proof:${id}`, "fail", "missing proof entry in managed SDLC block");
    return checks;
  }
  let records;
  try {
    records = await dependencies.loadRecords(input.metadata.urls, input);
  } catch {
    add(
      "proofs-required",
      "fail",
      "immutable proof transport unavailable or invalid",
    );
    return checks;
  }
  if (
    !Array.isArray(records) ||
    records.length !== input.metadata.urls.length ||
    records.length > 128
  ) {
    add(
      "proofs-required",
      "fail",
      "proof entries do not resolve to one record each",
    );
    return checks;
  }
  const missing = reqs.filter(
    (id) =>
      records.filter((record) => record?.requirement?.id === id).length !== 1,
  );
  const unknown = records.some(
    (record) => !reqs.includes(record?.requirement?.id),
  );
  add(
    "proofs-required",
    missing.length || unknown ? "fail" : "pass",
    missing.length
      ? `missing proof or duplicate records: ${missing.join(", ")}`
      : unknown
        ? "unknown requirement record"
        : "listed per-REQ proof mapping complete",
  );
  // Validate entire collection before replaying any command.
  const verified = new Map();
  for (const id of reqs) {
    const matches = records.filter((record) => record?.requirement?.id === id);
    if (matches.length !== 1) {
      add(
        `proof:${id}`,
        "fail",
        matches.length ? "exactly one record required" : "missing proof",
      );
      continue;
    }
    const proof = matches[0];
    let problem = "";
    for (const field of ["repo", "head", "image"])
      if (proof[field] !== input[field]) problem = `proof ${field} mismatch`;
    if (proof.requirement.text !== input.requirements[id])
      problem = "proof requirement text differs from trusted snapshot";
    if (proof.enrollment?.demoOnly === true)
      problem = "DEMO-ONLY records are not production-trusted";
    if (
      input.enrollment &&
      (!proof.enrollment ||
        canonical(proof.enrollment) !== canonical(input.enrollment))
    )
      problem = "proof enrollment mismatch";
    if (!problem) {
      try {
        const verdict = await dependencies.verifyRecord(proof, input);
        if (!verdict.ok) problem = verdict.message;
      } catch {
        problem = "proof signature verification unavailable";
      }
    }
    if (problem) add(`proof:${id}`, "fail", problem);
    else verified.set(id, proof);
  }
  if (checks.some((check) => check.status === "fail")) return checks;
  for (const [id, proof] of verified) {
    if (proof.result.status !== "PASS") {
      let evidence = null;
      try {
        evidence = await dependencies.mainFailureEvidence(proof, input);
      } catch {}
      const baseline = baselineMatches(evidence, proof, input);
      add(
        `proof-baseline:${id}`,
        baseline ? "pass" : "fail",
        baseline
          ? `BASELINE_CONFIRMED main run ${evidence.runId}; requirement still FAIL`
          : "trusted main-failure evidence required",
      );
      add(
        `proof:${id}`,
        "fail",
        baseline
          ? "failed proof remains blocking despite confirmed baseline"
          : "failed proof; main-failure evidence required",
      );
      continue;
    }
    try {
      const replay = await dependencies.replay(proof, {
        ...input,
        credentials: false,
        network: false,
      });
      add(
        `proof:${id}`,
        replayMatches(proof, replay) ? "pass" : "fail",
        replayMatches(proof, replay)
          ? "signature verified and exact pinned-head replay matches"
          : "replay differs from recorded result",
      );
    } catch {
      add(`proof:${id}`, "fail", "trusted replay unavailable or failed");
    }
  }
  return checks;
}
/** Command adapter used by protected ci.js ONLY after admin patch is applied.
 * Dependencies argument supplies fully synthetic trust boundaries for acceptance tests.
 * Production adapter is separately configured from image-baked code, never PR code.
 * @param {any} context @param {any} [dependencies] */
export async function proofChecks(context, dependencies) {
  try {
    const pr = JSON.parse(
      await readFile(context.env.GITHUB_EVENT_PATH || "", "utf8"),
    ).pull_request;
    const metadata = parseProofMetadata(pr.body);
    if (dependencies?.proofs) {
      // Explicit test-only seam, same pattern as existing runner/signing seams.
      const { changedPaths } = await import("./protected.js");
      const paths = await changedPaths(
        context.cwd,
        context.env,
        pr.base.sha,
        pr.head.sha,
      );
      const records = await dependencies.proofs.loadRecords(metadata.urls);
      const requirements = Object.fromEntries(
        metadata.reqs.map((id) => [
          id,
          records.find(
            (/** @type {any} */ record) => record.requirement.id === id,
          )?.requirement.text ?? "Missing proof requirement",
        ]),
      );
      return evaluateProofs(
        {
          metadata,
          requirements,
          repo: pr.base.repo.full_name,
          main: pr.base.sha,
          head: pr.head.sha,
          image: dependencies.proofs.image,
          entries: paths.map((/** @type {string} */ path) => ({
            paths: [path],
            oldMode: "100644",
            newMode: "100644",
            status: "M",
          })),
        },
        { ...dependencies.proofs, loadRecords: async () => records },
      );
    }
    const { productionDependencies } = await import("./proof-transport.js");
    const { input, adapters } = await productionDependencies(
      context,
      pr,
      metadata,
    );
    return evaluateProofs(input, adapters);
  } catch {
    return [
      {
        name: "proofs-required",
        status: "fail",
        message:
          "trusted proof enrollment, metadata or transport unavailable; re-record after admin activation",
      },
    ];
  }
}
