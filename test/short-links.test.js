// @ts-check
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { canonicalContract } from "../src/lib/contract-format.js";
import { serveRequest, resetApiLimits } from "../relay/private-page.mjs";
import { createContractApp } from "../relay/contract-page.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const ORIGIN = "https://grant.jamesmiller.blog";
const NOW = Date.parse("2026-12-30T11:00:00.000Z");
const EXP_VALID = "2026-12-31T10:00:00.000Z";
const EXP_EXPIRED = "2026-12-30T10:00:00.000Z";

function makeContractPayload({ exp = EXP_VALID, ticket = "JAM-430" } = {}) {
  const contract = {
    v: 1,
    ticket,
    requirements: [
      {
        id: "REQ-DEMO-1",
        claim: "Demonstrate short-link contract verification without putting contract text in the URL.",
        check: ["npx", "vitest", "run", "test/short-links.test.js"],
      },
    ],
    "allowed-files": ["src/lib/short-link.js"],
    "forbidden-files": ["relay/**"],
  };
  const hash = createHash("sha256").update(canonicalContract(contract)).digest("hex");
  return { repo: "JamesMillerBlog/agent-tools", ticket, hash, contract, exp };
}

function makeKvStore() {
  const map = new Map();
  return {
    map,
    async put(key, value, opts) { map.set(key, { value, opts }); },
    async get(key) { return map.get(key)?.value ?? null; },
  };
}

function makeFakeDom() {
  const els = new Map();
  const makeEl = (id) => ({
    id, hidden: false, disabled: false, textContent: "", value: "", children: [],
    listeners: new Map(), classList: { add() {}, remove() {}, toggle() {} },
    setAttribute() {}, removeAttribute() {},
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = [...nodes]; },
    addEventListener(ev, fn) { this.listeners.set(ev, fn); },
  });
  const doc = {
    title: "",
    getElementById(id) { if (!els.has(id)) els.set(id, makeEl(id)); return els.get(id); },
    createElement(tag) { return makeEl(tag); },
    createTextNode(t) { return { textContent: t }; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
  };
  return { doc, els };
}

const TEST_CONFIG = {
  origin: ORIGIN,
  relayUrl: ORIGIN,
  rpId: "grant.jamesmiller.blog",
  allowedRepos: ["JamesMillerBlog/agent-tools", "JamesMillerBlog/blog"],
  credentialId: "Y3JlZC0x",
};

describe("REQ-LNK-1: short link format (< 300 chars, query-based, no contract text in URL)", () => {
  it("REQ-LNK-1 builds short query-based URLs under 300 chars with id and sha256 hash and zero contract text", async () => {
    const mod = await import("../src/lib/short-link.js");
    const raw = JSON.stringify(makeContractPayload());
    const hash = await mod.hashCanonicalPayload(raw);
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
    const singleUrl = mod.buildShortLinkUrl({ origin: ORIGIN, mode: "single", id: "AbCdEf0123456789_-XY", hash });
    expect(singleUrl.length).toBeLessThan(300);
    expect(singleUrl).toContain("?kind=contract");
    expect(singleUrl).toContain(`h=${hash}`);
    expect(singleUrl).not.toContain("#");
    expect(singleUrl).not.toContain("REQ-DEMO-1");
    expect(mod.buildShortLinkUrl({ origin: ORIGIN, mode: "batch", id: "AbCdEf0123456789_-XY", hash }).length).toBeLessThan(300);
    expect(() => mod.buildShortLinkUrl({ origin: ORIGIN, mode: "single", id: "../bad", hash })).toThrow(/id/i);
    expect(() => mod.buildShortLinkUrl({ origin: ORIGIN, mode: "single", id: "AbCdEf0123456789_-XY", hash: "short" })).toThrow(/hash/i);
  });
});

describe("REQ-LNK-2: short link round-trip through relay store and contract page", () => {
  it("REQ-LNK-2 stores payload via POST /api/short-link, fetches via GET /api/short-link/:id, verifies hash, and enables Sign", async () => {
    resetApiLimits();
    const kv = makeKvStore();
    const postRes = await serveRequest(
      new Request(`${ORIGIN}/api/short-link`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "single", payload: JSON.stringify(makeContractPayload()) }),
      }),
      { SHORT_LINKS: kv },
      { now: () => NOW },
    );
    expect(postRes.status).toBe(200);
    const created = await postRes.json();
    expect(created.url.length).toBeLessThan(300);
    const parsedUrl = new URL(created.url);
    const { doc, els } = makeFakeDom();
    const app = createContractApp({
      document: doc,
      location: { origin: ORIGIN, search: parsedUrl.search, hash: "" },
      config: TEST_CONFIG,
      now: () => NOW,
      fetch: async (u) => serveRequest(new Request(u.startsWith("http") ? u : `${ORIGIN}${u}`, { method: "GET" }), { SHORT_LINKS: kv }, { now: () => NOW }),
    });
    await app.start();
    expect(els.get("sign").hidden).toBe(false);
  });
});

