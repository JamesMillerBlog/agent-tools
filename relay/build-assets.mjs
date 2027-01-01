// JAM-360: deterministic, dependency-free private-host copy. Source stays owned by the style lane.
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve } from "node:path";
import sourceConfig from "../grant-page-src/config.js";
import { CSP, PRIVATE_HOSTNAME, PRIVATE_ORIGIN } from "./private-page.mjs";

const source = new URL("../grant-page-src/", import.meta.url);
const names = [
  "index.html",
  "register.html",
  "register.js",
  "style.css",
  "challenge.js",
  "grant.js",
  "contract.js",
  "contract-format.js",
  "short-link.js",
];

export async function buildAssets({
  destination = fileURLToPath(new URL("./assets/", import.meta.url)),
} = {}) {
  await mkdir(destination, { recursive: true });
  const unexpected = (await readdir(destination)).filter(
    (name) => ![...names, "config.js"].includes(name),
  );
  if (unexpected.length)
    throw new Error(
      "Assets directory contains unexpected files; inspect before building",
    );
  if (
    JSON.stringify(sourceConfig.allowedRepos) !==
    JSON.stringify(["JamesMillerBlog/agent-tools", "JamesMillerBlog/blog"])
  ) {
    throw new Error(
      "Source repo list changed: update and review the bounded Worker proxy too",
    );
  }
  for (const name of names) {
    const input =
      name === "contract-format.js"
        ? new URL("../src/lib/contract-format.js", import.meta.url)
        : name === "short-link.js"
          ? new URL("../src/lib/short-link.js", import.meta.url)
          : name === "contract.js"
            ? new URL("./contract-page.js", import.meta.url)
            : new URL(name, source);
    let text = await readFile(input, "utf8");
    if (name === "contract.js")
      text = text
        .replace('"../src/lib/contract-format.js"', '"./contract-format.js"')
        .replace('"../src/lib/short-link.js"', '"./short-link.js"')
        .replace("'../grant-page-src/challenge.js'", "'./challenge.js'");
    if (name === "grant.js")
      text = text.replace("'../relay/contract-page.js'", "'./contract.js'");
    if (name.endsWith(".html")) {
      const meta =
        /<meta http-equiv="Content-Security-Policy" content="[^"]*">/g;
      if ([...text.matchAll(meta)].length !== 1)
        throw new Error(`${name}: expected exactly one CSP meta`);
      text = text.replace(
        meta,
        `<meta http-equiv="Content-Security-Policy" content="${CSP}">`,
      );
    }
    if (name === "grant.js") {
      // Access authenticates every browser request, including same-origin fetch. Do not
      // change grant-page-src: legacy tests and its separate style PR remain unchanged.
      const credentials = /credentials: 'omit'/g;
      if ([...text.matchAll(credentials)].length !== 2)
        throw new Error(
          "grant.js: inspect changed fetch credentials before copying",
        );
      text = text.replace(credentials, "credentials: 'same-origin'");
    }
    await writeFile(resolve(destination, name), text);
  }
  await writeFile(
    resolve(destination, "config.js"),
    `export default ${JSON.stringify(
      {
        credentialId: sourceConfig.credentialId ?? null,
        allowedRepos: sourceConfig.allowedRepos,
        origin: PRIVATE_ORIGIN,
        rpId: PRIVATE_HOSTNAME,
        apiBase: "/api/github",
        relayUrl: PRIVATE_ORIGIN,
      },
      null,
      2,
    )};\n`,
  );
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  await buildAssets();
}
