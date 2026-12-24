// @ts-check
import { createHash } from "node:crypto";

const HEX40 = /^[a-f0-9]{40}$/;
const HEX64 = /^[a-f0-9]{64}$/;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const REGULAR_MODES = new Set(["100644", "100755"]);
const DISALLOWED_FILE_STATUSES = new Set(["modified", "removed", "renamed", "copied"]);

const SKIP_ONLY_TODO_RE =
  /\b(?:it|test|describe)\s*\.\s*(?:skip|only|todo|skipIf|runIf)\s*\(/;
const X_F_DIRECTIVE_RE = /\b(?:xit|xtest|xdescribe|fit|fdescribe)\s*\(/;
const EARLY_RETURN_BYPASS_RE =
  /\b(?:beforeAll|beforeEach|it|test)\s*\([\s\S]{0,120}?=>\s*\{\s*if\s*\((?:[^()]|\([^()]*\))*\)\s*return\s*;/;

/** Scan JS/MJS test source for skip/only/todo/skipIf/early-return tampering.
 * @param {string} sourceText
 * @returns {{ok:true}|{ok:false,reason:string,match?:string}} */
export function detectTestTampering(sourceText) {
  if (typeof sourceText !== "string" || !sourceText.trim()) {
    return { ok: false, reason: "planner test source is missing or empty" };
  }
  const m1 = SKIP_ONLY_TODO_RE.exec(sourceText);
  if (m1) {
    return {
      ok: false,
      reason: `planner test contains forbidden directive: ${m1[0]}`,
      match: m1[0],
    };
  }
  const m2 = X_F_DIRECTIVE_RE.exec(sourceText);
  if (m2) {
    return {
      ok: false,
      reason: `planner test contains forbidden directive: ${m2[0]}`,
      match: m2[0],
    };
  }
  const m3 = EARLY_RETURN_BYPASS_RE.exec(sourceText);
  if (m3) {
    return {
      ok: false,
      reason: "planner test contains early-return bypass inside hook or test",
      match: m3[0],
    };
  }
  return { ok: true };
}

/** @param {string} testPath @param {any} contract @param {string} [testWorkflowText] */
function mjsExecutionBound(testPath, contract, testWorkflowText) {
  if (Array.isArray(contract?.requirements)) {
    for (const req of contract.requirements) {
      if (
        Array.isArray(req?.check) &&
        req.check.some((/** @type {any} */ arg) => typeof arg === "string" && arg.includes(testPath))
      ) {
        return true;
      }
    }
  }
  if (typeof testWorkflowText === "string" && testWorkflowText.trim()) {
    if (/\bvitest\b/.test(testWorkflowText)) return true;
    if (/node\s+--test[^\n]*\.mjs\b/.test(testWorkflowText)) return true;
  }
  return false;
}

/** @param {{entries:any[], headSha:string, files?:any[], api:(path:string)=>Promise<any>, repo:string, contract?:any, testWorkflowText?:string, checkRecordFields?:boolean}} args */
async function verifyEntries({
  entries,
  headSha,
  files,
  api,
  repo,
  contract,
  testWorkflowText,
  checkRecordFields = false,
}) {
  if (!Array.isArray(entries) || !entries.length) {
    return { ok: false, reason: "plannerTests list is empty or invalid" };
  }
  if (!HEX40.test(headSha ?? "")) {
    return { ok: false, reason: "headSha must be a 40-hex commit SHA" };
  }
  if (!REPO_RE.test(repo ?? "")) {
    return { ok: false, reason: "repo must be owner/repo" };
  }
  if (typeof api !== "function") {
    return { ok: false, reason: "planner-tests verification API unavailable" };
  }

  const entryPaths = new Set();
  for (const entry of entries) {
    if (
      !entry ||
      typeof entry !== "object" ||
      typeof entry.path !== "string" ||
      !entry.path ||
      !HEX64.test(entry.sha256 ?? "")
    ) {
      return { ok: false, reason: "invalid plannerTests entry" };
    }
    if (checkRecordFields) {
      if (!REGULAR_MODES.has(entry.mode ?? "") || !HEX40.test(entry.blobSha ?? "")) {
        return {
          ok: false,
          reason: `invalid planRecord mode or blobSha for ${entry.path}`,
          failedPath: entry.path,
        };
      }
    }
    entryPaths.add(entry.path);
  }

  if (Array.isArray(files)) {
    for (const file of files) {
      const prev = typeof file?.previous_filename === "string" ? file.previous_filename : "";
      if (prev && entryPaths.has(prev)) {
        return {
          ok: false,
          reason: `planner test cannot be renamed or copied: ${prev}`,
          failedPath: prev,
        };
      }
      if (
        typeof file?.filename === "string" &&
        entryPaths.has(file.filename) &&
        DISALLOWED_FILE_STATUSES.has(file.status)
      ) {
        return {
          ok: false,
          reason: `planner test cannot be ${file.status}: ${file.filename}`,
          failedPath: file.filename,
        };
      }
    }
  }

  let rootTreeSha;
  try {
    const commit = await api(`/repos/${repo}/git/commits/${headSha}`);
    rootTreeSha = commit?.tree?.sha;
    if (!HEX40.test(rootTreeSha ?? "")) {
      return { ok: false, reason: "commit tree SHA invalid or unavailable" };
    }
  } catch (err) {
    return {
      ok: false,
      reason: `failed to fetch head commit tree: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  /** @type {Map<string, any>} */
  const treeCache = new Map();
  const getTree = async (/** @type {string} */ sha) => {
    if (treeCache.has(sha)) return treeCache.get(sha);
    const tree = await api(`/repos/${repo}/git/trees/${sha}`);
    if (tree?.truncated === true) {
      throw new Error(`git tree ${sha.slice(0, 8)} is truncated`);
    }
    if (!Array.isArray(tree?.tree)) {
      throw new Error(`git tree ${sha.slice(0, 8)} payload invalid`);
    }
    treeCache.set(sha, tree);
    return tree;
  };

  for (const entry of entries) {
    try {
      const segments = entry.path.split("/");
      let currentSha = rootTreeSha;
      let leaf = null;
      for (let i = 0; i < segments.length; i++) {
        const seg = segments[i];
        const tree = await getTree(currentSha);
        const match = tree.tree.find((/** @type {any} */ item) => item?.path === seg);
        if (!match) {
          return {
            ok: false,
            reason: `planner test missing from head tree: ${entry.path}`,
            failedPath: entry.path,
          };
        }
        if (i < segments.length - 1) {
          if (match.type !== "tree" || !HEX40.test(match.sha ?? "")) {
            return {
              ok: false,
              reason: `invalid parent tree entry for ${entry.path}`,
              failedPath: entry.path,
            };
          }
          currentSha = match.sha;
        } else {
          leaf = match;
        }
      }

      if (!leaf || leaf.type !== "blob" || !REGULAR_MODES.has(leaf.mode ?? "")) {
        return {
          ok: false,
          reason: `planner test must be a regular blob file (got type=${leaf?.type}, mode=${leaf?.mode}): ${entry.path}`,
          failedPath: entry.path,
        };
      }
      if (!HEX40.test(leaf.sha ?? "")) {
        return {
          ok: false,
          reason: `invalid blob SHA for planner test: ${entry.path}`,
          failedPath: entry.path,
        };
      }
      if (checkRecordFields && (leaf.mode !== entry.mode || leaf.sha !== entry.blobSha)) {
        return {
          ok: false,
          reason: `planner test mode or blobSha mismatch: ${entry.path}`,
          failedPath: entry.path,
        };
      }

      const blob = await api(`/repos/${repo}/git/blobs/${leaf.sha}`);
      if (blob?.encoding !== "base64" || typeof blob?.content !== "string") {
        return {
          ok: false,
          reason: `planner test blob encoding invalid: ${entry.path}`,
          failedPath: entry.path,
        };
      }
      const bytes = Buffer.from(blob.content.replace(/\s+/g, ""), "base64");
      const actualSha256 = createHash("sha256").update(bytes).digest("hex");
      if (actualSha256 !== entry.sha256) {
        return {
          ok: false,
          reason: `planner test sha256 mismatch for ${entry.path}`,
          failedPath: entry.path,
        };
      }

      const tamper = detectTestTampering(bytes.toString("utf8"));
      if (!tamper.ok) {
        return {
          ok: false,
          reason: `${entry.path}: ${tamper.reason}`,
          failedPath: entry.path,
        };
      }

      if (entry.path.endsWith(".mjs") && !mjsExecutionBound(entry.path, contract, testWorkflowText)) {
        return {
          ok: false,
          reason: `unexecuted .mjs planner test is not bound by contract checks or test workflow: ${entry.path}`,
          failedPath: entry.path,
        };
      }
    } catch (err) {
      return {
        ok: false,
        reason: err instanceof Error ? err.message : String(err),
        failedPath: entry.path,
      };
    }
  }

  return {
    ok: true,
    verifiedPlannerTests: entries.map((entry) => entry.path),
  };
}

/** Verify contract.plannerTests entries directly against the GitHub Trees/Blobs API.
 * @param {{plannerTests:any[], headSha:string, files?:any[], api:(path:string)=>Promise<any>, repo:string, contract?:any, testWorkflowText?:string}} args */
export async function verifyContractPlannerTests(args) {
  return verifyEntries({
    entries: args?.plannerTests,
    headSha: args?.headSha,
    files: args?.files,
    api: args?.api,
    repo: args?.repo,
    contract: args?.contract,
    testWorkflowText: args?.testWorkflowText,
    checkRecordFields: false,
  });
}

/** Verify planRecord.plannerTests entries against ancestry, mode, blobSha, sha256, and tamper scans.
 * @param {{planRecord:any, headSha:string, files?:any[], api:(path:string)=>Promise<any>, repo:string, contract?:any, testWorkflowText?:string}} args */
export async function verifyPlannerTestsUnchanged(args) {
  const planRecord = args?.planRecord;
  const headSha = args?.headSha;
  const repo = args?.repo;
  const api = args?.api;
  if (!planRecord || typeof planRecord !== "object" || !HEX40.test(planRecord.planCommitSha ?? "")) {
    return { ok: false, reason: "planRecord missing or planCommitSha invalid" };
  }
  if (!HEX40.test(headSha ?? "") || !REPO_RE.test(repo ?? "") || typeof api !== "function") {
    return { ok: false, reason: "invalid arguments for verifyPlannerTestsUnchanged" };
  }
  try {
    const compare = await api(`/repos/${repo}/compare/${planRecord.planCommitSha}...${headSha}`);
    if (compare?.status !== "ahead" && compare?.status !== "identical") {
      return {
        ok: false,
        reason: `planCommitSha ${planRecord.planCommitSha.slice(0, 8)} is not an ancestor of ${headSha.slice(0, 8)} (status=${compare?.status})`,
      };
    }
  } catch (err) {
    return {
      ok: false,
      reason: `ancestry compare failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  return verifyEntries({
    entries: planRecord.plannerTests,
    headSha,
    files: args?.files,
    api,
    repo,
    contract: args?.contract,
    testWorkflowText: args?.testWorkflowText,
    checkRecordFields: true,
  });
}
