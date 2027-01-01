// Authenticated read-only GitHub API helper (JAM-451).
// Uses SDLC_GH_TOKEN (app installation token) or mintToken / `sdlc token mint --repo <repo> --raw --read-only`.
// Never reads GH_TOKEN/GITHUB_TOKEN or host keychain, never falls back to anonymous requests,
// and redacts the token from all thrown error messages.
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { ghTokenFromEnv, sdlcGhToken } from "./contract-authority.js";

const API = "https://api.github.com";
const execFileAsync = promisify(execFile);
// The checkout-local entry point (same checkout this file lives in), so minting works without sdlc on PATH.
const SDLC_BIN = fileURLToPath(new URL("../../bin/sdlc", import.meta.url));

async function defaultMintToken(repo) {
  if (!repo) {
    throw new Error(
      "GitHub read auth requires SDLC_GH_TOKEN (app installation token) or repo for sdlc token mint",
    );
  }
  const { stdout } = await execFileAsync(
    process.execPath,
    [SDLC_BIN, "token", "mint", "--repo", repo, "--raw", "--read-only"],
    { timeout: 30_000, maxBuffer: 64 * 1024 },
  );
  return stdout.trim();
}

function redactToken(text, token) {
  const value = String(text ?? "");
  return token ? value.split(token).join("[redacted]") : value;
}

export function authenticatedReadApi({
  env = process.env,
  repo,
  mintToken,
  fetchImpl = fetch,
} = {}) {
  let cachedToken = "";

  async function resolveToken() {
    const fromEnv = ghTokenFromEnv(env);
    if (fromEnv) return fromEnv;
    if (cachedToken) return cachedToken;
    if (typeof mintToken === "function") {
      const minted = sdlcGhToken(String((await mintToken(repo)) ?? "").trim());
      if (!minted) {
        throw new Error(
          "GitHub read auth failed: mintToken returned no valid token; SDLC_GH_TOKEN is required",
        );
      }
      cachedToken = minted;
      return cachedToken;
    }
    if (repo) {
      const minted = sdlcGhToken(await defaultMintToken(repo));
      if (!minted) {
        throw new Error(
          "GitHub read auth failed: sdlc token mint returned no valid token; SDLC_GH_TOKEN is required",
        );
      }
      cachedToken = minted;
      return cachedToken;
    }
    throw new Error(
      "GitHub read auth requires SDLC_GH_TOKEN (app installation token) or mintToken",
    );
  }

  return async (path, accept = "application/vnd.github+json") => {
    if (
      typeof path !== "string" ||
      !path.startsWith("/") ||
      /[\r\n]/.test(path)
    ) {
      throw new Error("invalid GitHub API path");
    }
    const token = await resolveToken();
    const url = new URL(`${API}${path}`);
    if (url.origin !== API) {
      throw new Error("GitHub read auth only allows https://api.github.com");
    }
    let res;
    try {
      res = await fetchImpl(url.toString(), {
        headers: {
          Accept: accept,
          "X-GitHub-Api-Version": "2022-11-28",
          Authorization: `Bearer ${token}`,
        },
        redirect: "error",
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      throw new Error(
        `GitHub read failed for ${url.pathname}: ${redactToken(error?.message ?? error, token)}`,
      );
    }
    if (!res.ok) {
      throw new Error(
        `GitHub read failed (HTTP ${res.status}) for ${url.pathname}`,
      );
    }
    return accept.includes("raw") ? res.text() : res.json();
  };
}
