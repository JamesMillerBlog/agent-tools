// Contract-specific WebAuthn assertion. Same registered passkey as merge grants;
// domain-separated signed challenge, never reinterpret a merge-head assertion.
import {
  createHash,
  createPublicKey,
  verify,
  timingSafeEqual,
} from "node:crypto";
import { ALLOWED_REPOS, MAX_GRANT_LIFETIME_MS } from "./grant.js";
import {
  CONTRACT_GRANT_PREFIX,
  contractGrantPayload,
  contractJSON,
  TICKET,
} from "./contract-format.js";
export { CONTRACT_GRANT_PREFIX };
const digest = (bytes) => createHash("sha256").update(bytes).digest();
export const contractChallenge = (grant) =>
  digest(contractGrantPayload(grant)).toString("base64url");
export const encodeContractGrant = (grant) =>
  `${CONTRACT_GRANT_PREFIX} ${Buffer.from(JSON.stringify(grant)).toString("base64url")}`;
const decode = (value) => {
  if (
    typeof value !== "string" ||
    !/^[A-Za-z0-9_-]+$/.test(value) ||
    value.length % 4 === 1
  )
    throw new Error("invalid assertion encoding");
  const bytes = Buffer.from(value, "base64url");
  if (bytes.toString("base64url") !== value)
    throw new Error("noncanonical assertion encoding");
  return bytes;
};
export function parseContractGrant(line) {
  if (
    typeof line !== "string" ||
    Buffer.byteLength(line) > 16384 ||
    !line.startsWith(`${CONTRACT_GRANT_PREFIX} `)
  )
    throw new Error("invalid contract grant line");
  let grant;
  try {
    grant = contractJSON(
      decode(line.slice(CONTRACT_GRANT_PREFIX.length + 1).trim()).toString(
        "utf8",
      ),
    );
  } catch (error) {
    throw new Error(
      error instanceof Error && /duplicate/.test(error.message)
        ? "duplicate contract grant JSON key"
        : "malformed contract grant",
    );
  }
  if (
    !grant ||
    Object.keys(grant).sort().join(",") !==
      [
        "kind",
        "repo",
        "ticket",
        "hash",
        "approvedAt",
        "exp",
        "credId",
        "authenticatorData",
        "clientDataJSON",
        "signature",
      ]
        .sort()
        .join(",") ||
    grant.kind !== "contract" ||
    !ALLOWED_REPOS.includes(grant.repo) ||
    !TICKET.test(grant.ticket ?? "") ||
    !/^[a-f0-9]{64}$/.test(grant.hash ?? "")
  )
    throw new Error("invalid contract grant schema");
  return grant;
}
export function verifyContractGrant(line, credential, expected, now) {
  try {
    const grant = parseContractGrant(line);
    if (!Number.isFinite(now)) throw new Error("clock unavailable");
    for (const field of ["repo", "ticket", "hash"])
      if (grant[field] !== expected[field])
        throw new Error("contract identity mismatch");
    for (const field of ["approvedAt", "exp"])
      if (
        typeof grant[field] !== "string" ||
        !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(grant[field]) ||
        new Date(grant[field]).toISOString() !== grant[field]
      )
        throw new Error("invalid grant timestamp");
    const approved = Date.parse(grant.approvedAt),
      exp = Date.parse(grant.exp);
    if (
      approved > now ||
      exp <= now ||
      exp <= approved ||
      exp - approved > MAX_GRANT_LIFETIME_MS
    )
      throw new Error("contract grant expired or time invalid");
    if (grant.credId !== credential?.credentialId)
      throw new Error("unregistered passkey");
    const jwk = credential?.publicKeyJwk;
    if (
      jwk?.kty !== "EC" ||
      jwk.crv !== "P-256" ||
      jwk.d !== undefined ||
      (jwk.alg !== undefined && jwk.alg !== "ES256")
    )
      throw new Error("unsupported passkey");
    const key = createPublicKey({ key: jwk, format: "jwk" });
    const auth = decode(grant.authenticatorData),
      client = decode(grant.clientDataJSON),
      signature = decode(grant.signature);
    if (
      auth.length < 37 ||
      !verify("sha256", Buffer.concat([auth, digest(client)]), key, signature)
    )
      throw new Error("invalid passkey signature");
    let cd;
    try {
      cd = JSON.parse(client.toString("utf8"));
    } catch {
      throw new Error("invalid WebAuthn client data");
    }
    const want = Buffer.from(contractChallenge(grant)),
      got = Buffer.from(typeof cd?.challenge === "string" ? cd.challenge : "");
    if (
      cd.type !== "webauthn.get" ||
      cd.crossOrigin === true ||
      cd.origin !== credential.origin ||
      want.length !== got.length ||
      !timingSafeEqual(want, got)
    )
      throw new Error("WebAuthn context mismatch");
    if (
      typeof credential.rpId !== "string" ||
      !auth.subarray(0, 32).equals(digest(credential.rpId)) ||
      (auth[32] & 5) !== 5
    )
      throw new Error("passkey RP, presence or verification mismatch");
    return { valid: true, grant };
  } catch {
    return {
      valid: false,
      reason: "invalid, mismatched or expired contract approval",
    };
  }
}
// Comments are untrusted transport. Signature, not author/display text, selects authority.
export function approvedContract(comments, credential, expected, now) {
  const valid = [];
  for (const comment of comments) {
    const lines =
      typeof comment?.body === "string"
        ? comment.body
            .split("\n")
            .filter((line) => line.startsWith(`${CONTRACT_GRANT_PREFIX} `))
        : [];
    if (lines.length !== 1) continue;
    const verdict = verifyContractGrant(lines[0], credential, expected, now);
    if (verdict.valid) valid.push(verdict.grant);
  }
  return (
    valid.sort(
      (a, b) => Date.parse(b.approvedAt) - Date.parse(a.approvedAt),
    )[0] ?? null
  );
}
