// @ts-check
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { canonicalContract } from "../src/lib/contract-format.js";
import { serveRequest, resetApiLimits } from "../relay/private-page.mjs";
import { createContractApp } from "../relay/contract-page.js";
import { createApp } from "../grant-page-src/grant.js";
import { run as runPrework } from "../src/commands/prework.js";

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

function makeBatchPayload({ exp = EXP_VALID, ticket = "JAM-430" } = {}) {
  const { repo, hash, contract } = makeContractPayload({ exp, ticket });
  return {
    kind: "contract-batch",
    scope: { kind: "tickets", label: ticket },
    exp,
    entries: [{ repo, ticket, hash, contract }],
  };
}

function makeTicketExport(ticket = "JAM-430") {
  const schema = {
    v: 1,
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
  return JSON.stringify({
    identifier: ticket,
    description: `## Proof contract\n\n\`\`\`json\n${JSON.stringify(schema)}\n\`\`\`\n`,
  });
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

describe("REQ-LNK-8: batch short links route through grant.js createApp to contract app", () => {
  it("REQ-LNK-8 routes ?kind=contract-batch through createApp, fetches stored payload, verifies hash, and enables Sign", async () => {
    resetApiLimits();
    const kv = makeKvStore();
    const postRes = await serveRequest(
      new Request(`${ORIGIN}/api/short-link`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "batch", payload: JSON.stringify(makeBatchPayload()) }),
      }),
      { SHORT_LINKS: kv },
      { now: () => NOW },
    );
    expect(postRes.status).toBe(200);
    const created = await postRes.json();
    expect(created.url).toContain("?kind=contract-batch");
    const parsedUrl = new URL(created.url);

    const fetchCalls = [];
    const { doc, els } = makeFakeDom();
    const app = createApp({
      document: doc,
      location: { origin: ORIGIN, search: parsedUrl.search, hash: "" },
      config: TEST_CONFIG,
      now: () => NOW,
      win: {},
      fetch: async (u) => {
        fetchCalls.push(String(u));
        return serveRequest(
          new Request(u.startsWith("http") ? u : `${ORIGIN}${u}`, { method: "GET" }),
          { SHORT_LINKS: kv },
          { now: () => NOW },
        );
      },
    });
    await app.start();
    expect(fetchCalls.length).toBe(1);
    expect(fetchCalls[0]).toContain(`/api/short-link/${created.id}`);
    expect(els.get("status").textContent).not.toContain("No pull requests given");
    expect(els.get("sign").hidden).toBe(false);

    // Tampered batch payload through createApp must fail closed
    kv.map.set(`short:${created.id}`, {
      value: JSON.stringify(makeBatchPayload({ ticket: "JAM-999" })),
      opts: {},
    });
    const tamperedDom = makeFakeDom();
    const tamperedApp = createApp({
      document: tamperedDom.doc,
      location: { origin: ORIGIN, search: parsedUrl.search, hash: "" },
      config: TEST_CONFIG,
      now: () => NOW,
      win: {},
      fetch: async (u) =>
        serveRequest(
          new Request(u.startsWith("http") ? u : `${ORIGIN}${u}`, { method: "GET" }),
          { SHORT_LINKS: kv },
          { now: () => NOW },
        ),
    });
    await tamperedApp.start();
    expect(tamperedDom.els.get("sign").hidden).toBe(true);
  });
});

