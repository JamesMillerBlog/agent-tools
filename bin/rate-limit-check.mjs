#!/usr/bin/env node
// rate-limit-check.mjs [--threshold N] [--json]
// Reads https://api.github.com/rate_limit (uncounted by GitHub) and alerts on stderr
// when resources.core.remaining drops below threshold (default 20).
// Fails closed (exit 1) on HTTP errors, network errors, or malformed JSON.
// Never prints any token.
// Exit 0 remaining >= threshold, 1 below threshold or error, 2 usage.
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const RATE_LIMIT_URL = "https://api.github.com/rate_limit";
const DEFAULT_THRESHOLD = 20;
const USAGE = "usage: rate-limit-check.mjs [--threshold N] [--json]";

export async function main(argv = [], deps = {}) {
  const out = deps.stdout ?? ((s) => process.stdout.write(`${s}\n`));
  const err = deps.stderr ?? ((s) => process.stderr.write(`${s}\n`));
  const fetchImpl = deps.fetchImpl ?? fetch;

  let threshold = DEFAULT_THRESHOLD;
  let asJson = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--json") {
      asJson = true;
    } else if (arg === "--threshold") {
      const raw = argv[++i];
      const parsed = Number(raw);
      if (
        raw === undefined ||
        !/^\d+$/.test(raw) ||
        !Number.isSafeInteger(parsed)
      ) {
        err(`rate-limit-check: invalid --threshold value\n${USAGE}`);
        return 2;
      }
      threshold = parsed;
    } else {
      err(`rate-limit-check: unknown option ${arg}\n${USAGE}`);
      return 2;
    }
  }

  let res;
  try {
    res = await fetchImpl(RATE_LIMIT_URL, {
      headers: {
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    err(
      `rate-limit-check: failed to read rate_limit: ${error?.message ?? "network error"}`,
    );
    return 1;
  }

  if (!res?.ok) {
    err(`rate-limit-check: GitHub rate_limit failed (HTTP ${res?.status ?? "unknown"})`);
    return 1;
  }

  let data;
  try {
    data = await res.json();
  } catch {
    err("rate-limit-check: malformed JSON from rate_limit");
    return 1;
  }

  const core = data?.resources?.core;
  const remaining = core?.remaining;
  const limit = core?.limit;
  const reset = core?.reset;
  if (
    typeof remaining !== "number" ||
    !Number.isInteger(remaining) ||
    remaining < 0
  ) {
    err("rate-limit-check: malformed rate_limit response (missing resources.core.remaining)");
    return 1;
  }

  const ok = remaining >= threshold;
  if (asJson) {
    out(JSON.stringify({ ok, remaining, limit, reset, threshold }));
  }
  if (!ok) {
    err(
      `ALERT: GitHub anonymous core rate limit low (remaining=${remaining} < threshold=${threshold}${typeof limit === "number" ? `, limit=${limit}` : ""})`,
    );
    return 1;
  }
  if (!asJson) {
    out(
      `rate-limit-check: ok (remaining=${remaining}, threshold=${threshold}${typeof limit === "number" ? `, limit=${limit}` : ""})`,
    );
  }
  return 0;
}

if (
  process.argv[1] &&
  realpathSync.native(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exitCode = await main(process.argv.slice(2));
}
