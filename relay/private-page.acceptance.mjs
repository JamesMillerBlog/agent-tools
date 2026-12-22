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
