// @ts-check
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { makeDocument, GRANT_IDS } from "./fixtures/fake-dom.js";
import { makeAuthenticator } from "./fixtures/soft-authenticator.js";
import {
  canonicalContract,
  contractBatchPayload,
  contractGrantPayload,
  validateContract,
} from "../src/lib/contract-format.js";
import {
  verifyContractBatchGrant,
  verifyContractGrant,
} from "../src/lib/contract-grant.js";
import { createApp } from "../grant-page-src/grant.js";
import * as contractPage from "../relay/contract-page.js";
import { buildAssets } from "../relay/build-assets.mjs";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const REPO = "JamesMillerBlog/agent-tools";
const ORIGIN = "https://grant.jamesmiller.blog";
const LINEAR_PREFIX = "https://linear.app/james-miller-home-lab/issue/";
const NOW = Date.parse("2027-01-01T18:30:00.000Z");
const EXP = new Date(NOW + 3_600_000).toISOString();

const cleanups = [];
afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

async function sha256Hex(value) {
  const bytes = await globalThis.crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return [...new Uint8Array(bytes)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function makeContractEntry(ticket, claim) {
  const contract = validateContract(ticket, {
    v: 1,
    requirements: [
      { id: "REQ-DEMO-1", claim, check: ["node", "-e", "0"] },
    ],
    "allowed-files": ["src/example.js"],
  });
  const canonical = canonicalContract(contract);
  const hash = await sha256Hex(canonical);
  return { repo: REPO, ticket, hash, contract, canonical };
}

function makePageDoc() {
  return makeDocument({
    ...GRANT_IDS,
    "page-title": "h1",
    "wordmark-label": "span",
    intro: "p",
    "page-footer": "footer",
  });
}

function makeWebAuthnStub(auth) {
  const synthCredId = Buffer.from(auth.credential.credentialId).toString(
    "base64url",
  );
  const credentials = {
    get: vi.fn(async ({ publicKey }) => {
      const assertion = auth.assert({
        entries: [],
        exp: EXP,
        challenge: Buffer.from(publicKey.challenge).toString("base64url"),
      });
      return {
        rawId: new TextEncoder().encode(auth.credential.credentialId),
        response: Object.fromEntries(
          ["authenticatorData", "clientDataJSON", "signature"].map((k) => [
            k,
            Buffer.from(assertion[k], "base64url"),
          ]),
        ),
      };
    }),
  };
  const cfg = {
    ...auth.credential,
    credentialId: synthCredId,
    allowedRepos: [REPO],
    relayUrl: auth.credential.origin,
  };
  return { credentials, cfg, synthCredId };
}

function linksIn(el) {
  return [...el.descendants()].filter((d) => d.tag === "a");
}

function expectLinearLink(link, ticket) {
  expect(link, `missing <a> for ${ticket}`).toBeTruthy();
  expect(link.textContent).toBe(ticket);
  expect(link.attrs.href).toBe(`${LINEAR_PREFIX}${ticket}`);
  expect(link.attrs.target).toBe("_blank");
  expect(link.attrs.rel).toBe("noopener noreferrer");
}

describe("REQ-GPL-1: batch contract page links every ticket in scope label, headings, and ledger status", () => {
  it("REQ-GPL-1 renders clickable Linear links for every ticket in batch scope label, each contract heading, #signed, and ledger status", async () => {
    const auth = makeAuthenticator();
    const { credentials, cfg } = makeWebAuthnStub(auth);
    const e1 = await makeContractEntry("JAM-441", "First batch contract.");
    const e2 = await makeContractEntry("JAM-442", "Second batch contract.");
    const e3 = await makeContractEntry("JAM-443", "Third batch contract.");
    const tickets = ["JAM-441", "JAM-442", "JAM-443"];

    const fragment =
      "#" +
      Buffer.from(
        JSON.stringify({
          kind: "contract-batch",
          scope: { kind: "tickets", label: "JAM-441, JAM-442, JAM-443" },
          exp: EXP,
          entries: [e1, e2, e3].map(({ repo, ticket, hash, contract }) => ({
            repo,
            ticket,
            hash,
            contract,
          })),
        }),
      ).toString("base64url");

    let attempt = 0;
    const fetchMock = vi.fn(async () => {
      attempt += 1;
      if (attempt === 1) {
        return {
          ok: false,
          status: 502,
          json: async () => ({
            ok: false,
            posted: ["JAM-441"],
            failed: ["JAM-442", "JAM-443"],
            results: [
              { repo: REPO, ticket: "JAM-441", status: "posted" },
              { repo: REPO, ticket: "JAM-442", status: "failed" },
              { repo: REPO, ticket: "JAM-443", status: "failed" },
            ],
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          posted: tickets,
          failed: [],
          results: tickets.map((ticket) => ({
            repo: REPO,
            ticket,
            status: "posted",
          })),
        }),
      };
    });

    const doc = makePageDoc();
    const app = contractPage.createContractApp({
      document: doc,
      credentials,
      fetch: fetchMock,
      config: cfg,
      location: {
        origin: cfg.origin,
        search: "?kind=contract&mode=batch",
        hash: fragment,
      },
      now: () => NOW,
    });
    await app.start();

    // 1. Scope label contains clickable links for all 3 tickets
    const summaryCard = [...doc.byId.list.descendants()].find((d) =>
      d.className.includes("summary-card"),
    );
    expect(summaryCard).toBeTruthy();
    const scopeLinks = linksIn(summaryCard);
    expect(scopeLinks).toHaveLength(3);
    for (let i = 0; i < tickets.length; i++) {
      expectLinearLink(scopeLinks[i], tickets[i]);
    }
    expect(summaryCard.textContent).toContain("JAM-441, JAM-442, JAM-443");

    // 2. Every batch contract card heading (h3) has a clickable link for its ticket
    const entryCards = [...doc.byId.list.descendants()].filter((d) =>
      d.className.includes("batch-entry-card"),
    );
    expect(entryCards).toHaveLength(3);
    for (let i = 0; i < tickets.length; i++) {
      const h3 = [...entryCards[i].descendants()].find((d) => d.tag === "h3");
      expect(h3).toBeTruthy();
      expect(h3.textContent).toBe(`${REPO} ${tickets[i]}`);
      const h3Links = linksIn(h3);
      expect(h3Links).toHaveLength(1);
      expectLinearLink(h3Links[0], tickets[i]);
    }

    // 3. Partial ledger status and #signed summary link every ticket
    await app.sign();
    const signedLinks = linksIn(doc.byId.signed);
    expect(signedLinks).toHaveLength(3);
    for (let i = 0; i < tickets.length; i++) {
      expectLinearLink(signedLinks[i], tickets[i]);
    }
    const partialStatusLinks = linksIn(doc.byId.status);
    expect(partialStatusLinks).toHaveLength(3);
    for (let i = 0; i < tickets.length; i++) {
      expectLinearLink(partialStatusLinks[i], tickets[i]);
    }

    // 4. Confirmed ledger status links every landed ticket
    const retryBtn = [...doc.byId.output.descendants()].find(
      (d) => d.tag === "button" && d.className.includes("batch-retry"),
    );
    expect(retryBtn).toBeTruthy();
    await retryBtn.click();
    const okStatusLinks = linksIn(doc.byId.status);
    expect(okStatusLinks).toHaveLength(3);
    for (let i = 0; i < tickets.length; i++) {
      expectLinearLink(okStatusLinks[i], tickets[i]);
    }
  });
});

describe("REQ-GPL-2: single-contract page and merge-grant PR headings link JAM-n tickets", () => {
  it("REQ-GPL-2 links ticket IDs in single-contract summary, title, ledger status, #signed, error box, and merge-grant PR titles", async () => {
    const auth = makeAuthenticator();
    const { credentials, cfg } = makeWebAuthnStub(auth);
    const entry = await makeContractEntry("JAM-443", "Single contract links.");
    const fragment =
      "#" +
      Buffer.from(
        JSON.stringify({
          repo: REPO,
          ticket: "JAM-443",
          title: "JAM-443: Clickable Linear links",
          hash: entry.hash,
          contract: entry.contract,
          exp: EXP,
        }),
      ).toString("base64url");

    // 1. Single contract confirmed flow
    const doc = makePageDoc();
    const app = contractPage.createContractApp({
      document: doc,
      credentials,
      fetch: vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ ok: true, commentId: 9001 }),
      })),
      config: cfg,
      location: { origin: cfg.origin, search: "?kind=contract", hash: fragment },
      now: () => NOW,
    });
    await app.start();

    const summaryCard = [...doc.byId.list.descendants()].find((d) =>
      d.className.includes("summary-card"),
    );
    const summaryLinks = linksIn(summaryCard);
    expect(summaryLinks.length).toBeGreaterThanOrEqual(2);
    for (const l of summaryLinks) expectLinearLink(l, "JAM-443");

    await app.sign();
    expect(linksIn(doc.byId.signed)).toHaveLength(1);
    expectLinearLink(linksIn(doc.byId.signed)[0], "JAM-443");
    expect(linksIn(doc.byId.status)).toHaveLength(1);
    expectLinearLink(linksIn(doc.byId.status)[0], "JAM-443");
    expect(doc.byId.status.textContent).toContain("comment #9001");

    // 2. Single contract error box links ticket too
    const errDoc = makePageDoc();
    const errApp = contractPage.createContractApp({
      document: errDoc,
      credentials,
      fetch: vi.fn(async () => ({
        ok: false,
        status: 500,
        json: async () => ({ ok: false, error: "network_error" }),
      })),
      config: cfg,
      location: { origin: cfg.origin, search: "?kind=contract", hash: fragment },
      now: () => NOW,
    });
    await errApp.start();
    await errApp.sign();
    const errBox = [...errDoc.byId.list.descendants()].find((d) =>
      d.className.includes("approval-error"),
    );
    expect(errBox).toBeTruthy();
    const errLinks = linksIn(errBox);
    expect(errLinks).toHaveLength(1);
    expectLinearLink(errLinks[0], "JAM-443");

    // 3. Merge-grant page PR heading links JAM-n while leaving non-ticket titles plain
    const mergeDoc = makePageDoc();
    const sha = "a".repeat(40);
    const mergeApp = createApp({
      document: mergeDoc,
      credentials: { get: vi.fn() },
      config: {
        origin: ORIGIN,
        rpId: "grant.jamesmiller.blog",
        allowedRepos: [REPO],
        apiBase: "/api/github",
      },
      location: {
        origin: ORIGIN,
        search: `?pr=${encodeURIComponent(`${REPO}#192`)}&pr=${encodeURIComponent(`${REPO}#193`)}`,
      },
      fetch: async (url) => {
        const u = String(url);
        if (u.includes("/pulls/192/files") || u.includes("/pulls/193/files")) {
          return { ok: true, json: async () => [] };
        }
        if (u.includes("/contents/.sdlc/protected-paths")) {
          return {
            ok: true,
            json: async () => ({
              encoding: "base64",
              content: Buffer.from("relay/**\n").toString("base64"),
            }),
          };
        }
        if (u.includes("/check-runs")) {
          return { ok: true, json: async () => ({ check_runs: [] }) };
        }
        if (u.includes("/pulls/192")) {
          return {
            ok: true,
            json: async () => ({
              title: "JAM-443: Grant page ticket links",
              state: "open",
              draft: false,
              head: { sha },
            }),
          };
        }
        return {
          ok: true,
          json: async () => ({
            title: "Plain title without ticket",
            state: "open",
            draft: false,
            head: { sha },
          }),
        };
      },
    });
    await mergeApp.start();
    const cards = mergeDoc.byId.list.children;
    expect(cards).toHaveLength(2);
    const h2WithTicket = cards[0].children[0];
    expect(h2WithTicket.tag).toBe("h2");
    expect(h2WithTicket.textContent).toBe("JAM-443: Grant page ticket links");
    expect(linksIn(h2WithTicket)).toHaveLength(1);
    expectLinearLink(linksIn(h2WithTicket)[0], "JAM-443");

    const h2Plain = cards[1].children[0];
    expect(h2Plain.tag).toBe("h2");
    expect(linksIn(h2Plain)).toHaveLength(0);
  });
});