describe("REQ-LNK-9: narrow path-scoped Cloudflare Access service-token policy for /api/short-link", () => {
  it("REQ-LNK-9 keeps root Access policy GitHub-only while defining a non_identity policy scoped to /api/short-link", async () => {
    const accessMod = await import("../relay/access-config.mjs");
    expect(typeof accessMod.shortLinkAccessApplication).toBe("function");

    const rootApp = accessMod.accessApplication({
      ACCESS_GITHUB_IDP_ID: "11111111-1111-4111-8111-111111111111",
      ACCESS_JAMES_EMAIL: "james@example.test",
    });
    expect(rootApp.domain).toBe("grant.jamesmiller.blog");
    expect(rootApp.policies).toHaveLength(1);
    expect(rootApp.policies[0].decision).toBe("allow");
    expect(JSON.stringify(rootApp.policies)).not.toMatch(/bypass|service_auth|non_identity/);

    expect(() => accessMod.shortLinkAccessApplication({})).toThrow(/ACCESS_SHORT_LINK_SERVICE_TOKEN_ID/i);
    expect(() =>
      accessMod.shortLinkAccessApplication({ ACCESS_SHORT_LINK_SERVICE_TOKEN_ID: "not-a-uuid" }),
    ).toThrow(/ACCESS_SHORT_LINK_SERVICE_TOKEN_ID/i);

    const tokenId = "22222222-2222-4222-8222-222222222222";
    const shortLinkApp = accessMod.shortLinkAccessApplication({
      ACCESS_SHORT_LINK_SERVICE_TOKEN_ID: tokenId,
    });
    expect(shortLinkApp.domain).toBe("grant.jamesmiller.blog/api/short-link");
    expect(shortLinkApp.domain).not.toContain("*");
    expect(shortLinkApp.type).toBe("self_hosted");
    expect(shortLinkApp.policies).toHaveLength(1);
    expect(shortLinkApp.policies[0].decision).toBe("non_identity");
    expect(shortLinkApp.policies[0].include).toEqual([{ service_token: { token_id: tokenId } }]);
    expect(JSON.stringify(shortLinkApp.policies)).not.toMatch(/bypass/);
  });
});

describe("REQ-LNK-10: prework authenticates POST /api/short-link with Cloudflare Access service token and fails closed", () => {
  it("REQ-LNK-10 fails closed without fetch when service-token credentials are missing, sends CF-Access headers when set, and never leaks secrets", async () => {
    const fakeId = "test-cf-access-client-id-0001";
    const fakeSecret = "test-cf-access-client-secret-0001";

    // 1. Missing credentials -> fail closed before any network call
    let fetchCalled = false;
    let outMissing = "";
    const missingRes = await runPrework(
      ["JAM-430", "--repo", "JamesMillerBlog/agent-tools", "--file", "-"],
      {
        json: false,
        cwd: REPO_ROOT,
        env: { SDLC_RELAY_URL: ORIGIN },
        stdout: (t) => { outMissing += t; },
        stderr: () => {},
      },
      {
        readInput: async () => makeTicketExport("JAM-430"),
        authority: async () => ({ locked: [] }),
        open: async () => {},
        fetch: async () => {
          fetchCalled = true;
          throw new Error("should not call fetch without Access credentials");
        },
      },
    );
    expect(missingRes.exitCode).toBeGreaterThan(0);
    expect(fetchCalled).toBe(false);
    expect(missingRes.errors.join(" ")).toMatch(/SDLC_ACCESS_CLIENT_ID|SDLC_ACCESS_CLIENT_SECRET/i);
    expect(outMissing).toBe("");

    // 2. Valid credentials -> sends CF-Access headers, returns short URL, never leaks secrets
    resetApiLimits();
    const kv = makeKvStore();
    const seenHeaders = [];
    let outOk = "";
    const okRes = await runPrework(
      ["JAM-430", "--repo", "JamesMillerBlog/agent-tools", "--file", "-"],
      {
        json: false,
        cwd: REPO_ROOT,
        env: {
          SDLC_RELAY_URL: ORIGIN,
          SDLC_ACCESS_CLIENT_ID: fakeId,
          SDLC_ACCESS_CLIENT_SECRET: fakeSecret,
        },
        stdout: (t) => { outOk += t; },
        stderr: () => {},
      },
      {
        readInput: async () => makeTicketExport("JAM-430"),
        authority: async () => ({ locked: [] }),
        open: async () => {},
        fetch: async (url, init = {}) => {
          seenHeaders.push({ url: String(url), headers: init.headers, redirect: init.redirect });
          return serveRequest(
            new Request(String(url), {
              method: init.method,
              headers: init.headers,
              body: init.body,
            }),
            { SHORT_LINKS: kv },
            { now: () => NOW },
          );
        },
      },
    );
    expect(okRes.exitCode).toBe(0);
    expect(seenHeaders).toHaveLength(1);
    expect(seenHeaders[0].headers["CF-Access-Client-Id"]).toBe(fakeId);
    expect(seenHeaders[0].headers["CF-Access-Client-Secret"]).toBe(fakeSecret);
    expect(["manual", "error"]).toContain(seenHeaders[0].redirect);
    expect(okRes.data.approvalUrl.length).toBeLessThan(300);
    expect(okRes.data.approvalUrl).toContain("?kind=contract&id=");
    expect(outOk).not.toContain(fakeId);
    expect(outOk).not.toContain(fakeSecret);
    expect(JSON.stringify(okRes)).not.toContain(fakeId);
    expect(JSON.stringify(okRes)).not.toContain(fakeSecret);

    // 3. Access challenge (302 redirect) -> fails closed without leaking secrets
    const challengedRes = await runPrework(
      ["JAM-430", "--repo", "JamesMillerBlog/agent-tools", "--file", "-"],
      {
        json: false,
        cwd: REPO_ROOT,
        env: {
          SDLC_RELAY_URL: ORIGIN,
          SDLC_ACCESS_CLIENT_ID: fakeId,
          SDLC_ACCESS_CLIENT_SECRET: fakeSecret,
        },
        stdout: () => {},
        stderr: () => {},
      },
      {
        readInput: async () => makeTicketExport("JAM-430"),
        authority: async () => ({ locked: [] }),
        open: async () => {},
        fetch: async () => new Response("", { status: 302, headers: { Location: "https://example.cloudflareaccess.com/cdn-cgi/access/login" } }),
      },
    );
    expect(challengedRes.exitCode).toBeGreaterThan(0);
    expect(challengedRes.errors.join(" ")).not.toContain(fakeId);
    expect(challengedRes.errors.join(" ")).not.toContain(fakeSecret);
  });
});

