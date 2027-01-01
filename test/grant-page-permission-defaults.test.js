// @ts-check
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  materializeBatchEntryGrant,
  verifyContractBatchGrant,
  verifyContractGrant,
} from "../src/lib/contract-grant.js";
import { createApp } from "../grant-page-src/grant.js";
import * as contractPage from "../relay/contract-page.js";
import { buildAssets } from "../relay/build-assets.mjs";

const REPO = "JamesMillerBlog/agent-tools";
const ORIGIN = "https://grant.jamesmiller.blog";
const NOW = Date.parse("2027-01-01T19:00:00.000Z");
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
  const verifyCred = { ...auth.credential, credentialId: synthCredId };
  return { credentials, cfg, verifyCred };
}

function findInput(doc, cls) {
  return [...doc.byId.list.descendants()].find(
    (n) => n.tag === "input" && n.className.split(/\s+/).includes(cls),
  );
}

async function setCheckbox(input, checked) {
  expect(input, "checkbox element missing").toBeTruthy();
  input.checked = checked;
  for (const fn of input.listeners.change ?? []) {
    await fn({ target: input });
  }
}

async function makeBatchHarness({ viaCreateApp = false } = {}) {
  const auth = makeAuthenticator();
  const { credentials, cfg, verifyCred } = makeWebAuthnStub(auth);
  const e1 = await makeContractEntry("JAM-448", "First batch entry.");
  const e2 = await makeContractEntry("JAM-449", "Second batch entry.");
  const fragment =
    "#" +
    Buffer.from(
      JSON.stringify({
        kind: "contract-batch",
        scope: { kind: "tickets", label: "JAM-448, JAM-449" },
        exp: EXP,
        entries: [e1, e2].map(({ repo, ticket, hash, contract }) => ({
          repo,
          ticket,
          hash,
          contract,
        })),
      }),
    ).toString("base64url");

  const postedLines = [];
  const fetchMock = vi.fn(async (_url, init) => {
    postedLines.push(JSON.parse(init.body).line);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        posted: ["JAM-448", "JAM-449"],
        failed: [],
        results: [
          { repo: REPO, ticket: "JAM-448", status: "posted" },
          { repo: REPO, ticket: "JAM-449", status: "posted" },
        ],
      }),
    };
  });

  const doc = makePageDoc();
  const opts = {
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
  };
  const app = viaCreateApp
    ? createApp({ ...opts, win: {} })
    : contractPage.createContractApp(opts);
  await app.start();
  return { doc, app, verifyCred, postedLines, e1, e2 };
}

async function makeSingleHarness() {
  const auth = makeAuthenticator();
  const { credentials, cfg, verifyCred } = makeWebAuthnStub(auth);
  const entry = await makeContractEntry("JAM-448", "Single contract entry.");
  const fragment =
    "#" +
    Buffer.from(
      JSON.stringify({
        repo: REPO,
        ticket: "JAM-448",
        title: "JAM-448: Default checked permissions",
        hash: entry.hash,
        contract: entry.contract,
        exp: EXP,
      }),
    ).toString("base64url");

  const postedLines = [];
  const fetchMock = vi.fn(async (_url, init) => {
    postedLines.push(JSON.parse(init.body).line);
    return {
      ok: true,
      status: 200,
      json: async () => ({ ok: true, commentId: 44801 }),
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
      search: "?kind=contract",
      hash: fragment,
    },
    now: () => NOW,
  });
  await app.start();
  return { doc, app, verifyCred, postedLines, entry };
}

describe("REQ-GPD-1: batch contract page ticks all three permission checkboxes by default and signs all true", () => {
  it("REQ-GPD-1 defaults approvePlans, plannerAmendments, and mergeWhenReady to checked and signs all three true", async () => {
    const h = await makeBatchHarness();
    const cbPlans = findInput(h.doc, "perm-approve-plans");
    const cbAmend = findInput(h.doc, "perm-planner-amendments");
    const cbMerge = findInput(h.doc, "perm-merge-when-ready");

    expect(cbPlans?.checked).toBe(true);
    expect(cbAmend?.checked).toBe(true);
    expect(cbMerge?.checked).toBe(true);
    expect(h.doc.byId.sign.hidden).toBe(false);
    expect(h.doc.byId.sign.disabled).toBe(false);

    const exactCode = [...h.doc.byId.list.descendants()].find(
      (d) =>
        d.tag === "pre" && d.className.split(/\s+/).includes("signed-text"),
    );
    expect(exactCode).toBeTruthy();
    const expectedPreview = contractBatchPayload({
      kind: "contract-batch",
      scope: { kind: "tickets", label: "JAM-448, JAM-449" },
      permissions: {
        approvePlans: true,
        plannerAmendments: true,
        mergeWhenReady: true,
      },
      entries: [
        { repo: REPO, ticket: "JAM-448", hash: h.e1.hash },
        { repo: REPO, ticket: "JAM-449", hash: h.e2.hash },
      ],
      approvedAt: "<approvedAt>",
      exp: EXP,
    });
    expect(exactCode.textContent).toBe(expectedPreview);

    await h.app.sign();
    expect(h.postedLines).toHaveLength(1);
    const verdict = verifyContractBatchGrant(
      h.postedLines[0],
      h.verifyCred,
      NOW,
    );
    expect(verdict.valid).toBe(true);
    expect(verdict.batch.permissions).toEqual({
      approvePlans: true,
      plannerAmendments: true,
      mergeWhenReady: true,
    });

    const materialized = materializeBatchEntryGrant(verdict.batch, {
      repo: REPO,
      ticket: "JAM-448",
      hash: h.e1.hash,
    });
    const entryVerdict = verifyContractGrant(
      materialized.line,
      h.verifyCred,
      { repo: REPO, ticket: "JAM-448", hash: h.e1.hash, requireMergeGrant: true },
      NOW,
    );
    expect(entryVerdict.valid).toBe(true);
    expect(entryVerdict.mergeGrant).toBe(true);

    // Also verify default checked state when routed through createApp (grant-page-src/grant.js)
    const viaApp = await makeBatchHarness({ viaCreateApp: true });
    expect(findInput(viaApp.doc, "perm-approve-plans")?.checked).toBe(true);
    expect(findInput(viaApp.doc, "perm-planner-amendments")?.checked).toBe(true);
    expect(findInput(viaApp.doc, "perm-merge-when-ready")?.checked).toBe(true);
  });
});