describe("REQ-GPL-3: display-only byte-identity for signed payload, contract hash, and grant text", () => {
  it("REQ-GPL-3 leaves signed payload, contract hash, Exact signed text, and grant lines byte-identical", async () => {
    const auth = makeAuthenticator();
    const { credentials, cfg, synthCredId } = makeWebAuthnStub(auth);
    const verifyCred = { ...auth.credential, credentialId: synthCredId };
    const e1 = await makeContractEntry("JAM-441", "Byte identity one.");
    const e2 = await makeContractEntry("JAM-443", "Byte identity two.");

    // Single contract
    const singleDoc = makePageDoc();
    const singleFrag =
      "#" +
      Buffer.from(
        JSON.stringify({
          repo: REPO,
          ticket: "JAM-443",
          title: "JAM-443 title",
          hash: e2.hash,
          contract: e2.contract,
          exp: EXP,
        }),
      ).toString("base64url");
    let postedSingle = "";
    const singleApp = contractPage.createContractApp({
      document: singleDoc,
      credentials,
      fetch: vi.fn(async (_u, init) => {
        postedSingle = JSON.parse(init.body).line;
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, commentId: 42 }),
        };
      }),
      config: cfg,
      location: { origin: cfg.origin, search: "?kind=contract", hash: singleFrag },
      now: () => NOW,
    });
    await singleApp.start();

    // Display links are present while Exact signed text stays plain and byte-identical
    const singleSummary = [...singleDoc.byId.list.descendants()].find((d) =>
      d.className.includes("summary-card"),
    );
    expect(linksIn(singleSummary).length).toBeGreaterThanOrEqual(1);

    const singleExact = [...singleDoc.byId.list.descendants()].find((d) =>
      d.className.includes("signed-text-details"),
    );
    expect(linksIn(singleExact)).toHaveLength(0);
    const expectedSinglePreview = `${contractGrantPayload({
      kind: "contract",
      repo: REPO,
      ticket: "JAM-443",
      hash: e2.hash,
      approvedAt: "<approvedAt>",
      exp: EXP,
      mergeGrant: true,
    })}\n\nCanonical contract JSON:\n${e2.canonical}`;
    const singleCode = [...singleExact.descendants()].find((d) => d.tag === "code");
    expect(singleCode.textContent).toBe(expectedSinglePreview);

    await singleApp.sign();
    expect(singleDoc.byId.out.value).toBe(postedSingle);
    const singleVerdict = verifyContractGrant(
      postedSingle,
      verifyCred,
      { repo: REPO, ticket: "JAM-443", hash: e2.hash },
      NOW,
    );
    expect(singleVerdict.valid).toBe(true);

    // Batch contract
    const batchDoc = makePageDoc();
    const batchFrag =
      "#" +
      Buffer.from(
        JSON.stringify({
          kind: "contract-batch",
          scope: { kind: "tickets", label: "JAM-441, JAM-443" },
          exp: EXP,
          entries: [
            { repo: REPO, ticket: "JAM-441", hash: e1.hash, contract: e1.contract },
            { repo: REPO, ticket: "JAM-443", hash: e2.hash, contract: e2.contract },
          ],
        }),
      ).toString("base64url");
    let postedBatch = "";
    const batchApp = contractPage.createContractApp({
      document: batchDoc,
      credentials,
      fetch: vi.fn(async (_u, init) => {
        postedBatch = JSON.parse(init.body).line;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            posted: ["JAM-441", "JAM-443"],
            failed: [],
            results: [
              { repo: REPO, ticket: "JAM-441", status: "posted" },
              { repo: REPO, ticket: "JAM-443", status: "posted" },
            ],
          }),
        };
      }),
      config: cfg,
      location: {
        origin: cfg.origin,
        search: "?kind=contract&mode=batch",
        hash: batchFrag,
      },
      now: () => NOW,
    });
    await batchApp.start();

    const batchExact = [...batchDoc.byId.list.descendants()].find((d) =>
      d.className.includes("signed-text-details"),
    );
    expect(linksIn(batchExact)).toHaveLength(0);
    const expectedBatchPreview = contractBatchPayload({
      kind: "contract-batch",
      scope: { kind: "tickets", label: "JAM-441, JAM-443" },
      permissions: {
        approvePlans: true,
        plannerAmendments: true,
        mergeWhenReady: true,
      },
      entries: [
        { repo: REPO, ticket: "JAM-441", hash: e1.hash },
        { repo: REPO, ticket: "JAM-443", hash: e2.hash },
      ],
      approvedAt: "<approvedAt>",
      exp: EXP,
    });
    const batchCode = [...batchExact.descendants()].find((d) => d.tag === "code");
    expect(batchCode.textContent).toBe(expectedBatchPreview);

    await batchApp.sign();
    expect(batchDoc.byId.out.value).toBe(postedBatch);
    const batchVerdict = verifyContractBatchGrant(postedBatch, verifyCred, NOW);
    expect(batchVerdict.valid).toBe(true);
    expect(batchVerdict.batch.scope.label).toBe("JAM-441, JAM-443");
  });
});