describe("REQ-LNK-11: --allow-fallback-fragment CLI flag and accurate relay-failure guidance", () => {
  it("REQ-LNK-11 wires --allow-fallback-fragment in single and batch modes and reports actionable remediation on relay failure", async () => {
    const envWithRelay = {
      SDLC_RELAY_URL: ORIGIN,
      SDLC_ACCESS_CLIENT_ID: "test-cf-access-client-id-0001",
      SDLC_ACCESS_CLIENT_SECRET: "test-cf-access-client-secret-0001",
    };
    const failingDeps = {
      readInput: async () => makeTicketExport("JAM-430"),
      authority: async () => ({ locked: [] }),
      open: async () => {},
      fetch: async () => new Response('{"error":"unavailable"}', { status: 503 }),
    };

    // 1. Without flag: fails closed with accurate remediation (not unpassable 'pass offline fallback')
    const noFlagRes = await runPrework(
      ["JAM-430", "--repo", "JamesMillerBlog/agent-tools", "--file", "-"],
      { json: false, cwd: REPO_ROOT, env: envWithRelay, stdout: () => {}, stderr: () => {} },
      failingDeps,
    );
    expect(noFlagRes.exitCode).toBeGreaterThan(0);
    const errText = noFlagRes.errors.join(" ");
    expect(errText).not.toMatch(/pass offline fallback/i);
    expect(errText).toMatch(/--allow-fallback-fragment|SDLC_RELAY_URL/);

    // 2. Single mode with --allow-fallback-fragment: falls back to #fragment
    const singleFallbackRes = await runPrework(
      ["JAM-430", "--repo", "JamesMillerBlog/agent-tools", "--file", "-", "--allow-fallback-fragment"],
      { json: false, cwd: REPO_ROOT, env: envWithRelay, stdout: () => {}, stderr: () => {} },
      failingDeps,
    );
    expect(singleFallbackRes.exitCode).toBe(0);
    expect(singleFallbackRes.data.approvalUrl).toMatch(/^https:\/\/grant\.jamesmiller\.blog\/\?kind=contract#/);

    // 3. Batch mode with --allow-fallback-fragment: falls back to #fragment
    const batchFallbackRes = await runPrework(
      ["--batch", "--repo", "JamesMillerBlog/agent-tools", "--file", "-", "--no-open", "--allow-fallback-fragment"],
      { json: false, cwd: REPO_ROOT, env: envWithRelay, stdout: () => {}, stderr: () => {} },
      failingDeps,
    );
    expect(batchFallbackRes.exitCode).toBe(0);
    expect(batchFallbackRes.data.approvalUrls[0]).toMatch(/^https:\/\/grant\.jamesmiller\.blog\/\?kind=contract&mode=batch#/);
  });
});
