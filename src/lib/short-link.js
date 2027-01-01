// Shared short-link helpers for both CLI and browser/Worker static assets.
export const SHORT_LINK_ID_RE = /^[A-Za-z0-9_-]{12,64}$/;
export const SHORT_LINK_HASH_RE = /^[a-f0-9]{64}$/;

const encoder = new TextEncoder();

export async function hashCanonicalPayload(raw) {
  if (typeof raw !== "string") {
    throw new TypeError("short-link payload must be a string");
  }
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    encoder.encode(raw),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export function buildShortLinkUrl({ origin, mode, id, hash }) {
  if (typeof id !== "string" || !SHORT_LINK_ID_RE.test(id)) {
    throw new Error("Invalid short-link id");
  }
  if (typeof hash !== "string" || !SHORT_LINK_HASH_RE.test(hash)) {
    throw new Error("Invalid short-link hash");
  }
  const kind = mode === "batch" ? "contract-batch" : "contract";
  const base = String(origin ?? "").replace(/\/+$/, "");
  return `${base}/?kind=${kind}&id=${id}&h=${hash}`;
}
