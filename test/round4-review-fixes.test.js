// @ts-check
// Failing-first regression tests for Round-4 combined review (/tmp/review-combined-r4.md):
// MUST-1 (corrupted escapedRepo regex on dotted repo name),
// MUST-2 (sign() re-runs verifyContractGateAndTicket before credentials.get),
// NICE-2 (sdlc pr open uses ticketBranchPrefix/formatTicketTrailer helper),
// NICE-3 (Linear link href/rel, XSS escaping of title/check names, apply check on PR 98 head tree).
import { describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { makeDocument, GRANT_IDS } from "./fixtures/fake-dom.js";

const HEAD = "a".repeat(40);
const TICKET = "JAM-359";
const DOTTED_REPO = "JamesMillerBlog/my.repo";

describe("round-4 review fixes", () => {
  it("MUST-1, MUST-2, NICE-3: dotted repo, sign() re-check, Linear link href/rel, XSS escaping, and apply on PR 98 HEAD", async () => {
    const patchPath = new URL(
      "../patches/proofs-activation-v3/grant-page-contract-check.patch",
      import.meta.url,
    ).pathname;
    const patchText = readFileSync(patchPath, "utf8");
    // MUST-1: corrupted $& expansion must never appear in escapedRepo
    expect(patchText).not.toContain("\\\\  async function loadItem");
    expect(patchText).toContain("\\\\$&");

    // Resolve base ref safely (works in CI detached-HEAD checkouts with no local main/origin/main)
    const resolveRef = (candidate) => {
      const r = spawnSync("git", ["rev-parse", "--verify", "--quiet", candidate], {
        encoding: "utf8",
      });
      return r.status === 0 ? r.stdout.trim() : null;
    };
    const baseSha = resolveRef("origin/main") ?? resolveRef("main") ?? resolveRef("HEAD");
    const headSha = resolveRef("HEAD");
    expect(baseSha).toBeTruthy();
    expect(headSha).toBeTruthy();

    // Apply test on both base (origin/main) and HEAD trees
    const targets = [
      { label: "base", sha: /** @type {string} */ (baseSha) },
      { label: "HEAD", sha: /** @type {string} */ (headSha) },
    ];
    for (const { label, sha } of targets) {
      const scratch = mkdtempSync(join(tmpdir(), "r4-gp-"));
      try {
        const clone = spawnSync("git", ["clone", "--no-hardlinks", ".", scratch], {
          stdio: "pipe",
        });
        expect(clone.status, clone.stderr.toString()).toBe(0);
        const co = spawnSync("git", ["-C", scratch, "checkout", sha], { stdio: "pipe" });
        expect(co.status, co.stderr.toString()).toBe(0);
        const apply = spawnSync("git", ["-C", scratch, "apply", patchPath], {
          stdio: "pipe",
        });
        expect(apply.status, apply.stderr.toString()).toBe(0);

        if (label === "base") {
          const grantMod = await import(
            pathToFileURL(join(scratch, "grant-page-src/grant.js")).href
          );
          const jsonRes = (body) => ({ ok: true, json: async () => body });
          const makeState = (repo = DOTTED_REPO) => ({
            repo,
            pull: {
              title: '<img src=x onerror="alert(1)">Review',
              state: "open",
              draft: false,
              body: `Ticket: [${TICKET}](https://linear.app/issue/${TICKET})`,
              head: { sha: HEAD, ref: `sdlc/${TICKET}/fix`, repo: { full_name: repo } },
              base: { ref: "main", repo: { full_name: repo, default_branch: "main" } },
            },
            commitMsg: `feat\n\nTicket: ${TICKET}\n`,
            checkRuns: {
              total_count: 1,
              check_runs: [
                {
                  id: 2,
                  name: "contract-gate-enrolled",
                  app: { slug: "github-actions" },
                  head_sha: HEAD,
                  status: "completed",
                  conclusion: "success",
                  started_at: "2026-12-21T12:00:00Z",
                  completed_at: "2026-12-21T12:01:00Z",
                  details_url: `https://github.com/${repo}/actions/runs/12345/job/678`,
                },
              ],
            },
            wfRun: {
              id: 12345,
              event: "pull_request_target",
              path: ".github/workflows/contract-gate.yml",
              status: "completed",
              conclusion: "success",
              head_branch: "main",
              head_sha: HEAD,
              created_at: "2026-12-21T12:00:00Z",
              repository: { full_name: repo },
              pull_requests: [{ number: 98, head: { sha: HEAD } }],
            },
          });

          const buildApp = (st) => {
            const doc = makeDocument(GRANT_IDS);
            const credsGet = vi.fn(async () => {
              throw new Error("CANCELLED");
            });
            const app = grantMod.createApp({
              document: doc,
              config: {
                origin: "https://grants.example",
                rpId: "grants.example",
                allowedRepos: [st.repo],
                apiBase: "https://api.github.com",
              },
              location: {
                origin: "https://grants.example",
                search: `?pr=${encodeURIComponent(st.repo)}%2398`,
              },
              credentials: { get: credsGet },
              fetch: async (url) => {
                const u = String(url);
                if (u.includes("/pulls/98/files")) return jsonRes([]);
                if (u.includes("/contents/.sdlc/protected-paths"))
                  return jsonRes({
                    encoding: "base64",
                    content: Buffer.from(".github/workflows/**\n.sdlc/**\n").toString("base64"),
                  });
                if (u.includes("/pulls/98")) return jsonRes(st.pull);
                if (u.includes(`/commits/${HEAD}/check-runs`)) return jsonRes(st.checkRuns);
                if (u.includes(`/commits/${HEAD}`))
                  return jsonRes({ sha: HEAD, commit: { message: st.commitMsg } });
                if (u.includes("/actions/runs/")) return jsonRes(st.wfRun);
                if (u.includes("/timeline")) return jsonRes([]);
                throw new Error(`unexpected ${u}`);
              },
            });
            return { app, doc, credsGet };
          };

          // MUST-1: dotted repo name succeeds with properly escaped dot
          const dotted = makeState(DOTTED_REPO);
          const dApp = buildApp(dotted);
          await dApp.app.start();
          expect(dApp.doc.byId.sign.hidden).toBe(false);

          // MUST-1: myXrepo must NOT match my.repo (proves dot is escaped!)
          const wrongDot = makeState(DOTTED_REPO);
          wrongDot.checkRuns.check_runs[0].details_url =
            "https://github.com/JamesMillerBlog/myXrepo/actions/runs/12345/job/678";
          const wApp = buildApp(wrongDot);
          await wApp.app.start();
          expect(wApp.doc.byId.sign.hidden).toBe(true);

          // NICE-3: Linear link href & rel + XSS escaping (textContent only)
          const card = dApp.doc.byId.list.children[0];
          const heading = card.children[0];
          expect(heading.textContent).toBe('<img src=x onerror="alert(1)">Review');
          const ticketPara = card.children[2];
          const link = ticketPara.children.find((c) => c?.tag === "a");
          expect(link?.href).toBe(`https://linear.app/issue/${TICKET}`);
          expect(link?.rel).toBe("noopener noreferrer");

          // MUST-2: sign() re-checks contract-gate — newer failure aborts BEFORE credentials.get
          const failingBeforeSign = makeState(DOTTED_REPO);
          const fApp = buildApp(failingBeforeSign);
          await fApp.app.start();
          expect(fApp.doc.byId.sign.hidden).toBe(false);
          failingBeforeSign.checkRuns.check_runs.push({
            ...failingBeforeSign.checkRuns.check_runs[0],
            id: 3,
            conclusion: "failure",
            completed_at: "2026-12-21T12:05:00Z",
          });
          failingBeforeSign.checkRuns.total_count = 2;
          await fApp.app.sign();
          expect(fApp.credsGet).not.toHaveBeenCalled();

          // MUST-2: sign() re-checks ticket — changed commit trailer aborts BEFORE credentials.get
          const ticketBeforeSign = makeState(DOTTED_REPO);
          const tApp = buildApp(ticketBeforeSign);
          await tApp.app.start();
          expect(tApp.doc.byId.sign.hidden).toBe(false);
          ticketBeforeSign.commitMsg = "feat\n\nTicket: JAM-999\n";
          await tApp.app.sign();
          expect(tApp.credsGet).not.toHaveBeenCalled();

          // MUST-2: unchanged valid case DOES call credentials.get
          const passingBeforeSign = makeState(DOTTED_REPO);
          const pApp = buildApp(passingBeforeSign);
          await pApp.app.start();
          await pApp.app.sign();
          expect(pApp.credsGet).toHaveBeenCalledTimes(1);
        }
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    }
  }, 20_000);

  it("NICE-2: pr.js exports validateTicketConventions matching ticketBranchPrefix and formatTicketTrailer", async () => {
    const prMod = await import("../src/commands/pr.js");
    expect(typeof prMod.validateTicketConventions).toBe("function");
    expect(
      prMod.validateTicketConventions(
        "JAM-359",
        "sdlc/JAM-359/fix",
        "feat: x\n\nTicket: JAM-359\n",
      ),
    ).toEqual({ ok: true });
    expect(
      prMod.validateTicketConventions(
        "JAM-359",
        "feature/wrong",
        "feat: x\n\nTicket: JAM-359\n",
      ).ok,
    ).toBe(false);
    expect(
      prMod.validateTicketConventions("JAM-359", "sdlc/JAM-359/fix", "feat: x\n").ok,
    ).toBe(false);
  });
});