describe("REQ-GPD-2: batch signer can untick or re-tick checkboxes and signed permissions always match final box state", () => {
  it("REQ-GPD-2 signs false for any unticked box, signs all true when re-ticked, and disables Sign if all three are unticked", async () => {
    // 1. Untick plannerAmendments only -> signs { true, false, true }
    const h1 = await makeBatchHarness();
    await setCheckbox(findInput(h1.doc, "perm-planner-amendments"), false);
    await h1.app.sign();
    const v1 = verifyContractBatchGrant(h1.postedLines[0], h1.verifyCred, NOW);
    expect(v1.valid).toBe(true);
    expect(v1.batch.permissions).toEqual({
      approvePlans: true,
      plannerAmendments: false,
      mergeWhenReady: true,
    });

    // 2. Untick mergeWhenReady only -> signs { true, true, false } and omits mergeGrant on materialized entry
    const h2 = await makeBatchHarness();
    await setCheckbox(findInput(h2.doc, "perm-merge-when-ready"), false);
    await h2.app.sign();
    const v2 = verifyContractBatchGrant(h2.postedLines[0], h2.verifyCred, NOW);
    expect(v2.valid).toBe(true);
    expect(v2.batch.permissions).toEqual({
      approvePlans: true,
      plannerAmendments: true,
      mergeWhenReady: false,
    });
    const m2 = materializeBatchEntryGrant(v2.batch, {
      repo: REPO,
      ticket: "JAM-448",
      hash: h2.e1.hash,
    });
    const ev2 = verifyContractGrant(
      m2.line,
      h2.verifyCred,
      { repo: REPO, ticket: "JAM-448", hash: h2.e1.hash },
      NOW,
    );
    expect(ev2.valid).toBe(true);
    expect(ev2.mergeGrant).toBe(false);

    // 3. Untick approvePlans only -> signs { false, true, true }
    const h3 = await makeBatchHarness();
    await setCheckbox(findInput(h3.doc, "perm-approve-plans"), false);
    await h3.app.sign();
    const v3 = verifyContractBatchGrant(h3.postedLines[0], h3.verifyCred, NOW);
    expect(v3.valid).toBe(true);
    expect(v3.batch.permissions).toEqual({
      approvePlans: false,
      plannerAmendments: true,
      mergeWhenReady: true,
    });

    // 4. Untick all three -> Sign disabled; re-tick all three -> Sign enabled and signs all true
    const h4 = await makeBatchHarness();
    const cbPlans = findInput(h4.doc, "perm-approve-plans");
    const cbAmend = findInput(h4.doc, "perm-planner-amendments");
    const cbMerge = findInput(h4.doc, "perm-merge-when-ready");
    await setCheckbox(cbPlans, false);
    await setCheckbox(cbAmend, false);
    await setCheckbox(cbMerge, false);
    expect(h4.doc.byId.sign.disabled).toBe(true);

    await setCheckbox(cbPlans, true);
    await setCheckbox(cbAmend, true);
    await setCheckbox(cbMerge, true);
    expect(h4.doc.byId.sign.disabled).toBe(false);
    await h4.app.sign();
    const v4 = verifyContractBatchGrant(h4.postedLines[0], h4.verifyCred, NOW);
    expect(v4.valid).toBe(true);
    expect(v4.batch.permissions).toEqual({
      approvePlans: true,
      plannerAmendments: true,
      mergeWhenReady: true,
    });
  });
});

