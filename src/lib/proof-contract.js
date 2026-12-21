import { createHash } from "node:crypto";
import {
  canonicalContract,
  parseContractBlock,
  matchesContractGlob,
} from "./contract-format.js";
export { LOCKED, TICKET } from "./contract-format.js";
export function parseContract(ticket, description, locked) {
  const contract = parseContractBlock(ticket, description, locked);
  const canonical = canonicalContract(contract);
  return {
    contract,
    canonical,
    hash: createHash("sha256").update(canonical).digest("hex"),
  };
}
export function scopeContract(contract, files) {
  if (!Array.isArray(files) || !files.length)
    return {
      name: "scope",
      status: "fail",
      message: "trusted changed files unavailable or empty",
    };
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
    for (const path of [
      file.filename,
      ...(file.previous_filename ? [file.previous_filename] : []),
    ])
      if (
        !contract["allowed-files"].some((glob) =>
          matchesContractGlob(glob, path),
        )
      )
        outside.push(String(path));
  }
  return outside.length
    ? {
        name: "scope",
        status: "fail",
        message: `files outside approved contract scope: ${outside
          .slice(0, 5)
          .map((path) => path.replace(/[\x00-\x1f\x7f]/g, "?"))
          .join(", ")}`,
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
