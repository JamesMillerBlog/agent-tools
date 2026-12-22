import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const origin = "https://grant.jamesmiller.blog";
const expectedCsp =
  "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

async function fixtureJson(url) {
  try {
    return JSON.parse(await readFile(url, "utf8"));
  } catch {
    assert.fail("Missing or invalid JSON fixture");
  }
}

async function built() {
  const { buildAssets } = await import("./build-assets.mjs");
  const directory = await mkdtemp(join(tmpdir(), "private-page-"));
  await buildAssets({ destination: directory });
  return directory;
}

function assets(directory) {
  return {
    fetch: async (request) => {
      try {
        // Match Wrangler's html_handling = "none": ASSETS does NOT map "/" to "/index.html".
        const pathname = new URL(request.url).pathname;
        const name = pathname.slice(1);
        if (!/^[\w.-]+$/.test(name))
          return new Response("not found", { status: 404 });
        const body =
          request.method === "HEAD" ? null : await readFile(join(directory, name));
        return new Response(body, {
          headers: {
            "Content-Type": name.endsWith(".html") ? "text/html" : "text/plain",
          },
        });
      } catch {
        return new Response("not found", { status: 404 });
      }
    },
  };
}

test("deterministic assets use private origin and no external network hosts", async () => {
  const directory = await built();
  try {
    const config = (await import(pathToFileURL(join(directory, "config.js"))))
      .default;
    assert.equal(config.origin, origin);
    assert.equal(config.rpId, "grant.jamesmiller.blog");
    assert.equal(config.apiBase, "/api/github");
    assert.equal(config.relayUrl, origin);
    const first = {};
    for (const name of await readdir(directory)) {
      const text = await readFile(join(directory, name), "utf8");
      assert.doesNotMatch(
        text,
        /https?:\/\/(?!grant\.jamesmiller\.blog(?:[/'"\s]|$)|127\\?\.0)/,
      );
      assert.doesNotMatch(text, /credentials:\s*'omit'/);
      first[name] = text;
    }
    const { buildAssets } = await import("./build-assets.mjs");
    await buildAssets({ destination: directory });
    for (const name of await readdir(directory))
      assert.equal(await readFile(join(directory, name), "utf8"), first[name]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("Worker serves both pages and CSP on assets, API, refusal, preflight, missing files and exceptions", async () => {
  const directory = await built();
  try {
    const worker = (await import("./worker.js")).default;
    const env = { ASSETS: assets(directory), ALLOWED_ORIGIN: origin };
    for (const path of ["/", "/index.html", "/register.html"]) {
      const res = await worker.fetch(new Request(origin + path), env);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("Content-Security-Policy"), expectedCsp);
      const html = await res.text();
      assert.match(html, /<html/);
      assert.ok(html.includes(`content="${expectedCsp}"`));
    }
    for (const path of [
      "/style.css",
      "/config.js",
      "/grant.js",
      "/register.js",
      "/challenge.js",
    ]) {
      const res = await worker.fetch(new Request(origin + path), env);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("Content-Security-Policy"), expectedCsp);
    }
    const alias = await worker.fetch(
      new Request("https://sdlc-grant-relay.example.workers.dev/"),
      env,
    );
    assert.equal(alias.status, 404);
    assert.equal(alias.headers.get("Content-Security-Policy"), expectedCsp);
    const wrangler = await readFile(
      new URL("./wrangler.toml", import.meta.url),
      "utf8",
    );
    assert.match(wrangler, /workers_dev = false/);
    assert.match(wrangler, /preview_urls = false/);
    assert.match(wrangler, /run_worker_first = true/);
    assert.match(wrangler, /ALLOWED_ORIGIN = "https:\/\/grant\.jamesmiller\.blog"/);
    // CREDENTIAL_JSON mirrors the (still old-origin) registered credential until the admin
    // patch lands (drift-tested by test/relay.test.js); deploy-private.mjs never ships it
    // as-is for the private origin.
    for (const [path, init, status] of [
      ["/missing", {}, 404],
      ["/grant", {}, 405],
      ["/grant", { method: "OPTIONS", headers: { Origin: origin } }, 204],
      [
        "/grant",
        {
          method: "POST",
          headers: { Origin: origin, "Content-Type": "application/json" },
          body: "{}",
        },
        400,
      ],
      [
        "/grant",
        { method: "POST", headers: { Origin: "https://evil.example" } },
        403,
      ],
      ["/api/github/repos/other/repo/pulls/1", {}, 404],
    ]) {
      const res = await worker.fetch(new Request(origin + path, init), env);
      assert.equal(res.status, status, path);
      assert.equal(
        res.headers.get("Content-Security-Policy"),
        expectedCsp,
        path,
      );
      assert.equal(
        [...res.headers.keys()].some((key) =>
          key.startsWith("access-control-"),
        ),
        false,
      );
    }
    const failed = await worker.fetch(new Request(origin + "/"), {
      ...env,
      ASSETS: {
        fetch() {
          throw new Error("fixture");
        },
      },
    });
    assert.equal(failed.status, 502);
    assert.equal(failed.headers.get("Content-Security-Policy"), expectedCsp);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("root path serves /index.html with identical headers/body, query preserved, HEAD works, non-GET/HEAD 405, docs clean", async () => {
  const directory = await built();
  try {
    const worker = (await import("./worker.js")).default;
    const seenUrls = [];
    const baseAssets = assets(directory);
    const env = {
      ASSETS: {
        fetch: async (req) => {
          seenUrls.push(req.url);
          return baseAssets.fetch(req);
        },
      },
      ALLOWED_ORIGIN: origin,
    };

    const indexRes = await worker.fetch(new Request(origin + "/index.html"), env);
    assert.equal(indexRes.status, 200);
    const indexBody = await indexRes.text();
    const indexHeaders = Object.fromEntries([...indexRes.headers.entries()]);

    for (const path of ["/", "/?kind=contract"]) {
      seenUrls.length = 0;
      const res = await worker.fetch(new Request(origin + path), env);
      assert.equal(res.status, 200, path);
      assert.equal(await res.text(), indexBody, `${path} body matches /index.html`);
      assert.deepEqual(
        Object.fromEntries([...res.headers.entries()]),
        indexHeaders,
        `${path} headers match /index.html`,
      );
      const expectedSearch = path.includes("?") ? path.slice(path.indexOf("?")) : "";
      assert.equal(
        seenUrls[0],
        `${origin}/index.html${expectedSearch}`,
        `${path} preserves query string`,
      );

      const headRes = await worker.fetch(
        new Request(origin + path, { method: "HEAD" }),
        env,
      );
      assert.equal(headRes.status, 200, `HEAD ${path}`);
      assert.equal(await headRes.text(), "", `HEAD ${path} empty body`);
      assert.deepEqual(
        Object.fromEntries([...headRes.headers.entries()]),
        indexHeaders,
        `HEAD ${path} headers match /index.html`,
      );
    }

    for (const method of ["POST", "PUT", "DELETE", "PATCH"]) {
      const res = await worker.fetch(new Request(origin + "/", { method }), env);
      assert.equal(res.status, 405, `${method} /`);
      assert.equal(res.headers.get("Content-Security-Policy"), expectedCsp);
    }

    const missing = await worker.fetch(new Request(origin + "/does-not-exist"), env);
    assert.equal(missing.status, 404);
    assert.equal(missing.headers.get("Content-Security-Policy"), expectedCsp);

    const rootDir = new URL("../", import.meta.url);
    const docDirs = ["docs", "patches"];
    const docFiles = [];
    for (const rel of ["README.md", "grant-page-src/README.md"]) {
      try {
        docFiles.push([rel, await readFile(new URL(rel, rootDir), "utf8")]);
      } catch {
        // Optional root README.md may not exist.
      }
    }
    const collectMd = async (relDir) => {
      for (const entry of await readdir(new URL(relDir, rootDir), { withFileTypes: true })) {
        const rel = `${relDir}/${entry.name}`;
        if (entry.isDirectory()) await collectMd(rel);
        else if (entry.name.endsWith(".md")) {
          docFiles.push([rel, await readFile(new URL(rel, rootDir), "utf8")]);
        }
      }
    };
    for (const d of docDirs) await collectMd(d);
    for (const [rel, text] of docFiles) {
      assert.doesNotMatch(
        text,
        /grant\.jamesmiller\.blog\/index\.html/,
        `${rel} must not link to /index.html on grant.jamesmiller.blog`,
      );
      assert.doesNotMatch(
        text,
        /(?:open|visit|navigate to)\s+`?\/index\.html/i,
        `${rel} must not instruct opening /index.html`,
      );
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("GitHub read proxy is bounded, public-only and rejects arbitrary URLs and methods", async () => {
  const { serveRequest } = await import("./private-page.mjs");
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    return new Response('{"state":"open"}', {
      headers: { "Set-Cookie": "bad=1", "Access-Control-Allow-Origin": "*" },
    });
  };
  const res = await serveRequest(
    new Request(
      origin + "/api/github/repos/JamesMillerBlog/agent-tools/pulls/123",
    ),
    {},
    { fetch },
  );
  assert.equal(res.status, 200);
  assert.equal(
    calls[0].url,
    "https://api.github.com/repos/JamesMillerBlog/agent-tools/pulls/123",
  );
  assert.equal(calls[0].init.headers.Authorization, undefined);
  assert.equal(res.headers.get("Set-Cookie"), null);
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), null);
  for (const path of [
    "/api/github/https://evil.example",
    "/api/github/repos/JamesMillerBlog/agent-tools/pulls/1?redirect=evil",
    "/api/github/repos/JamesMillerBlog/agent-tools/issues/1",
  ]) {
    assert.equal(
      (await serveRequest(new Request(origin + path), {}, { fetch })).status,
      404,
    );
  }
  const denied = await serveRequest(
    new Request(
      origin + "/api/github/repos/JamesMillerBlog/agent-tools/pulls/123",
      { method: "POST" },
    ),
    {},
    { fetch },
  );
  assert.equal(denied.status, 405);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.redirect, "manual");
});

test("proxy bounds per-IP/global requests, declared and streamed bodies, and does not echo tokens", async () => {
  const {
    serveRequest,
    resetApiLimits,
    API_MAX_BYTES,
    API_PER_IP,
    API_GLOBAL,
  } = await import("./private-page.mjs");
  const url =
    origin + "/api/github/repos/JamesMillerBlog/agent-tools/pulls/123";
  const secret = "FAKE-SECRET-NOT-A-CREDENTIAL";
  let calls = 0;
  const fetch = async (_url, init) => {
    calls += 1;
    assert.doesNotMatch(
      JSON.stringify(init),
      /FAKE-SECRET|Authorization|Cookie/,
    );
    return new Response(JSON.stringify({ state: "open", token: secret }), {
      headers: { Authorization: secret, "X-Debug-Token": secret },
    });
  };
  resetApiLimits();
  const env = { RELAY_APP_PRIVATE_KEY: secret, GH_TOKEN: secret };
  const first = await serveRequest(new Request(url), env, {
    fetch,
    now: () => 60_000,
  });
  assert.doesNotMatch(await first.text(), /FAKE-SECRET/);
  assert.doesNotMatch(JSON.stringify([...first.headers]), /FAKE-SECRET/);
  for (let i = 1; i < API_PER_IP; i++)
    assert.equal(
      (await serveRequest(new Request(url), env, { fetch, now: () => 60_000 }))
        .status,
      200,
    );
  assert.equal(
    (await serveRequest(new Request(url), env, { fetch, now: () => 60_000 }))
      .status,
    429,
  );
  assert.equal(calls, API_PER_IP);
  resetApiLimits();
  for (let i = 0; i < API_GLOBAL; i++) {
    const request = new Request(url, {
      headers: { "CF-Connecting-IP": `test-${i}` },
    });
    assert.equal(
      (await serveRequest(request, {}, { fetch, now: () => 60_000 })).status,
      200,
    );
  }
  assert.equal(
    (await serveRequest(new Request(url), {}, { fetch, now: () => 60_000 }))
      .status,
    429,
  );
  resetApiLimits();
  for (const upstream of [
    new Response("{}", {
      headers: { "Content-Length": String(API_MAX_BYTES + 1) },
    }),
    new Response("x".repeat(API_MAX_BYTES + 1)),
    new Response(secret, { status: 500 }),
  ]) {
    const result = await serveRequest(new Request(url), env, {
      fetch: async () => upstream,
    });
    assert.equal(result.status, 502);
    assert.equal(result.headers.get("Content-Security-Policy"), expectedCsp);
    assert.doesNotMatch(await result.text(), /FAKE-SECRET/);
  }
});

test("Access config restricts one GitHub identity, one allow policy and thirty-day session", async () => {
  const { accessApplication } = await import("./access-config.mjs");
  const template = await fixtureJson(new URL("./access.json", import.meta.url));
  assert.equal(template.identity_provider.type, "github");
  assert.equal(template.identity_provider.id, "${ACCESS_GITHUB_IDP_ID}");
  assert.throws(() => accessApplication({}), /ACCESS_/);
  const app = accessApplication({
    ACCESS_GITHUB_IDP_ID: "11111111-1111-4111-8111-111111111111",
    ACCESS_JAMES_EMAIL: "james@example.test",
  });
  assert.equal(app.domain, "grant.jamesmiller.blog");
  assert.equal(app.session_duration, "720h");
  assert.equal(app.type, "self_hosted");
  assert.deepEqual(app.allowed_idps, ["11111111-1111-4111-8111-111111111111"]);
  assert.equal(app.policies.length, 1);
  assert.equal(app.policies[0].decision, "allow");
  assert.deepEqual(app.policies[0].include, [
    { email: { email: "james@example.test" } },
  ]);
  assert.deepEqual(app.policies[0].require, [
    { login_method: { id: app.allowed_idps[0] } },
  ]);
  assert.equal(app.options_preflight_bypass, false);
  assert.doesNotMatch(JSON.stringify(app.policies), /bypass|service_auth/);
  assert.throws(
    () =>
      accessApplication({
        ACCESS_GITHUB_IDP_ID: app.allowed_idps[0],
        ACCESS_JAMES_EMAIL: "one@example.test,two@example.test",
      }),
    /email/i,
  );
});

test("admin patch touches only credential origin and rpId; registration template contains placeholders", async () => {
  const patch = await fixtureJson(
    new URL(
      "../patches/grant-private/credential-origin.patch.json",
      import.meta.url,
    ),
  );
  assert.deepEqual(patch, [
    { op: "replace", path: "/origin", value: origin },
    { op: "replace", path: "/rpId", value: "grant.jamesmiller.blog" },
  ]);
  const template = await fixtureJson(
    new URL(
      "../patches/grant-private/credential-registration.template.json",
      import.meta.url,
    ),
  );
  assert.match(template.credentialId, /REPLACE_AFTER_REGISTRATION/);
  assert.match(template.publicKeyJwk.x, /REPLACE_AFTER_REGISTRATION/);
  assert.match(template.publicKeyJwk.y, /REPLACE_AFTER_REGISTRATION/);
  assert.equal(template.origin, origin);
  assert.equal(template.rpId, "grant.jamesmiller.blog");
  assert.doesNotMatch(
    JSON.stringify({ patch, template }),
    /james-miller-blog\.github\.io/,
  );
  const before = {
    ...template,
    origin: "https://james-miller-blog.github.io",
    rpId: "james-miller-blog.github.io",
  };
  const after = structuredClone(before);
  for (const op of patch) after[op.path.slice(1)] = op.value;
  assert.doesNotMatch(JSON.stringify(after), /james-miller-blog\.github\.io/);
  assert.deepEqual(after.publicKeyJwk, before.publicKeyJwk);
  assert.equal(after.credentialId, before.credentialId);
  assert.deepEqual(
    Object.keys(after)
      .filter(
        (key) => JSON.stringify(after[key]) !== JSON.stringify(before[key]),
      )
      .sort(),
    ["origin", "rpId"],
  );
});

test("deployment is bootstrap-first and unchanged second invocation is a no-op", async () => {
  const { deploymentCredential, unchangedDeployment } = await import(
    "./deploy-private.mjs"
  );
  assert.equal(
    deploymentCredential({
      origin: "https://old.example",
      rpId: "old.example",
    }),
    null,
  );
  assert.throws(
    () => deploymentCredential({ origin, rpId: "grant.jamesmiller.blog" }),
    /placeholders/,
  );
  const registered = {
    origin,
    rpId: "grant.jamesmiller.blog",
    credentialId: "public-test-id",
    publicKeyJwk: {
      kty: "EC",
      crv: "P-256",
      x: "A".repeat(43),
      y: "B".repeat(43),
    },
  };
  assert.deepEqual(deploymentCredential(registered), registered);
  assert.equal(unchangedDeployment({ fingerprint: "same" }, "same"), true);
  assert.equal(unchangedDeployment({ fingerprint: "old" }, "new"), false);
  assert.equal(unchangedDeployment(null, "new"), false);
});

test("GitHub reads use the Worker's installation token, never leak it, and refuse redirects", async () => {
  const { serveRequest, resetApiLimits } = await import("./private-page.mjs");
  const url = `${origin}/api/github/repos/JamesMillerBlog/blog/pulls/7`;
  const seen = [];
  const fetch = async (target, init) => {
    seen.push({ target, init });
    return new Response(
      JSON.stringify({ title: "t", state: "open", head: { sha: "a".repeat(40) }, token: "APP-TOKEN" }),
      { headers: { "X-Token": "APP-TOKEN" } },
    );
  };
  const repos = [];
  const githubToken = async (repo) => {
    repos.push(repo);
    return "APP-TOKEN";
  };
  resetApiLimits();
  const ok = await serveRequest(new Request(url), {}, { fetch, githubToken, now: () => 1 });
  assert.equal(ok.status, 200);
  assert.deepEqual(repos, ["JamesMillerBlog/blog"]);
  assert.equal(seen[0].init.headers.Authorization, "Bearer APP-TOKEN");
  assert.equal(seen[0].init.redirect, "manual");
  assert.doesNotMatch(await ok.text(), /APP-TOKEN/);
  assert.doesNotMatch(JSON.stringify([...ok.headers]), /APP-TOKEN/);

  resetApiLimits();
  const noToken = await serveRequest(new Request(url), {}, { fetch, githubToken: async () => null, now: () => 1 });
  assert.equal(noToken.status, 502);
  assert.equal(seen.length, 1);

  resetApiLimits();
  const redirected = await serveRequest(new Request(url), {}, {
    fetch: async () => new Response(null, { status: 302, headers: { Location: "https://evil.example" } }),
    githubToken,
    now: () => 1,
  });
  assert.equal(redirected.status, 502);
});

// --- JAM-360: REQ-GRD-2..6 display redesign tests (offline, fake DOM, no innerHTML) ---

class TextNode {
  constructor(t) {
    this.text = String(t);
  }
}

class FakeEl {
  constructor(tag) {
    this.tag = tag.toLowerCase();
    this.children = [];
    this.listeners = {};
    this.className = "";
    this.hidden = false;
    this.disabled = false;
    this.value = "";
    this.attrs = {};
  }
  get textContent() {
    return this.children
      .map((c) => (c instanceof TextNode ? c.text : c.textContent))
      .join("");
  }
  set textContent(v) {
    this.children = v === "" ? [] : [new TextNode(String(v))];
  }
  set innerHTML(_) {
    throw new Error("innerHTML is forbidden");
  }
  set outerHTML(_) {
    throw new Error("outerHTML is forbidden");
  }
  append(...nodes) {
    for (const n of nodes) {
      this.children.push(typeof n === "string" ? new TextNode(n) : n);
    }
  }
  setAttribute(k, v) {
    this.attrs[k] = String(v);
  }
  getAttribute(k) {
    return Object.prototype.hasOwnProperty.call(this.attrs, k)
      ? this.attrs[k]
      : null;
  }
  addEventListener(type, fn) {
    (this.listeners[type] ??= []).push(fn);
  }
  select() {}
  click() {
    return Promise.all(
      (this.listeners.click ?? []).map((fn) => fn({ target: this })),
    );
  }
  *descendants() {
    for (const c of this.children) {
      if (c instanceof FakeEl) {
        yield c;
        yield* c.descendants();
      }
    }
  }
}

function makeFakeDoc() {
  const specs = {
    "page-title": "h1",
    eyebrow: "p",
    intro: "p",
    "page-footer": "footer",
    "wordmark-label": "span",
    status: "p",
    list: "div",
    exp: "p",
    sign: "button",
    output: "section",
    signed: "pre",
    out: "textarea",
    copy: "button",
  };
  const byId = {};
  for (const [id, tag] of Object.entries(specs)) {
    byId[id] = new FakeEl(tag);
  }
  // Seed initial merge-grant heading text like index.html does
  byId["page-title"].textContent = "Approve merge grant";
  return {
    title: "Approve merge grant",
    byId,
    createElement: (tag) => new FakeEl(tag),
    getElementById: (id) => byId[id] ?? null,
    allElements: () =>
      Object.values(byId).flatMap((e) => [e, ...e.descendants()]),
  };
}

async function makeContractFixture({
  repo = "JamesMillerBlog/agent-tools",
  ticket = "JAM-360",
  title = "Grant page redesign using blog design",
  requirements,
  allowedFiles,
} = {}) {
  const { canonicalContract, validateContract } = await import(
    "../src/lib/contract-format.js"
  );
  const { toBase64Url } = await import("../grant-page-src/challenge.js");
  const reqs = requirements ?? [
    {
      id: "REQ-GRD-1",
      claim: "The signed bytes did not change.",
      check: ["node", "-e", "console.log('ok')"],
    },
    {
      id: "REQ-GRD-2",
      claim: "Each page has the correct heading for its kind.",
      check: [
        "node",
        "--test",
        "--test-name-pattern=REQ-GRD-2",
        "relay/private-page.acceptance.mjs",
      ],
    },
  ];
  const files = allowedFiles ?? [
    "grant-page-src/grant.js",
    "relay/contract-page.js",
    "src/ui/plain.js",
  ];
  const contract = validateContract(ticket, {
    v: 1,
    requirements: reqs,
    "allowed-files": files,
  });
  const canonical = canonicalContract(contract);
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(canonical),
  );
  const hash = [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  const exp = new Date(Date.now() + 3600_000).toISOString();
  const payload = { repo, ticket, hash, contract, exp, title };
  const fragment =
    "#" + toBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  return { payload, contract, canonical, hash, exp, fragment };
}

test("REQ-GRD-2 page heading matches contract vs merge grant kind", async () => {
  const { createContractApp } = await import("./contract-page.js");
  const { createApp } = await import("../grant-page-src/grant.js");
  const fixture = await makeContractFixture();
  const cfg = {
    origin,
    rpId: "grant.jamesmiller.blog",
    allowedRepos: ["JamesMillerBlog/agent-tools"],
    apiBase: "/api/github",
    relayUrl: origin,
  };

  // Contract mode
  const cDoc = makeFakeDoc();
  const cApp = createContractApp({
    document: cDoc,
    credentials: { get: async () => { throw new Error("unused"); } },
    fetch: async () => { throw new Error("unused"); },
    config: cfg,
    location: { origin, search: "?kind=contract", hash: fixture.fragment },
    now: () => Date.now(),
  });
  await cApp.start();
  assert.equal(cDoc.byId["page-title"].textContent, "Approve contract");
  assert.equal(cDoc.title, "Approve contract");
  assert.doesNotMatch(
    cDoc.byId["page-title"].textContent,
    /Approve merge grant/i,
  );

  // Merge grant mode
  const mDoc = makeFakeDoc();
  const mApp = createApp({
    document: mDoc,
    credentials: { get: async () => { throw new Error("unused"); } },
    fetch: async () => ({
      ok: true,
      json: async () => ({
        title: "Example PR",
        state: "open",
        draft: false,
        head: { sha: "a".repeat(40) },
      }),
    }),
    config: cfg,
    location: {
      origin,
      search: "?pr=JamesMillerBlog/agent-tools%231",
      hash: "",
    },
    now: () => Date.now(),
  });
  await mApp.start();
  assert.equal(mDoc.byId["page-title"].textContent, "Approve merge grant");
  assert.equal(mDoc.title, "Approve merge grant");
  assert.doesNotMatch(mDoc.byId["page-title"].textContent, /Approve contract/i);
});

test("REQ-GRD-3 contract page shows summary card, one card per requirement, and allowed files with sensitive files flagged red", async () => {
  const { createContractApp, isSensitiveFile } = await import(
    "./contract-page.js"
  );
  const fixture = await makeContractFixture();
  const cfg = {
    origin,
    rpId: "grant.jamesmiller.blog",
    allowedRepos: ["JamesMillerBlog/agent-tools"],
    apiBase: "/api/github",
    relayUrl: origin,
  };
  const doc = makeFakeDoc();
  const app = createContractApp({
    document: doc,
    credentials: { get: async () => { throw new Error("unused"); } },
    fetch: async () => { throw new Error("unused"); },
    config: cfg,
    location: { origin, search: "?kind=contract", hash: fixture.fragment },
    now: () => Date.now(),
  });
  await app.start();

  const all = doc.allElements();
  const summary = all.find((e) =>
    e.className.split(/\s+/).includes("summary-card"),
  );
  assert.ok(summary, "summary card missing");
  for (const expected of [
    fixture.payload.repo,
    fixture.payload.ticket,
    fixture.payload.title,
    fixture.exp,
  ]) {
    assert.ok(
      summary.textContent.includes(expected),
      `summary card missing ${expected}`,
    );
  }

  const reqCards = all.filter((e) =>
    e.className.split(/\s+/).includes("req-card"),
  );
  assert.equal(reqCards.length, fixture.contract.requirements.length);
  for (const req of fixture.contract.requirements) {
    const card = reqCards.find((c) => c.textContent.includes(req.id));
    assert.ok(card, `missing card for ${req.id}`);
    assert.ok(
      card.textContent.includes(req.claim),
      `card ${req.id} missing claim`,
    );
  }

  const fileItems = all.filter((e) =>
    e.className.split(/\s+/).includes("allowed-file"),
  );
  assert.equal(fileItems.length, fixture.contract["allowed-files"].length);
  const flagged = fileItems.filter((e) =>
    e.className.split(/\s+/).includes("sensitive-file"),
  );
  assert.ok(
    flagged.some((e) => e.textContent.includes("grant-page-src/grant.js")),
    "grant-page-src/grant.js should be red-flagged",
  );
  assert.ok(
    flagged.some((e) => e.textContent.includes("relay/contract-page.js")),
    "relay/contract-page.js should be red-flagged",
  );
  assert.ok(
    !flagged.some((e) => e.textContent.includes("src/ui/plain.js")),
    "ordinary file should not be red-flagged",
  );
  assert.equal(isSensitiveFile(".github/workflows/ci.yml"), true);
  assert.equal(isSensitiveFile("rules/attest-ca.pub"), true);
  assert.equal(isSensitiveFile("docs/readme.md"), false);
});

test("REQ-GRD-4 check argv behind Show check toggle and exact signed bytes recoverable from page", async () => {
  const { createContractApp } = await import("./contract-page.js");
  const { contractGrantPayload } = await import("../src/lib/contract-format.js");
  const fixture = await makeContractFixture();
  const cfg = {
    origin,
    rpId: "grant.jamesmiller.blog",
    allowedRepos: ["JamesMillerBlog/agent-tools"],
    apiBase: "/api/github",
    relayUrl: origin,
  };
  const doc = makeFakeDoc();
  const app = createContractApp({
    document: doc,
    credentials: { get: async () => { throw new Error("unused"); } },
    fetch: async () => { throw new Error("unused"); },
    config: cfg,
    location: { origin, search: "?kind=contract", hash: fixture.fragment },
    now: () => Date.now(),
  });
  await app.start();

  const all = doc.allElements();
  const checkToggles = all.filter(
    (e) =>
      e.tag === "details" &&
      e.children.some(
        (c) => c.tag === "summary" && c.textContent === "Show check",
      ),
  );
  assert.equal(checkToggles.length, fixture.contract.requirements.length);
  for (const details of checkToggles) {
    assert.equal(
      details.getAttribute("open"),
      null,
      "Show check toggle should be collapsed by default",
    );
    const mono = [...details.descendants()].find(
      (d) =>
        (d.tag === "pre" || d.tag === "code") &&
        d.className.split(/\s+/).includes("check-argv"),
    );
    assert.ok(mono, "Show check toggle must contain monospace check-argv block");
  }
  for (const req of fixture.contract.requirements) {
    const argvJson = JSON.stringify(req.check);
    assert.ok(
      checkToggles.some((d) => d.textContent.includes(argvJson)),
      `missing argv JSON for ${req.id}`,
    );
  }

  // Exact signed text block (collapsed by default, full canonical contract + payload fields)
  const signedDetails = all.find(
    (e) =>
      e.tag === "details" &&
      e.children.some(
        (c) => c.tag === "summary" && c.textContent === "Exact signed text",
      ),
  );
  assert.ok(signedDetails, "missing Exact signed text details block");
  assert.equal(
    signedDetails.getAttribute("open"),
    null,
    "Exact signed text should be collapsed by default",
  );
  const signedText = signedDetails.textContent;
  assert.ok(
    signedText.includes(fixture.canonical),
    "rendered page must expose exact canonicalContract bytes",
  );
  const expectedPayload = contractGrantPayload({
    kind: "contract",
    repo: fixture.payload.repo,
    ticket: fixture.payload.ticket,
    hash: fixture.hash,
    approvedAt: "<approvedAt>",
    exp: fixture.exp,
  });
  for (const part of [
    "sdlc-contract-grant-v1",
    fixture.payload.repo,
    fixture.payload.ticket,
    fixture.hash,
    fixture.exp,
  ]) {
    assert.ok(
      expectedPayload.includes(part) && signedText.includes(part),
      `signed payload field missing from Exact signed text: ${part}`,
    );
  }
});

test("REQ-GRD-5 merge grant page shows one card per PR with title, link, head SHA and newest check run per name", async () => {
  const { createApp } = await import("../grant-page-src/grant.js");
  const repo = "JamesMillerBlog/agent-tools";
  const sha1 = "a".repeat(40);
  const sha2 = "b".repeat(40);
  const doc = makeFakeDoc();
  const app = createApp({
    document: doc,
    credentials: { get: async () => { throw new Error("unused"); } },
    config: {
      origin,
      rpId: "grant.jamesmiller.blog",
      allowedRepos: [repo],
      apiBase: "/api/github",
      relayUrl: origin,
    },
    location: {
      origin,
      search: `?pr=${encodeURIComponent(`${repo}#10`)}&pr=${encodeURIComponent(`${repo}#11`)}`,
      hash: "",
    },
    now: () => Date.now(),
    fetch: async (url) => {
      if (url.endsWith("/pulls/10")) {
        return {
          ok: true,
          json: async () => ({
            title: "First PR title",
            state: "open",
            draft: false,
            head: { sha: sha1 },
          }),
        };
      }
      if (url.endsWith("/pulls/11")) {
        return {
          ok: true,
          json: async () => ({
            title: "Second PR title",
            state: "open",
            draft: false,
            head: { sha: sha2 },
          }),
        };
      }
      if (url.includes(sha1)) {
        return {
          ok: true,
          json: async () => ({
            check_runs: [
              {
                id: 1,
                name: "CI",
                conclusion: "failure",
                completed_at: "2026-12-22T10:00:00Z",
              },
              {
                id: 2,
                name: "CI",
                conclusion: "success",
                completed_at: "2026-12-22T10:05:00Z",
              },
              {
                id: 3,
                name: "lint",
                conclusion: "success",
                completed_at: "2026-12-22T10:01:00Z",
              },
              {
                id: 4,
                name: "lint",
                conclusion: "failure",
                completed_at: "2026-12-22T10:06:00Z",
              },
            ],
          }),
        };
      }
      return {
        ok: true,
        json: async () => ({ check_runs: [] }),
      };
    },
  });
  await app.start();

  const cards = doc.byId.list.children;
  assert.equal(cards.length, 2, "expected one card per PR");

  const first = cards[0];
  assert.ok(first.textContent.includes("First PR title"));
  assert.ok(first.textContent.includes(sha1));
  const link1 = [...first.descendants()].find((d) => d.tag === "a");
  assert.ok(link1, "PR card must include a link");
  assert.equal(link1.getAttribute("href"), `https://github.com/${repo}/pull/10`);

  const checkList = [...first.descendants()].find(
    (d) => d.tag === "ul" && d.className.split(/\s+/).includes("checks"),
  );
  assert.ok(checkList, "checks list missing");
  const items = checkList.children.map((li) => li.textContent);
  assert.deepEqual(items, ["CI: success", "lint: failure"]);

  const second = cards[1];
  assert.ok(second.textContent.includes("Second PR title"));
  assert.ok(second.textContent.includes(sha2));
  const link2 = [...second.descendants()].find((d) => d.tag === "a");
  assert.ok(link2, "second PR card must include a link");
  assert.equal(link2.getAttribute("href"), `https://github.com/${repo}/pull/11`);
});

test("REQ-GRD-6 mobile friendly viewport meta, responsive media query, wrapping CSS and no fixed overflow widths", async () => {
  const directory = await built();
  try {
    const htmlPaths = [
      new URL("../grant-page-src/index.html", import.meta.url),
      join(directory, "index.html"),
    ];
    for (const target of htmlPaths) {
      const html = await readFile(target, "utf8");
      assert.match(
        html,
        /<meta\s+name="viewport"\s+content="width=device-width,\s*initial-scale=1">/,
        `${target} missing viewport meta`,
      );
    }
    const cssPaths = [
      new URL("../grant-page-src/style.css", import.meta.url),
      join(directory, "style.css"),
    ];
    for (const target of cssPaths) {
      const css = await readFile(target, "utf8");
      assert.match(
        css,
        /@media\s*\(\s*(?:min|max)-width\s*:/,
        `${target} missing responsive media query`,
      );
      assert.match(
        css,
        /overflow-wrap\s*:\s*anywhere/,
        `${target} missing overflow-wrap: anywhere`,
      );
      assert.match(
        css,
        /white-space\s*:\s*pre-wrap/,
        `${target} missing white-space: pre-wrap for code`,
      );
      assert.match(
        css,
        /word-break\s*:\s*break-word/,
        `${target} missing word-break: break-word fallback`,
      );
      assert.match(css, /min-width\s*:\s*0/, `${target} missing min-width: 0`);
      assert.match(
        css,
        /\.workspace\s*\{[^}]*min-width\s*:\s*0/s,
        `${target} .workspace must set min-width: 0`,
      );
      assert.match(
        css,
        /\bcode\b[^{]*\{[^}]*white-space\s*:\s*pre-wrap/s,
        `${target} code blocks must set white-space: pre-wrap`,
      );
      assert.doesNotMatch(
        css,
        /(?<!min-|max-)width\s*:\s*\d{3,}px/,
        `${target} must not use fixed widths >= 100px`,
      );
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

// --- JAM-373: REQ-GVP-1 & REQ-GVP-2 grant page already-granted display & newest check run ---

test("REQ-GVP-1 grant page shows Already granted for validly granted current heads and Waiting for others via Worker endpoint only", async () => {
  const { createApp } = await import("../grant-page-src/grant.js");
  const { buildChallenge, toBase64Url } = await import(
    "../grant-page-src/challenge.js"
  );
  const repo = "JamesMillerBlog/agent-tools";
  const sha20 = "1".repeat(40);
  const sha21 = "2".repeat(40);
  const sha22 = "3".repeat(40);
  const oldSha22 = "9".repeat(40);
  const nowMs = Date.parse("2026-12-22T15:00:00Z");
  const grantedAt = "2026-12-22T14:30:00Z";
  const validExp = "2026-12-23T13:30:00Z";
  const requestedUrls = [];

  const doc = makeFakeDoc();
  let capturedChallenge = null;
  const app = createApp({
    document: doc,
    now: () => nowMs,
    config: {
      origin,
      rpId: "grant.jamesmiller.blog",
      allowedRepos: [repo],
      apiBase: "/api/github",
      relayUrl: "",
    },
    location: {
      origin,
      search: `?pr=${encodeURIComponent(`${repo}#20`)}&pr=${encodeURIComponent(`${repo}#21`)}&pr=${encodeURIComponent(`${repo}#22`)}`,
      hash: "",
    },
    credentials: {
      get: async (opts) => {
        capturedChallenge = toBase64Url(new Uint8Array(opts.publicKey.challenge));
        throw Object.assign(new Error("cancelled"), { name: "NotAllowedError" });
      },
    },
    fetch: async (url) => {
      requestedUrls.push(String(url));
      if (url.endsWith("/pulls/20")) {
        return {
          ok: true,
          json: async () => ({ title: "Granted PR", state: "open", draft: false, head: { sha: sha20 } }),
        };
      }
      if (url.endsWith("/pulls/21")) {
        return {
          ok: true,
          json: async () => ({ title: "Waiting PR", state: "open", draft: false, head: { sha: sha21 } }),
        };
      }
      if (url.endsWith("/pulls/22")) {
        return {
          ok: true,
          json: async () => ({ title: "Stale Grant PR", state: "open", draft: false, head: { sha: sha22 } }),
        };
      }
      if (url.endsWith("/pulls/20/grant-status")) {
        return {
          ok: true,
          json: async () => ({
            state: "already_granted",
            headSha: sha20,
            grantedAt,
            exp: validExp,
            author: "sdlc-grant-relay[bot]",
          }),
        };
      }
      if (url.endsWith("/pulls/21/grant-status")) {
        return {
          ok: true,
          json: async () => ({ state: "not_granted", headSha: sha21 }),
        };
      }
      if (url.endsWith("/pulls/22/grant-status")) {
        return {
          ok: true,
          json: async () => ({
            state: "stale_head",
            headSha: sha22,
            grantedHeadSha: oldSha22,
          }),
        };
      }
      if (url.includes("/check-runs")) {
        return { ok: true, json: async () => ({ check_runs: [] }) };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    },
  });
  await app.start();

  // Browser never calls api.github.com directly
  assert.ok(requestedUrls.length > 0);
  for (const u of requestedUrls) {
    assert.doesNotMatch(u, /api\.github\.com/i, `browser must not call GitHub directly: ${u}`);
    assert.match(u, /^\/api\/github\//, `expected Worker endpoint URL: ${u}`);
  }
  assert.ok(requestedUrls.some((u) => u.endsWith("/pulls/20/grant-status")));
  assert.ok(requestedUrls.some((u) => u.endsWith("/pulls/21/grant-status")));
  assert.ok(requestedUrls.some((u) => u.endsWith("/pulls/22/grant-status")));

  const cards = doc.byId.list.children;
  assert.equal(cards.length, 3);

  // Card 20: Already granted
  assert.ok(cards[0].className.split(/\s+/).includes("already-granted"));
  assert.match(cards[0].textContent, /Already granted/);
  assert.ok(cards[0].textContent.includes(sha20.slice(0, 7)));
  assert.ok(cards[0].textContent.includes("2026-12-22 14:30 UTC"));
  assert.ok(cards[0].textContent.includes("2026-12-23 13:30 UTC"));

  // Card 21: Waiting
  assert.ok(!cards[1].className.split(/\s+/).includes("already-granted"));
  assert.match(cards[1].textContent, /Waiting/);

  // Card 22: Stale head warning, still signable
  assert.ok(!cards[2].className.split(/\s+/).includes("already-granted"));
  assert.ok(cards[2].textContent.includes(oldSha22.slice(0, 7)));
  assert.match(cards[2].textContent, /is void/i);

  // Mixed batch button text
  assert.equal(doc.byId.sign.hidden, false);
  assert.equal(doc.byId.sign.textContent, "Approve 2 ungranted PR(s)");

  // Sign challenge excludes PR #20 (only #21 and #22)
  await app.sign();
  const expectedExp = "2026-12-23T14:00:00Z";
  const expectedChallenge = await buildChallenge(
    [
      { repo, pr: 21, sha: sha21 },
      { repo, pr: 22, sha: sha22 },
    ],
    expectedExp,
  );
  assert.equal(capturedChallenge, expectedChallenge);

  // All-granted batch hides Sign button and never invokes credentials.get()
  const allDoc = makeFakeDoc();
  let signCalled = false;
  const allApp = createApp({
    document: allDoc,
    now: () => nowMs,
    config: {
      origin,
      rpId: "grant.jamesmiller.blog",
      allowedRepos: [repo],
      apiBase: "/api/github",
      relayUrl: "",
    },
    location: { origin, search: `?pr=${encodeURIComponent(`${repo}#20`)}`, hash: "" },
    credentials: {
      get: async () => {
        signCalled = true;
        throw new Error("should not be called");
      },
    },
    fetch: async (url) => {
      if (url.endsWith("/pulls/20")) {
        return {
          ok: true,
          json: async () => ({ title: "Granted PR", state: "open", draft: false, head: { sha: sha20 } }),
        };
      }
      if (url.endsWith("/pulls/20/grant-status")) {
        return {
          ok: true,
          json: async () => ({ state: "already_granted", headSha: sha20, grantedAt, exp: validExp }),
        };
      }
      return { ok: true, json: async () => ({ check_runs: [] }) };
    },
  });
  await allApp.start();
  assert.equal(allDoc.byId.sign.hidden, true);
  assert.match(allDoc.byId.status.textContent, /already have a valid grant/i);
  await allApp.sign();
  assert.equal(signCalled, false);

  // Safe degradation when Worker endpoint is absent (404): never claims Already granted
  const absentDoc = makeFakeDoc();
  const absentApp = createApp({
    document: absentDoc,
    now: () => nowMs,
    config: {
      origin,
      rpId: "grant.jamesmiller.blog",
      allowedRepos: [repo],
      apiBase: "/api/github",
      relayUrl: "",
    },
    location: { origin, search: `?pr=${encodeURIComponent(`${repo}#21`)}`, hash: "" },
    credentials: { get: async () => { throw new Error("unused"); } },
    fetch: async (url) => {
      if (url.endsWith("/pulls/21")) {
        return {
          ok: true,
          json: async () => ({ title: "Waiting PR", state: "open", draft: false, head: { sha: sha21 } }),
        };
      }
      if (url.endsWith("/grant-status")) {
        return { ok: false, status: 404, json: async () => ({ error: "not_found" }) };
      }
      return { ok: true, json: async () => ({ check_runs: [] }) };
    },
  });
  await absentApp.start();
  assert.doesNotMatch(absentDoc.byId.list.textContent, /Already granted/i);
  assert.match(absentDoc.byId.list.textContent, /Waiting/);
  assert.equal(absentDoc.byId.sign.hidden, false);
});

test("REQ-GVP-2 merge grant page shows only the newest run per check name including failure and success on one head", async () => {
  const { createApp } = await import("../grant-page-src/grant.js");
  const repo = "JamesMillerBlog/agent-tools";
  const sha = "c".repeat(40);
  const doc = makeFakeDoc();
  const app = createApp({
    document: doc,
    now: () => Date.parse("2026-12-22T15:00:00Z"),
    config: {
      origin,
      rpId: "grant.jamesmiller.blog",
      allowedRepos: [repo],
      apiBase: "/api/github",
      relayUrl: "",
    },
    location: { origin, search: `?pr=${encodeURIComponent(`${repo}#30`)}`, hash: "" },
    credentials: { get: async () => { throw new Error("unused"); } },
    fetch: async (url) => {
      if (url.endsWith("/pulls/30")) {
        return {
          ok: true,
          json: async () => ({ title: "Duplicate checks PR", state: "open", draft: false, head: { sha } }),
        };
      }
      if (url.includes("/check-runs")) {
        return {
          ok: true,
          json: async () => ({
            check_runs: [
              // Newer success appears BEFORE older failure to prove ordering is by time/id, not array order.
              { id: 2, name: "sdlc / gate", status: "completed", conclusion: "success", completed_at: "2026-12-22T10:05:00Z" },
              { id: 1, name: "sdlc / gate", status: "completed", conclusion: "failure", completed_at: "2026-12-22T10:00:00Z" },
              // Older success followed by newer failure.
              { id: 3, name: "test", status: "completed", conclusion: "success", completed_at: "2026-12-22T10:01:00Z" },
              { id: 4, name: "test", status: "completed", conclusion: "failure", completed_at: "2026-12-22T10:06:00Z" },
              // Tie timestamp: higher id wins; empty conclusion falls back to status.
              { id: 5, name: "sdlc / grant-valid", status: "completed", conclusion: "failure", completed_at: "2026-12-22T10:07:00Z" },
              { id: 6, name: "sdlc / grant-valid", status: "in_progress", conclusion: "", started_at: "2026-12-22T10:07:00Z" },
            ],
          }),
        };
      }
      if (url.endsWith("/grant-status")) {
        return { ok: false, status: 404, json: async () => ({}) };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    },
  });
  await app.start();

  const checkList = [...doc.byId.list.descendants()].find(
    (d) => d.tag === "ul" && d.className.split(/\s+/).includes("checks"),
  );
  assert.ok(checkList, "checks list missing");
  assert.deepEqual(
    checkList.children.map((li) => li.textContent),
    [
      "sdlc / gate: success",
      "test: failure",
      "sdlc / grant-valid: in_progress",
    ],
  );
});

test("REQ-GVP-1 rejects already_granted without valid future exp and handles needs_exception_grant / contract_gate_failed", async () => {
  const { createApp } = await import("../grant-page-src/grant.js");
  const repo = "JamesMillerBlog/agent-tools";
  const sha = "4".repeat(40);
  const nowMs = Date.parse("2026-12-22T15:00:00Z");

  for (const statusPayload of [
    { state: "already_granted", headSha: sha, grantedAt: "2026-12-22T14:30:00Z" },
    { state: "already_granted", headSha: sha, grantedAt: "2026-12-22T14:30:00Z", exp: "" },
    { state: "already_granted", headSha: sha, grantedAt: "2026-12-22T14:30:00Z", exp: "not-a-date" },
    { state: "already_granted", headSha: sha, grantedAt: "2026-12-22T14:30:00Z", exp: "2026-12-22T14:59:59Z" },
    { state: "needs_exception_grant", headSha: sha, exceptionPaths: ["bin/merge-pr.mjs"] },
    { state: "contract_gate_failed", headSha: sha, reason: "contract_gate_failed" },
  ]) {
    const doc = makeFakeDoc();
    const app = createApp({
      document: doc,
      now: () => nowMs,
      config: {
        origin,
        rpId: "grant.jamesmiller.blog",
        allowedRepos: [repo],
        apiBase: "/api/github",
        relayUrl: "",
      },
      location: { origin, search: `?pr=${encodeURIComponent(`${repo}#50`)}`, hash: "" },
      credentials: { get: async () => { throw new Error("unused"); } },
      fetch: async (url) => {
        if (url.endsWith("/pulls/50")) {
          return {
            ok: true,
            json: async () => ({ title: "Security edge case PR", state: "open", draft: false, head: { sha } }),
          };
        }
        if (url.endsWith("/pulls/50/grant-status")) {
          return { ok: true, json: async () => statusPayload };
        }
        return { ok: true, json: async () => ({ check_runs: [] }) };
      },
    });
    await app.start();
    const card = doc.byId.list.children[0];
    assert.ok(
      !card.className.split(/\s+/).includes("already-granted"),
      `must not mark already-granted for ${JSON.stringify(statusPayload)}`,
    );
    assert.doesNotMatch(
      card.textContent,
      /Already granted/i,
      `must not display Already granted for ${JSON.stringify(statusPayload)}`,
    );
    assert.equal(doc.byId.sign.hidden, false);
    if (statusPayload.state === "needs_exception_grant") {
      assert.match(card.textContent, /exception grant/i);
    } else if (statusPayload.state === "contract_gate_failed") {
      assert.match(card.textContent, /contract gate/i);
    }
  }
});

test("REQ-GVP-2 falls back from empty completed_at to started_at", async () => {
  const { latestCheckRuns } = await import("../grant-page-src/grant.js");
  const runs = latestCheckRuns([
    {
      id: 1,
      name: "sdlc / grant-valid",
      status: "completed",
      conclusion: "failure",
      completed_at: "2026-12-22T10:00:00Z",
      started_at: "2026-12-22T09:59:00Z",
    },
    {
      id: 2,
      name: "sdlc / grant-valid",
      status: "in_progress",
      conclusion: "",
      completed_at: "",
      started_at: "2026-12-22T10:05:00Z",
    },
  ]);
  assert.deepEqual(runs, [{ name: "sdlc / grant-valid", result: "in_progress" }]);
});