describe("REQ-GPD-3: single-contract page defaults mergeGrant checkbox to checked and signs final box state", () => {
  it("REQ-GPD-3 defaults single-contract mergeGrant checkbox to checked, unticking omits mergeGrant, and re-ticking signs mergeGrant: true", async () => {
    // 1. Default state: checked -> signs mergeGrant: true
    const hDef = await makeSingleHarness();
    const cbDef = findInput(hDef.doc, "perm-merge-grant");
    expect(cbDef?.checked).toBe(true);

    const exactDef = [...hDef.doc.byId.list.descendants()].find(
      (d) =>
        d.tag === "pre" && d.className.split(/\s+/).includes("signed-text"),
    );
    expect(exactDef.textContent).toBe(
      `${contractGrantPayload({
        kind: "contract",
        repo: REPO,
        ticket: "JAM-448",
        hash: hDef.entry.hash,
        approvedAt: "<approvedAt>",
        exp: EXP,
        mergeGrant: true,
      })}\n\nCanonical contract JSON:\n${hDef.entry.canonical}`,
    );

    await hDef.app.sign();
    const vDef = verifyContractGrant(
      hDef.postedLines[0],
      hDef.verifyCred,
      { repo: REPO, ticket: "JAM-448", hash: hDef.entry.hash, requireMergeGrant: true },
      NOW,
    );
    expect(vDef.valid).toBe(true);
    expect(vDef.mergeGrant).toBe(true);
    expect(vDef.grant.mergeGrant).toBe(true);

    // 2. Untick -> Exact signed text omits mergeGrant, and signed grant has mergeGrant === undefined
    const hUntick = await makeSingleHarness();
    await setCheckbox(findInput(hUntick.doc, "perm-merge-grant"), false);
    const exactUntick = [...hUntick.doc.byId.list.descendants()].find(
      (d) =>
        d.tag === "pre" && d.className.split(/\s+/).includes("signed-text"),
    );
    expect(exactUntick.textContent).toBe(
      `${contractGrantPayload({
        kind: "contract",
        repo: REPO,
        ticket: "JAM-448",
        hash: hUntick.entry.hash,
        approvedAt: "<approvedAt>",
        exp: EXP,
      })}\n\nCanonical contract JSON:\n${hUntick.entry.canonical}`,
    );

    await hUntick.app.sign();
    const vUntick = verifyContractGrant(
      hUntick.postedLines[0],
      hUntick.verifyCred,
      { repo: REPO, ticket: "JAM-448", hash: hUntick.entry.hash },
      NOW,
    );
    expect(vUntick.valid).toBe(true);
    expect(vUntick.mergeGrant).toBe(false);
    expect(vUntick.grant.mergeGrant).toBeUndefined();

    // 3. Untick then re-tick -> signs mergeGrant: true
    const hRetick = await makeSingleHarness();
    const cbRetick = findInput(hRetick.doc, "perm-merge-grant");
    await setCheckbox(cbRetick, false);
    await setCheckbox(cbRetick, true);
    await hRetick.app.sign();
    const vRetick = verifyContractGrant(
      hRetick.postedLines[0],
      hRetick.verifyCred,
      { repo: REPO, ticket: "JAM-448", hash: hRetick.entry.hash, requireMergeGrant: true },
      NOW,
    );
    expect(vRetick.valid).toBe(true);
    expect(vRetick.mergeGrant).toBe(true);
  });
});

describe("REQ-GPD-4: merge-grant restricted-files box stays unchecked by default and signed payload format/hashes stay unchanged", () => {
  it("REQ-GPD-4 leaves merge-grant restricted-files box unchecked with no contract permission boxes on merge-grant view", async () => {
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
        search: `?pr=${encodeURIComponent(`${REPO}#195`)}`,
      },
      fetch: async (url) => {
        const u = String(url);
        if (u.includes("/pulls/195/files")) {
          return {
            ok: true,
            json: async () => [
              {
                filename: "relay/contract-page.js",
                status: "modified",
                sha: "b".repeat(40),
                additions: 2,
                deletions: 2,
              },
            ],
          };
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
        return {
          ok: true,
          json: async () => ({
            title: "JAM-448: Default permission boxes",
            state: "open",
            draft: false,
            head: { sha },
          }),
        };
      },
    });
    await mergeApp.start();

    expect(findInput(mergeDoc, "perm-approve-plans")).toBeUndefined();
    expect(findInput(mergeDoc, "perm-planner-amendments")).toBeUndefined();
    expect(findInput(mergeDoc, "perm-merge-when-ready")).toBeUndefined();
    expect(findInput(mergeDoc, "perm-merge-grant")).toBeUndefined();

    const restrictedBox = [...mergeDoc.byId.list.descendants()].find(
      (d) => d.tag === "input" && d.id === "restricted-approve-0",
    );
    expect(restrictedBox).toBeTruthy();
    expect(restrictedBox.checked).toBe(false);
    expect(mergeDoc.byId.sign.disabled).toBe(true);
  });
});

describe("REQ-GPD-5: relay/build-assets.mjs bundles default-checked permissions while preserving asset safety invariants", () => {
  it("REQ-GPD-5 builds Worker assets with default-checked permissions and keeps external-host and credentials invariants", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gpd-assets-"));
    cleanups.push(dir);
    await buildAssets({ destination: dir });
    const builtContract = readFileSync(join(dir, "contract.js"), "utf8");
    expect(builtContract).toMatch(/plannerAmendments:\s*true/);
    expect(builtContract).toMatch(/mergeWhenReady:\s*true/);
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