describe("REQ-GPL-4: XSS safety and strict /^JAM-\\d+$/ ticket link matching", () => {
  it("REQ-GPL-4 builds links via createElement/textContent only, never innerHTML, and links only strict JAM-<digits> IDs", async () => {
    const linearTicketUrl = /** @type {any} */ (contractPage).linearTicketUrl;
    expect(typeof linearTicketUrl).toBe("function");
    expect(linearTicketUrl("JAM-1")).toBe(`${LINEAR_PREFIX}JAM-1`);
    expect(linearTicketUrl("JAM-443")).toBe(`${LINEAR_PREFIX}JAM-443`);
    for (const bad of [
      "",
      "JAM-",
      "JAM-abc",
      "JAM-443a",
      "FOOJAM-443",
      "OTHER-443",
      "JAM-443/evil",
      "javascript:alert(1)",
      "<script>JAM-443</script>",
    ]) {
      expect(linearTicketUrl(bad), bad).toBeNull();
    }

    const auth = makeAuthenticator();
    const { credentials, cfg } = makeWebAuthnStub(auth);
    const entry = await makeContractEntry("JAM-443", "XSS test claim.");
    const hostileLabel =
      '<img src=x onerror="alert(1)"><script>alert(2)</script> FOOJAM-111 JAM-222a JAM-333-bad OTHER-444 JAM-443';
    const fragment =
      "#" +
      Buffer.from(
        JSON.stringify({
          kind: "contract-batch",
          scope: { kind: "label", label: hostileLabel },
          exp: EXP,
          entries: [
            {
              repo: REPO,
              ticket: "JAM-443",
              hash: entry.hash,
              contract: entry.contract,
            },
          ],
        }),
      ).toString("base64url");

    const doc = makePageDoc();
    const app = contractPage.createContractApp({
      document: doc,
      credentials,
      fetch: vi.fn(),
      config: cfg,
      location: {
        origin: cfg.origin,
        search: "?kind=contract&mode=batch",
        hash: fragment,
      },
      now: () => NOW,
    });
    await app.start();

    const tags = doc.allTags();
    expect(tags).not.toContain("img");
    expect(tags).not.toContain("script");

    const summaryCard = [...doc.byId.list.descendants()].find((d) =>
      d.className.includes("summary-card"),
    );
    expect(summaryCard.textContent).toContain(hostileLabel);
    const summaryLinks = linksIn(summaryCard);
    expect(summaryLinks).toHaveLength(1);
    expectLinearLink(summaryLinks[0], "JAM-443");

    for (const rel of ["relay/contract-page.js", "grant-page-src/grant.js"]) {
      const src = readFileSync(join(REPO_ROOT, rel), "utf8");
      for (const forbidden of [
        /\binnerHTML\b/,
        /\bouterHTML\b/,
        /\binsertAdjacentHTML\b/,
        /\bdocument\.write\b/,
        /\beval\s*\(/,
      ]) {
        expect(src, `${rel} matched ${forbidden}`).not.toMatch(forbidden);
      }
    }
  });
});

describe("REQ-GPL-5: relay/build-assets.mjs output keeps private-page external-host safety invariant", () => {
  it("REQ-GPL-5 built assets pass the private-page external-host regex and have no credentials: omit", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gpl-assets-"));
    cleanups.push(dir);
    await buildAssets({ destination: dir });
    const builtContract = readFileSync(join(dir, "contract.js"), "utf8");
    const builtGrant = readFileSync(join(dir, "grant.js"), "utf8");
    expect(builtContract).toContain("linear.app/james-miller-home-lab/issue/");
    expect(builtGrant).toContain("linear.app/james-miller-home-lab/issue/");
    for (const name of readdirSync(dir)) {
      const text = readFileSync(join(dir, name), "utf8");
      expect(
        text,
        `${name} contains disallowed literal external URL`,
      ).not.toMatch(
        /https?:\/\/(?!grant\.jamesmiller\.blog(?:[/'"\s]|$)|127\\?\.0)/,
      );
      expect(text, `${name} contains credentials: omit`).not.toMatch(
        /credentials:\s*'omit'/,
      );
    }
  });
});
