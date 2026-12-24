import { createHash } from "node:crypto";
import {
  canonicalContract,
  parseContractBlock,
  matchesContractGlob,
} from "./contract-format.js";
export { LOCKED, TICKET } from "./contract-format.js";

const CONTRACT_TEST_PATH_RE =
  /(?:^|[^A-Za-z0-9_./-])((?:test\/[A-Za-z0-9_./-]+\.test\.(?:js|mjs))|(?:relay\/[A-Za-z0-9_./-]+\.acceptance\.mjs))/g;

export function extractContractTestPaths(contract) {
  const paths = new Set();
  for (const req of contract?.requirements ?? []) {
    for (const arg of req?.check ?? []) {
      if (typeof arg !== "string") continue;
      for (const match of arg.matchAll(CONTRACT_TEST_PATH_RE)) {
        if (match[1]) paths.add(match[1]);
      }
    }
  }
  return [...paths].sort();
}

export function parseContract(ticket, description, locked) {
  const contract = parseContractBlock(ticket, description, locked);
  const canonical = canonicalContract(contract);
  return {
    contract,
    canonical,
    hash: createHash("sha256").update(canonical).digest("hex"),
  };
}

const sanitize = (paths) =>
  paths
    .slice(0, 5)
    .map((path) => String(path).replace(/[\x00-\x1f\x7f]/g, "?"))
    .join(", ");

export function scopeContract(contract, files, options = {}) {
  if (!Array.isArray(files) || !files.length)
    return {
      name: "scope",
      status: "fail",
      message: "trusted changed files unavailable or empty",
    };
  const forbiddenGlobs = contract["forbidden-files"] ?? [];
  const verified = new Set(options.verifiedPlannerTests ?? []);
  const plannerSet = new Set((contract.plannerTests ?? []).map((t) => t.path));
  const forbiddenHits = [];
  const plannerViolations = [];
  const outside = [];

  for (const file of files) {
    if (
      ![
        "added",
        "removed",
        "modified",
        "renamed",
        "copied",
        "changed",
      ].includes(file.status)
    )
      return {
        name: "scope",
        status: "fail",
        message: "unrecognized changed-file status",
      };
    if (
      (file.status === "renamed" || file.status === "copied") &&
      typeof file.previous_filename !== "string"
    )
      return {
        name: "scope",
        status: "fail",
        message: `${file.status} entry lacks old path`,
      };
    const paths = [
      file.filename,
      ...(file.previous_filename ? [file.previous_filename] : []),
    ];
    for (const path of paths) {
      if (forbiddenGlobs.some((glob) => matchesContractGlob(glob, path))) {
        forbiddenHits.push(String(path));
      }
    }
    const isExemptAddedPlanner =
      file.status === "added" &&
      !file.previous_filename &&
      plannerSet.has(file.filename) &&
      verified.has(file.filename);
    if (isExemptAddedPlanner) continue;

    for (const path of paths) {
      if (plannerSet.has(path)) {
        plannerViolations.push(String(path));
      } else if (
        !contract["allowed-files"].some((glob) =>
          matchesContractGlob(glob, path),
        )
      ) {
        outside.push(String(path));
      }
    }
  }

  if (forbiddenHits.length) {
    return {
      name: "scope",
      status: "fail",
      message: `files match forbidden-files: ${sanitize(forbiddenHits)}`,
    };
  }
  if (plannerViolations.length) {
    return {
      name: "scope",
      status: "fail",
      message: `planner test cannot be modified, deleted, renamed, or unverified: ${sanitize(plannerViolations)}`,
    };
  }
  return outside.length
    ? {
        name: "scope",
        status: "fail",
        message: `files outside approved contract scope: ${sanitize(outside)}`,
      }
    : {
        name: "scope",
        status: "pass",
        message: `all ${files.length} changed files within approved contract globs`,
      };
}
export function preworkMessage(ticket) {
  return `ticket ${ticket} has no approved contract: run sdlc prework ${ticket}`;
}
