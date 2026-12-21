// Private grant page contract mode; all descriptions are text nodes, never HTML.
import {
    canonicalContract,
    validateContract,
    contractGrantPayload,
    CONTRACT_GRANT_PREFIX,
} from "../src/lib/contract-format.js";
import { toBase64Url, fromBase64Url } from '../grant-page-src/challenge.js';
const encoder = new TextEncoder();
const hashBytes = (value) =>
    globalThis.crypto.subtle.digest("SHA-256", encoder.encode(value));
const hex = (bytes) =>
    [...new Uint8Array(bytes)]
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("");
export async function parseContractRequest(fragment, config, now) {
    if (typeof fragment !== "string" || fragment.length > 160000)
        throw new Error("contract request oversized");
    let request;
    try {
        request = JSON.parse(
            new TextDecoder("utf-8", { fatal: true }).decode(
                fromBase64Url(fragment.slice(1)),
            ),
        );
    } catch {
        throw new Error("contract request malformed");
    }
    if (
        !config.allowedRepos.includes(request.repo) ||
        request.ticket !== request.contract?.ticket ||
        !/^[a-f0-9]{64}$/.test(request.hash ?? "")
    )
        throw new Error("contract identity invalid");
    const { ticket: _ticket, ...schema } = request.contract;
    const contract = validateContract(request.ticket, schema);
    const hash = hex(await hashBytes(canonicalContract(contract)));
    if (hash !== request.hash)
        throw new Error("contract hash differs from displayed content");
    if (
        typeof request.exp !== "string" ||
        !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(request.exp) ||
        new Date(request.exp).toISOString() !== request.exp ||
        Date.parse(request.exp) <= now ||
        Date.parse(request.exp) - now > 24 * 3600000
    )
        throw new Error("contract request expired or expiry invalid");
    return {
        repo: request.repo,
        ticket: request.ticket,
        hash,
        contract,
        exp: request.exp,
    };
}
export async function signContractRequest(
    request,
    { credentials, config, now = Date.now },
) {
    const approvedAt = new Date(now()).toISOString();
    if (
        Date.parse(request.exp) <= now() ||
        Date.parse(request.exp) - Date.parse(approvedAt) > 24 * 3600000
    )
        throw new Error("contract request expired");
    const identity = {
        kind: "contract",
        repo: request.repo,
        ticket: request.ticket,
        hash: request.hash,
        approvedAt,
        exp: request.exp,
    };
    const challenge = new Uint8Array(
        await hashBytes(contractGrantPayload(identity)),
    );
    const options = {
        challenge,
        rpId: config.rpId,
        userVerification: "required",
        timeout: 120000,
    };
    if (config.credentialId)
        options.allowCredentials = [
            { type: "public-key", id: fromBase64Url(config.credentialId) },
        ];
    const assertion = await credentials.get({ publicKey: options });
    const response = assertion?.response;
    if (
        !assertion.rawId ||
        !response?.authenticatorData ||
        !response.clientDataJSON ||
        !response.signature
    )
        throw new Error("passkey assertion unavailable");
    let client;
    try {
        client = JSON.parse(new TextDecoder().decode(response.clientDataJSON));
    } catch {
        throw new Error("passkey client data malformed");
    }
    if (
        client.type !== "webauthn.get" ||
        client.crossOrigin === true ||
        client.origin !== config.origin ||
        client.challenge !== toBase64Url(challenge)
    )
        throw new Error("passkey assertion differs from contract request");
    const grant = {
        ...identity,
        credId: toBase64Url(new Uint8Array(assertion.rawId)),
        ...Object.fromEntries(
            ["authenticatorData", "clientDataJSON", "signature"].map(
                (field) => [
                    field,
                    toBase64Url(new Uint8Array(response[field])),
                ],
            ),
        ),
    };
    return `${CONTRACT_GRANT_PREFIX} ${toBase64Url(encoder.encode(JSON.stringify(grant)))}`;
}
export function createContractApp({
    document,
    credentials,
    fetch,
    config,
    location,
    now = Date.now,
}) {
    const $ = (id) => document.getElementById(id);
    let request,
        busy = false;
    const status = (text) => {
        $("status").textContent = text;
    };
    async function sign() {
        if (!request || busy) return;
        busy = true;
        $("sign").disabled = true;
        try {
            const line = await signContractRequest(request, {
                credentials,
                config,
                now,
            });
            $("out").value = line;
            $("output").hidden = false;
            $("signed").textContent =
                `${request.ticket}: contract ${request.hash}; expires ${request.exp}`;
            status(
                "Signed. Posting approval to the designated contract ledger…",
            );
            const response = await fetch(
                `${String(config.relayUrl).replace(/\/+$/, "")}/grant`,
                {
                    method: "POST",
                    credentials: "same-origin",
                    referrerPolicy: "no-referrer",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ line }),
                },
            );
            const result = await response.json();
            status(
                response.ok && result.ok
                    ? "Contract approval stored in the designated ledger."
                    : "Signed, but approval was not stored. Copy the grant line and ask the coordinator to retry the relay.",
            );
        } catch {
            status(
                "Contract not approved: cancelled, expired or relay unavailable. No approval claimed.",
            );
        } finally {
            busy = false;
            $("sign").disabled = false;
        }
    }
    async function start() {
        $("sign").hidden = true;
        try {
            if (
                location.origin !== config.origin ||
                !config.relayUrl ||
                !config.rpId
            )
                throw new Error();
            request = await parseContractRequest(location.hash, config, now());
            $("list").textContent =
                `${request.repo}\n${request.ticket}\nContract SHA-256: ${request.hash}\n\n${request.contract.requirements.map((req) => `${req.id}: ${req.claim}\nCheck argv: ${JSON.stringify(req.check)}`).join("\n\n")}\n\nAllowed files:\n${request.contract["allowed-files"].join("\n")}`;
            $("exp").textContent =
                `Contract approval expires ${request.exp}. Editing the Linear block requires approval again.`;
            $("sign").hidden = false;
            $("sign").addEventListener("click", sign);
            $("copy").addEventListener("click", async () => {
                try {
                    await globalThis.navigator.clipboard.writeText(
                        $("out").value,
                    );
                    status("Copied.");
                } catch {
                    status("Select and copy the signed line.");
                }
            });
            status(
                "Review the exact contract above, then approve with your existing passkey.",
            );
        } catch {
            status(
                "Invalid contract request or page origin. Signing disabled.",
            );
        }
    }
    return { start, sign };
}
