// @ts-check
import { readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { failure, success } from "../lib/json.js";
import { verifyContainment } from "../lib/proof.js";
import { loadAnchor } from "../lib/attest.js";
import {
  bounded,
  canonical,
  evaluateResult,
  parseRecord,
  recorderKey,
  recordId,
  RECORD_LIMIT,
  REQ_ID,
  signRecord,
  validArgv,
  verifyRecord,
  writeImmutable,
} from "../lib/proof-record.js";
import {
  loadContext,
  privacyScanner,
  runCommand,
} from "../lib/proof-runtime.js";
import { renderArtifacts } from "../lib/proof-summary.js";
import { presentationProblems } from "../lib/proof-layout.js";
import { replayRecords } from "../lib/proof-replay-runner.js";

const USAGE =
  "usage: sdlc proof run --req REQ-ID [--claim text] [--expect-exit 0] [--expect-stdout text] -- command [args] | verify --record file | summary --record file | replay --record file --head-dir dir [--base-dir dir] [--out-dir dir] [--repo owner/repo] [--head sha] [--image digest] [--contract-hash hash] [--replay-url url] [--timeout-ms ms]";
class UsageError extends Error {}
/** @param {string[]} args */
function parseRun(args) {
  const split = args.indexOf("--");
  if (split < 0) throw new UsageError(USAGE);
  const flags = args.slice(1, split);
  const argv = args.slice(split + 1);
  const REPEAT = ["--evidence", "--source", "--media"];
  const SINGLE = [
    "--req",
    "--claim",
    "--expect-exit",
    "--expect-stdout",
    "--why",
    "--not-covered",
    "--expected-fail",
  ];
  /** @type {Map<string,string[]>} */
  const values = new Map();
  for (let i = 0; i < flags.length; i += 2) {
    const flag = flags[i];
    if (
      ![...SINGLE, ...REPEAT].includes(flag) ||
      (!REPEAT.includes(flag) && values.has(flag)) ||
      flags[i + 1] === undefined
    )
      throw new UsageError(
        flag === "--req" ? "exactly one requirement required" : USAGE,
      );
    values.set(flag, [...(values.get(flag) ?? []), flags[i + 1]]);
  }
  const one = (/** @type {string} */ flag) => values.get(flag)?.[0];
  const req = one("--req") ?? "";
  if (!REQ_ID.test(req))
    throw new UsageError("exactly one requirement required");
  if (!validArgv(argv))
    throw new UsageError("proof requires safe shell-free command argv");
  // Expected nonzero cannot launder negative tests into successful evidence.
  if (values.has("--expect-exit") && one("--expect-exit") !== "0")
    throw new UsageError(
      "expected exit must be zero; wrap negative assertions in an exit-zero check",
    );
  // REQ-PROOF-8: layout facts are mandatory; the tool renders them, agents never hand-write them.
  for (const flag of ["--claim", "--evidence", "--why", "--not-covered", "--source"])
    if (!values.has(flag))
      throw new UsageError(`${flag} is required (proof layout is enforced by tools)`);
  const claim = /** @type {string} */ (one("--claim"));
  const expectStdout = one("--expect-stdout");
  if (
    !claim.trim() ||
    Buffer.byteLength(claim) > 8192 ||
    (expectStdout !== undefined && Buffer.byteLength(expectStdout) > 65536)
  )
    throw new UsageError("claim or expectation invalid");
  const sources = (values.get("--source") ?? []).map((spec) => {
    const m = /^([^#]+)#L(\d+)-L(\d+)$/.exec(spec);
    if (!m) throw new UsageError("--source must be path#Lstart-Lend");
    return { path: m[1], start: Number(m[2]), end: Number(m[3]) };
  });
  const media = values.get("--media") ?? [];
  const expectedFail = one("--expected-fail");
  if (expectedFail !== undefined && !["true", "false"].includes(expectedFail))
    throw new UsageError("--expected-fail must be true or false");
  const presentation = {
    evidence: values.get("--evidence") ?? [],
    whyItProves: /** @type {string} */ (one("--why")),
    notCovered: /** @type {string} */ (one("--not-covered")),
    sources,
    media,
    visual: media.length > 0,
    expectedFail: expectedFail === "true",
  };
  const problems = presentationProblems(presentation);
  if (problems.length) throw new UsageError(`proof layout invalid: ${problems.join("; ")}`);
  return { req, argv, claim, stdout: expectStdout, presentation };
}
/** Dependency injection is for synthetic tests; production identity is fixed tmpfs metadata.
 * @param {string[]} args @param {import('../cli.js').CommandContext} context
 * @param {any} [dependencies] */
export async function run(args, context, dependencies = {}) {
  if (args.length === 2 && args[0] === "verify" && args[1] === "containment") {
    const result = await verifyContainment();
    return result.met ? success(result) : failure(result.problems, 1, result);
  }
  try {
    const now = dependencies.now ?? Date.now;
    const read = dependencies.readAttestFile ?? readFile;
    const anchor = dependencies.loadAnchor ?? loadAnchor;
    const repository = dependencies.repository ?? (() => loadContext(context));
    if (args[0] === "verify" || args[0] === "summary") {
      if (args.length !== 3 || args[1] !== "--record" || !args[2])
        throw new UsageError(USAGE);
      const record = dependencies.readRecord
        ? await dependencies.readRecord(args[2])
        : parseRecord(await readFile(args[2]));
      const identity = await repository();
      const verdict = verifyRecord(record, {
        anchor: await anchor(),
        at: now(),
        repo: identity.repo,
        head: identity.head,
        image: identity.image,
      });
      if (!verdict.ok) return failure(verdict.message);
      if (args[0] === "summary") {
        const summary = renderArtifacts(
          [record.requirement.id],
          [{ ...record, url: "", signatureVerified: true }],
        );
        if (!context.json) context.stdout(summary);
        return success({
          summary,
          demoOnly: identity.demoOnly === true,
          replay: "PENDING",
        });
      }
      return success({
        ...verdict,
        recordId: recordId(record),
        status: record.result.status,
        replay: "PENDING",
        demoOnly: identity.demoOnly === true,
      });
    }
    if (args[0] === "replay") {
      const REPEAT = ["--record"];
      const SINGLE = [
        "--head-dir",
        "--base-dir",
        "--out-dir",
        "--repo",
        "--head",
        "--image",
        "--contract-hash",
        "--replay-url",
        "--workflow-run-id",
        "--workflow-job-id",
        "--timeout-ms",
      ];
      /** @type {Map<string,string[]>} */
      const values = new Map();
      for (let i = 1; i < args.length; i += 2) {
        const flag = args[i];
        if (
          ![...SINGLE, ...REPEAT].includes(flag) ||
          (!REPEAT.includes(flag) && values.has(flag)) ||
          args[i + 1] === undefined
        )
          throw new UsageError(USAGE);
        values.set(flag, [...(values.get(flag) ?? []), args[i + 1]]);
      }
      const one = (/** @type {string} */ flag) => values.get(flag)?.[0];
      const recordPaths = values.get("--record") ?? [];
      const headDir = one("--head-dir") ?? context.cwd;
      if (!recordPaths.length) throw new UsageError(USAGE);
      const timeoutRaw = one("--timeout-ms");
      const timeoutMs = timeoutRaw !== undefined ? Number(timeoutRaw) : undefined;
      if (timeoutMs !== undefined && (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1))
        throw new UsageError("--timeout-ms must be a positive integer");
      const records = await Promise.all(
        recordPaths.map(async (p) =>
          dependencies.readRecord
            ? await dependencies.readRecord(p)
            : parseRecord(await readFile(p)),
        ),
      );
      const summary = await replayRecords(
        records,
        {
          anchor: await anchor(),
          at: now(),
          repo: one("--repo"),
          head: one("--head"),
          image: one("--image"),
          contractHash: one("--contract-hash"),
          headDir,
          baseDir: one("--base-dir"),
          outDir: one("--out-dir"),
          timeoutMs,
          env: context.env,
          replayUrl: one("--replay-url"),
          workflowRunId: one("--workflow-run-id"),
          workflowJobId: one("--workflow-job-id"),
        },
        {
          runCommand: dependencies.runCommand,
          now,
        },
      );
      return summary.ok
        ? success(summary)
        : failure("proof replay failed", 1, summary);
    }
    if (args[0] !== "run") throw new UsageError(USAGE);
    const options = parseRun(args);
    const identity = await repository();
    const requirements = dependencies.requirements
      ? await dependencies.requirements()
      : identity.requirements;
    if (!Object.hasOwn(requirements ?? {}, options.req))
      throw new UsageError("undeclared requirement");
    let cert;
    let key;
    const at = now();
    try {
      cert = JSON.parse(await read("/run/sdlc/attest.cert", "utf8"));
      key = recorderKey(
        await read("/run/sdlc/attest.key", "utf8"),
        cert,
        identity.repo,
        await anchor(),
        at,
      );
    } catch {
      return failure(
        "proof signing unavailable or invalid; use a fresh recipe container",
      );
    }
    const privacy = dependencies.privacy ?? (await privacyScanner(context));
    // Scan command and metadata before execution as well as all captured bytes and final record.
    const metadata = {
      requirement: { id: options.req, text: requirements[options.req] },
      claim: options.claim,
      repo: identity.repo,
      head: identity.head,
      image: identity.image,
    };
    const contract = dependencies.contract ?? identity.contract ?? null;
    if (contract) {
      if (
        !/^[A-Z][A-Z0-9]*-\d+$/.test(contract.ticket ?? "") ||
        !/^[a-f0-9]{64}$/.test(contract.hash ?? "") ||
        typeof contract.approvedAt !== "string" ||
        !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(contract.approvedAt) ||
        new Date(contract.approvedAt).toISOString() !== contract.approvedAt
      )
        throw new UsageError("contract identity invalid");
    }
    await privacy(
      canonical({
        ...metadata,
        ...(contract ? { contract: { ticket: contract.ticket, hash: contract.hash, approvedAt: contract.approvedAt } } : {}),
        argv: options.argv,
        presentation: options.presentation,
        expected: options.stdout ?? "",
      }),
    );
    const actual = await (dependencies.runCommand ?? runCommand)(options.argv, {
      cwd: context.cwd,
      env: context.env,
      maxOutputBytes: 65536,
      timeoutMs: 120000,
      privacy,
    });
    await privacy(String(actual.stdout ?? ""));
    await privacy(String(actual.stderr ?? ""));
    let result = evaluateResult(actual, { stdout: options.stdout });
    const enrollment =
      typeof identity.demoOnly === "boolean"
        ? {
            base: identity.base,
            ticket: identity.ticket,
            snapshotDigest: identity.snapshotDigest,
            demoOnly: identity.demoOnly,
          }
        : null;
    const payload = {
      v: 1,
      ...metadata,
      ...(enrollment ? { enrollment } : {}),
      ...(contract ? { contract: { ticket: contract.ticket, hash: contract.hash, approvedAt: contract.approvedAt } } : {}),
      presentation: options.presentation,
      createdAt: at,
      command: { argv: options.argv, cwd: "." },
      result,
      cert,
    };
    // Assertions repeat actual output; respect the total signed-record budget too.
    while (
      Buffer.byteLength(canonical({ ...payload, sig: "x".repeat(88) })) >
      RECORD_LIMIT
    ) {
      const size =
        Buffer.byteLength(result.stdout) + Buffer.byteLength(result.stderr);
      if (!size) throw new Error("proof metadata exceeds record budget");
      const stdout = bounded(
        result.stdout,
        Math.floor(Buffer.byteLength(result.stdout) / 2),
      );
      const stderr = bounded(
        result.stderr,
        Math.floor(Buffer.byteLength(result.stderr) / 2),
      );
      result = evaluateResult(
        { ...actual, stdout, stderr, truncated: true },
        { stdout: options.stdout },
      );
      payload.result = result;
    }
    const record = signRecord(payload, key);
    await privacy(canonical(record));
    const root = join(await realpath(tmpdir()), "sdlc-proofs");
    let path = join(root, record.requirement.id, `${recordId(record)}.json`);
    if (dependencies.writeRecord) await dependencies.writeRecord(path, record);
    else path = await writeImmutable(root, record);
    const data = {
      path,
      record,
      demoOnly: identity.demoOnly === true,
      replay: "PENDING",
    };
    return result.status === "PASS"
      ? success(data)
      : failure("proof check failed", 1, data);
  } catch (error) {
    if (error instanceof UsageError) return failure(error.message, 2);
    return failure(
      "proof execution, privacy or verification refused; no captured output disclosed",
    );
  }
}
