// Human-only deployment entry point. Never invoked by build/tests/CI.
import { createHash } from "node:crypto";
import { readFile, writeFile, readdir } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildAssets } from "./build-assets.mjs";
import { PRIVATE_HOSTNAME, PRIVATE_ORIGIN } from "./private-page.mjs";

export function deploymentCredential(credential) {
    if (
        credential.origin !== PRIVATE_ORIGIN ||
        credential.rpId !== PRIVATE_HOSTNAME
    )
        return null;
    if (
        !/^[A-Za-z0-9_-]+$/.test(credential.credentialId ?? "") ||
        credential.credentialId.includes("REPLACE_") ||
        credential.publicKeyJwk?.kty !== "EC" ||
        credential.publicKeyJwk?.crv !== "P-256" ||
        !/^[A-Za-z0-9_-]{43}$/.test(credential.publicKeyJwk?.x ?? "") ||
        !/^[A-Za-z0-9_-]{43}$/.test(credential.publicKeyJwk?.y ?? "") ||
        credential.publicKeyJwk.x.includes("REPLACE_") ||
        credential.publicKeyJwk.y.includes("REPLACE_")
    ) {
        throw new Error(
            "New-origin credential still contains placeholders or invalid public fields",
        );
    }
    return credential;
}

export function unchangedDeployment(previous, fingerprint) {
    return previous?.fingerprint === fingerprint;
}

async function deploy() {
    const root = fileURLToPath(new URL("../", import.meta.url));
    process.chdir(root);
    let credential;
    try {
        credential = JSON.parse(
            await readFile("rules/grant-credential.json", "utf8"),
        );
    } catch {
        throw new Error("Public grant credential is missing or malformed");
    }
    const registered = deploymentCredential(credential);
    await buildAssets();
    const hash = createHash("sha256");
    hash.update(
        registered ? JSON.stringify(registered) : "registration-bootstrap",
    );
    for (const name of ["wrangler.toml", "worker.js", "private-page.mjs"])
        hash.update(await readFile(`relay/${name}`));
    for (const name of ["grant.js", "grant-comment.js", "grant-challenge.js"])
        hash.update(await readFile(`src/lib/${name}`));
    for (const name of (await readdir("relay/assets")).sort())
        hash.update(name).update(await readFile(`relay/assets/${name}`));
    const fingerprint = hash.digest("hex");
    const statePath = "relay/.deploy-private-state.json";
    let previous;
    try {
        previous = JSON.parse(await readFile(statePath, "utf8"));
    } catch {
        previous = null;
    }
    if (unchangedDeployment(previous, fingerprint)) {
        console.log(
            "Unchanged public credential and assets: no deployment needed.",
        );
        return;
    }
    console.log(
        registered
            ? "Deploying registered private grant page."
            : "Bootstrap only: /register.html available; grants remain disabled until new registration is landed and this command runs again.",
    );
    const args = [
        "--yes",
        "wrangler@4.176.0",
        "deploy",
        "--config",
        "relay/wrangler.toml",
    ];
    if (registered)
        args.push("--var", `CREDENTIAL_JSON:${JSON.stringify(registered)}`);
    const result = spawnSync("npx", args, { cwd: root, stdio: "inherit" });
    if (result.error || result.status !== 0)
        throw new Error(
            `Wrangler deployment failed (exit ${result.status ?? "unavailable"}); state not recorded`,
        );
    await writeFile(
        statePath,
        JSON.stringify({
            fingerprint,
            mode: registered ? "registered" : "bootstrap",
        }) + "\n",
        { mode: 0o600 },
    );
}

if (
    process.argv[1] &&
    pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
    try {
        await deploy();
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