describe("REQ-LNK-3: tampered store or hash mismatch fails closed", () => {
  it("REQ-LNK-3 keeps Sign hidden when stored payload differs from link hash h", async () => {
    resetApiLimits();
    const kv = makeKvStore();
    const postRes = await serveRequest(
      new Request(`${ORIGIN}/api/short-link`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "single", payload: JSON.stringify(makeContractPayload()) }),
      }),
      { SHORT_LINKS: kv },
      { now: () => NOW },
    );
    const created = await postRes.json();
    kv.map.set(`short:${created.id}`, { value: JSON.stringify(makeContractPayload({ ticket: "JAM-999" })), opts: {} });
    const parsedUrl = new URL(created.url);
    const { doc, els } = makeFakeDom();
    const app = createContractApp({
      document: doc,
      location: { origin: ORIGIN, search: parsedUrl.search, hash: "" },
      config: TEST_CONFIG,
      now: () => NOW,
      fetch: async (u) => serveRequest(new Request(u.startsWith("http") ? u : `${ORIGIN}${u}`, { method: "GET" }), { SHORT_LINKS: kv }, { now: () => NOW }),
    });
    await app.start();
    expect(els.get("sign").hidden).toBe(true);
  });
});

describe("REQ-LNK-4: expired short-link payload fails closed", () => {
  it("REQ-LNK-4 keeps Sign hidden when stored contract payload is expired", async () => {
    resetApiLimits();
    const kv = makeKvStore();
    const postRes = await serveRequest(
      new Request(`${ORIGIN}/api/short-link`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "single", payload: JSON.stringify(makeContractPayload({ exp: EXP_EXPIRED })) }),
      }),
      { SHORT_LINKS: kv },
      { now: () => NOW },
    );
    const created = await postRes.json();
    const parsedUrl = new URL(created.url);
    const { doc, els } = makeFakeDom();
    const app = createContractApp({
      document: doc,
      location: { origin: ORIGIN, search: parsedUrl.search, hash: "" },
      config: TEST_CONFIG,
      now: () => NOW,
      fetch: async (u) => serveRequest(new Request(u.startsWith("http") ? u : `${ORIGIN}${u}`, { method: "GET" }), { SHORT_LINKS: kv }, { now: () => NOW }),
    });
    await app.start();
    expect(els.get("sign").hidden).toBe(true);
  });
});

describe("REQ-LNK-5: wrong page origin fails closed before fetching", () => {
  it("REQ-LNK-5 refuses non-matching origin without calling fetch and leaves Sign hidden", async () => {
    let fetchCalled = false;
    const { doc, els } = makeFakeDom();
    const app = createContractApp({
      document: doc,
      location: { origin: "https://evil.example", search: `?kind=contract&id=AbCdEf0123456789_-XY&h=${"a".repeat(64)}`, hash: "" },
      config: TEST_CONFIG,
      now: () => NOW,
      fetch: async () => { fetchCalled = true; throw new Error("should not fetch"); },
    });
    await app.start();
    expect(fetchCalled).toBe(false);
    expect(els.get("sign").hidden).toBe(true);
  });
});

describe("REQ-LNK-6: legacy long #fragment links remain backward compatible", () => {
  it("REQ-LNK-6 still accepts valid legacy #fragment contract URLs when id/h query params are absent", async () => {
    const frag = `#${Buffer.from(JSON.stringify(makeContractPayload())).toString("base64url")}`;
    const { doc, els } = makeFakeDom();
    const app = createContractApp({
      document: doc,
      location: { origin: ORIGIN, search: "?kind=contract", hash: frag },
      config: TEST_CONFIG,
      now: () => NOW,
    });
    await app.start();
    expect(els.get("sign").hidden).toBe(false);
  });
});

describe("REQ-LNK-7: relay/build-assets.mjs bundles short-link.js for Worker static assets", () => {
  it("REQ-LNK-7 includes short-link.js in relay/build-assets.mjs asset list and rewrites contract.js import", () => {
    const ba = readFileSync(join(REPO_ROOT, "relay/build-assets.mjs"), "utf8");
    expect(ba).toContain("short-link.js");
    expect(ba).toContain("./short-link.js");
  });
});
