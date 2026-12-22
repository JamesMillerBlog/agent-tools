// @ts-check
// REQ-PROOF-8: the proof layout is generated and checked by tools, never hand-written by agents.
// The signed record carries the agent-stated facts (`presentation`); links that only exist after
// recording (CI replay run/step, uploaded record URL) and the digest are added by trusted code.
import { escapeProof } from "./proof-summary.js";
import { recordId, REQ_ID } from "./proof-record.js";

const SHA40 = /^[0-9a-f]{40}$/;
const KEYS = ["evidence", "whyItProves", "notCovered", "sources", "media", "visual", "expectedFail"];
const MEDIA = /^[A-Za-z0-9][A-Za-z0-9._-]*\.(?:png|jpe?g|gif|webp|svg|mp4|mov|webm)$/i;
const VIDEO = /\.(?:mp4|mov|webm)$/i;
const PART = /^(?!\.\.?$)(?!\.git$)[A-Za-z0-9_.@-]+$/;

/** @param {any} value @param {number} max */
function plain(value, max) {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    Buffer.byteLength(value) <= max &&
    !value.includes("\0")
  );
}
/** Repo-relative, `/`-separated, no traversal, no hidden .git. @param {any} path */
export function safeSourcePath(path) {
  return (
    typeof path === "string" &&
    path.length <= 512 &&
    path.split("/").every((part) => PART.test(part))
  );
}
/** Every field required. Returns a list of problems (empty = complete).
 * @param {any} p @returns {string[]} */
export function presentationProblems(p) {
  if (!p || typeof p !== "object" || Array.isArray(p))
    return ["presentation block missing"];
  /** @type {string[]} */
  const problems = [];
  for (const key of Object.keys(p))
    if (!KEYS.includes(key)) problems.push(`unknown field ${key}`);
  for (const key of KEYS)
    if (!Object.hasOwn(p, key)) problems.push(`${key} missing`);
  if (
    Object.hasOwn(p, "evidence") &&
    !(
      Array.isArray(p.evidence) &&
      p.evidence.length >= 1 &&
      p.evidence.length <= 20 &&
      p.evidence.every((/** @type {any} */ item) => plain(item, 1000))
    )
  )
    problems.push("evidence must be 1-20 nonempty observed facts");
  for (const key of ["whyItProves", "notCovered"])
    if (Object.hasOwn(p, key) && !plain(p[key], 2000))
      problems.push(`${key} must be nonempty text`);
  if (
    Object.hasOwn(p, "sources") &&
    !(
      Array.isArray(p.sources) &&
      p.sources.length >= 1 &&
      p.sources.length <= 8 &&
      p.sources.every(
        (/** @type {any} */ s) =>
          s &&
          typeof s === "object" &&
          Object.keys(s).sort().join() === "end,path,start" &&
          safeSourcePath(s.path) &&
          Number.isSafeInteger(s.start) &&
          Number.isSafeInteger(s.end) &&
          s.start >= 1 &&
          s.end >= s.start &&
          s.end <= 1000000,
      )
    )
  )
    problems.push("sources must be 1-8 safe path with line range");
  const media = p.media;
  if (
    Object.hasOwn(p, "media") &&
    !(
      Array.isArray(media) &&
      media.length <= 8 &&
      new Set(media).size === media.length &&
      media.every((/** @type {any} */ name) => typeof name === "string" && MEDIA.test(name))
    )
  )
    problems.push("media must be unique png/jpg/gif/webp/svg/mp4/mov/webm names");
  for (const key of ["visual", "expectedFail"])
    if (Object.hasOwn(p, key) && typeof p[key] !== "boolean")
      problems.push(`${key} must be boolean`);
  if (
    Array.isArray(media) &&
    typeof p.visual === "boolean" &&
    p.visual !== media.length > 0
  )
    problems.push("media required for visual proofs and only for visual proofs");
  return problems;
}
/** @param {any} p */
export function validatePresentation(p) {
  const problems = presentationProblems(p);
  if (problems.length) throw new Error(`presentation invalid: ${problems.join("; ")}`);
  return p;
}
/** @param {string} repo @param {string} head @param {{path:string,start:number,end:number}} s */
export function sourceLink(repo, head, s) {
  return `https://github.com/${repo}/blob/${head}/${s.path}#L${s.start}-L${s.end}`;
}
/** PASS/FAIL come from the recorder; EXPECTED FAIL only from a signed field on a passing check.
 * @param {any} record */
