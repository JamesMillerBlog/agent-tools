#!/usr/bin/env node
// Image-baked trusted workflow utility. Never print credentials or PR body.
import { readFile, writeFile } from "node:fs/promises";
try {
  const event = JSON.parse(
    await readFile(process.env.GITHUB_EVENT_PATH, "utf8"),
  );
  const number = event.pull_request?.number;
  const repo = process.env.GITHUB_REPOSITORY;
  if (
    !Number.isSafeInteger(number) ||
    !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo ?? "")
  )
    throw new Error();
  const response = await fetch(
    `https://api.github.com/repos/${repo}/pulls/${number}`,
    {
      headers: {
        authorization: `Bearer ${process.env.GH_TOKEN}`,
        accept: "application/vnd.github+json",
        "user-agent": "sdlc-proof-gate",
      },
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    },
  );
  if (!response.ok) throw new Error();
  const pr = await response.json();
  if (
    pr.head?.sha !== event.pull_request.head?.sha ||
    pr.base?.repo?.full_name !== repo
  )
    throw new Error();
  await writeFile(
    process.env.LIVE_EVENT_OUT,
    JSON.stringify({ ...event, pull_request: pr }),
    { mode: 0o600 },
  );
} catch {
  console.error("live-pr: current PR metadata unavailable or superseded");
  process.exitCode = 1;
}