export function verdictOf(record) {
  if (record?.result?.status !== "PASS") return "FAIL";
  return record.presentation?.expectedFail === true ? "EXPECTED FAIL" : "PASS";
}

/** Null when acceptable, otherwise the reason. Only blob/tree/raw and Actions links are judged.
 * @param {string} url @param {{repo:string, head:string, replayRunId?:string}} trusted */
export function checkLink(url, trusted) {
  const match =
    /^https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/(blob|tree|raw|actions)\/([^#?]*)(#.*)?$/.exec(
      url,
    );
  if (!match) return null;
  const [, repo, kind, rest, anchor = ""] = match;
  if (repo !== trusted.repo)
    return `link repo ${repo} is not ${trusted.repo}`;
  if (kind === "actions") {
    const run = /^runs\/(\d+)(?:\/job\/(\d+))?$/.exec(rest);
    if (!run) return "CI link is not a run link";
    if (!trusted.replayRunId || run[1] !== trusted.replayRunId)
      return "CI link is not the trusted replay run";
    if (!run[2] || !/^#step:\d+:\d+$/.test(anchor))
      return "CI link has no job step";
    return null;
  }
  const ref = rest.split("/")[0];
  const path = rest.slice(ref.length + 1);
  if (ref === trusted.head) return null;
  if (kind === "blob" && SHA40.test(ref) && /^\d+\/[A-Za-z0-9][A-Za-z0-9._-]*\.json$/.test(path))
    return null; // signed record on the sdlc-proofs commit
  return "link is not pinned to the head SHA";
}
/** @param {string} url @param {string} repo */
function isRecordUrl(url, repo) {
  const prefix = `https://github.com/${repo}/blob/`;
  return (
    typeof url === "string" &&
    url.startsWith(prefix) &&
    /^[0-9a-f]{40}\/\d+\/[A-Za-z0-9][A-Za-z0-9._-]*\.json$/.test(url.slice(prefix.length))
  );
}

/** One short plain title for the artifact tab (gh pr-artifact rules: [A-Za-z0-9 ._-],
 * alphanumeric edges, <= 64 chars, requirement ID first). @param {any} record */
export function artifactName(record) {
  const id = String(record.requirement.id);
  if (id.length > 64) {
    const dash = id.lastIndexOf("-");
    const keepDashSuffix = dash > 0 && id.length - dash <= 32;
    const tail = (keepDashSuffix ? id.slice(dash) : id.slice(-16)).replace(/[^A-Za-z0-9]+$/, "");
    const sep = keepDashSuffix ? "" : "-";
    const headBudget = 64 - tail.length - sep.length;
    const head = id.slice(0, headBudget).replace(/[^A-Za-z0-9]+$/, "");
    return `${head}${sep}${tail}`;
  }
  const maxWords = 64 - id.length - 1;
  if (maxWords <= 0) return id.replace(/[^A-Za-z0-9]+$/, "");
  const words = String(record.requirement.text)
    .replace(/[^A-Za-z0-9 ._-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[^A-Za-z0-9]+/, "")
    .replace(/[^A-Za-z0-9]+$/, "");
  if (!words) return id;
  let cut = words;
  if (cut.length > maxWords) {
    const sliced = cut.slice(0, maxWords);
    cut = cut[maxWords] === " " ? sliced : sliced.replace(/\s+\S*$/, "");
    cut = cut.replace(/[^A-Za-z0-9]+$/, "");
  }
  return cut ? `${id} ${cut}` : id;
}
/** @param {string} text */
const fenced = (text) => {
  const flat = text.replace(/[\r\n]+/g, " ");
  const bar = flat.includes("`") ? "``````" : "```";
  return `${bar}\n${flat}\n${bar}`;
};
/** @param {string} arg */
const shellQuote = (arg) =>
  /^[A-Za-z0-9_@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`;

/** Generate the 7-part artifact. Throws (fail closed) on any incomplete or foreign input.
 * @param {any} record
 * @param {{repo:string, head:string, recordUrl:string, replayUrl?:string, replayRunId?:string, replayVerdict?:string, replayResult?:any}} ctx */
export function renderProofArtifact(record, ctx) {
  if (record?.repo !== ctx.repo) throw new Error("record repo is not this repo");
  if (record?.head !== ctx.head) throw new Error("record head is not the PR head");
  if (!REQ_ID.test(record?.requirement?.id ?? "")) throw new Error("requirement id invalid");
  const p = validatePresentation(record.presentation);
  const replayRunId =
    ctx.replayRunId ?? /\/actions\/runs\/(\d+)\//.exec(ctx.replayUrl ?? "")?.[1];
  const trusted = { repo: ctx.repo, head: ctx.head, replayRunId };
  if (!isRecordUrl(ctx.recordUrl, ctx.repo)) throw new Error("signed record link invalid");
  if (ctx.replayUrl !== undefined) {
    const problem = checkLink(ctx.replayUrl, trusted);
    if (problem || !/\/actions\/runs\//.test(ctx.replayUrl))
      throw new Error(`replay link invalid: ${problem ?? "not a run link"}`);
  }
  const verdict = verdictOf(record);
  const badge =
    verdict === "EXPECTED FAIL" ? "**EXPECTED FAIL** (failed as expected)" : `**${verdict}**`;
  const digest = recordId(record);
  const links = p.sources.map(
    (/** @type {any} */ s) => ({ s, url: sourceLink(ctx.repo, ctx.head, s) }),
  );
  const media = p.media
    .map((/** @type {string} */ name) =>
      VIDEO.test(name) ? `[${name}](./${name})` : `![${name}](./${name})`,
    )
    .join("\n\n");
  const result = record.result;
  const compare = result.assertions
    .map(
      (/** @type {any} */ a) =>
        `- ${escapeProof(a.field)}: expected ${escapeProof(a.expected)}, actual ${escapeProof(a.actual)} (${a.pass ? "match" : "MISMATCH"})`,
    )
    .join("\n");
  const replayVerdict = ctx.replayVerdict ?? ctx.replayResult?.verdict;
  const mainExit = ctx.replayResult?.mainComparison?.exitCode;
  const replay = ctx.replayUrl
    ? replayVerdict === "EXCUSED"
      ? `**EXCUSED**${
          ctx.replayResult?.mainComparison?.ran === true && mainExit !== undefined
            ? ` (main also exited ${
                Number.isSafeInteger(mainExit) ? mainExit : escapeProof(String(mainExit))
              })`
            : ""
        } — [CI replay run, job step](${ctx.replayUrl})`
      : replayVerdict
        ? `**${escapeProof(replayVerdict)}** — [CI replay run, job step](${ctx.replayUrl})`
        : `[CI replay run, job step](${ctx.replayUrl})`
    : "PENDING: not yet replayed by trusted CI; the recorded verdict above is not a gate PASS";
  const time = new Date(record.createdAt).toISOString();
  return [
    `# ${record.requirement.id}: ${escapeProof(record.claim)}`,
    "",
    badge,
    "",
    "## What this tries to prove",
    "",
    escapeProof(record.requirement.text),
    "",
    "## Evidence",
    "",
    p.evidence.map((/** @type {string} */ item, /** @type {number} */ i) => `${i + 1}. ${escapeProof(item)}`).join("\n"),
    ...(media ? ["", media] : []),
    "",
    "## Why this proves it",
    "",
    escapeProof(p.whyItProves),
    "",
    `Does NOT cover: ${escapeProof(p.notCovered)}`,
    "",
    "## Result",
    "",
    `${badge} (recorded exit ${result.exitCode ?? "none"}, status ${escapeProof(result.status)})`,
    "",
    compare,
    "",
    "## Where to check",
    "",
    "| What | Where |",
    "| --- | --- |",
    ...links.map(
      (/** @type {any} */ l) =>
        `| Source at head SHA | [${l.s.path} L${l.s.start}-L${l.s.end}](${l.url}) |`,
    ),
    `| CI replay | ${replay} |`,
    `| Signed record | [record](${ctx.recordUrl}) |`,
    `| Head SHA | \`${ctx.head}\` |`,
    `| Recorded at | ${time} |`,
    `| Record digest (sha256) | \`${digest}\` |`,
    "",
    "## Reproduce",
    "",
    fenced(record.command.argv.map(shellQuote).join(" ")),
    "",
  ].join("\n");
}
/** Small PR-body index: one row per requirement, sorted. `entries` hold a verdict and a link.
 * @param {{id:string, verdict:string, url:string}[]} entries */
export function renderIndex(entries) {
  const rows = [...entries]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map(({ id, verdict, url }) => {
      if (!REQ_ID.test(id)) throw new Error("artifact requirement invalid");
      return `| ${id} | ${verdict} | ${url ? `[signed record](${url})` : "missing"} |`;
    });
  return `### PR Artifacts\n\nOne generated artifact per requirement is in the PR Artifacts tab, named \`<REQ-ID> <short title>\`.\n\n| ID | Verdict | Link |\n| --- | --- | --- |\n${rows.join("\n")}\n`;
}

/** Gate input check. Trusted values only: repo, head and replayRunId come from the CI event/env.
 * `fileLines(path)` resolves a path at the head commit to its line count, or null if absent.
 * @param {{records:{record:any,url:string}[], repo:string, head:string, replayRunId?:string, body:string, fileLines:(path:string)=>Promise<number|null>}} input
 * @returns {Promise<{ok:boolean, problems:string[]}>} */
export async function checkProofLayout(input) {
  /** @type {string[]} */
  const problems = [];
  const trusted = { repo: input.repo, head: input.head, replayRunId: input.replayRunId };
  if (!input.records.length) problems.push("no proof records supplied");
  for (const { record, url } of input.records) {
    const id = record?.requirement?.id ?? "unknown requirement";
    if (record?.repo !== input.repo) problems.push(`${id}: record repo is not this repo`);
    if (record?.head !== input.head) problems.push(`${id}: record head is not the PR head`);
    for (const problem of presentationProblems(record?.presentation))
      problems.push(`${id}: ${problem}`);
    if (!isRecordUrl(url, input.repo))
      problems.push(`${id}: signed record link missing or not this repo's sdlc-proofs record`);
    if (!Array.isArray(record?.presentation?.sources)) continue;
    for (const s of record.presentation.sources) {
      if (!safeSourcePath(s?.path)) continue;
      const lines = await input.fileLines(s.path);
      if (lines === null) problems.push(`${id}: ${s.path} does not exist at the head SHA`);
      else if (s.end > lines)
        problems.push(`${id}: ${s.path} has ${lines} lines at the head SHA, link ends at ${s.end}`);
    }
  }
  const links = input.body.match(/https:\/\/github\.com\/[^\s)>\]"'`<]+/g) ?? [];
  for (const raw of links) {
    const problem = checkLink(raw.replace(/[.,;:]+$/, ""), trusted);
    if (problem) problems.push(problem);
  }
  return { ok: problems.length === 0, problems };
}
