// Private grant page contract mode; all descriptions are text nodes, never HTML.
import {
    canonicalContract,
    validateContract,
    validateBatchScope,
    validateBatchPermissions,
    validatePlannerTests,
    compareBatchEntries,
    contractGrantPayload,
    contractBatchPayload,
    CONTRACT_GRANT_PREFIX,
    CONTRACT_BATCH_PREFIX,
    MAX_BATCH_CONTRACTS,
    LOCKED,
    matchesContractGlob,
} from "../src/lib/contract-format.js";
import { toBase64Url, fromBase64Url } from '../grant-page-src/challenge.js';

export const MAX_FRAGMENT_LENGTH = 160000;

const SENSITIVE_PATTERNS = [
    ...LOCKED,
    "relay/**",
    "grant-page-src/**",
    "grant-page/**",
    "bin/grant-*",
    "src/lib/grant*",
    "src/lib/contract-*",
    "src/lib/proof-contract*",
];

export function isSensitiveFile(path) {
    if (typeof path !== "string" || !path) return false;
    return SENSITIVE_PATTERNS.some((pattern) => {
        if (matchesContractGlob(pattern, path)) return true;
        if (pattern.endsWith("/**")) {
            const prefix = pattern.slice(0, -2);
            return path.startsWith(prefix) || prefix.startsWith(path.endsWith("/") ? path : `${path}/`);
        }
        return path === pattern;
    });
}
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
        title:
            typeof request.title === "string"
                ? request.title
                      .replace(
                          /[\x00-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g,
                          "",
                      )
                      .trim()
                      .slice(0, 200)
                : "",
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
export async function parseContractBatchRequest(fragment, config, now) {
    if (
        typeof fragment !== "string" ||
        !fragment.startsWith("#") ||
        fragment.length > MAX_FRAGMENT_LENGTH
    )
        throw new Error("contract batch request oversized");
    let request;
    try {
        request = JSON.parse(
            new TextDecoder("utf-8", { fatal: true }).decode(
                fromBase64Url(fragment.slice(1)),
            ),
        );
    } catch {
        throw new Error("contract batch request malformed");
    }
    const topKeys =
        request && typeof request === "object" && !Array.isArray(request)
            ? Object.keys(request).sort().join(",")
            : "";
    if (
        topKeys !== "entries,exp,kind,scope" ||
        request.kind !== "contract-batch"
    )
        throw new Error("contract batch schema invalid");
    const scope = validateBatchScope(request.scope);
    if (
        typeof request.exp !== "string" ||
        !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(request.exp) ||
        new Date(request.exp).toISOString() !== request.exp ||
        Date.parse(request.exp) <= now ||
        Date.parse(request.exp) - now > 24 * 3600000
    )
        throw new Error("contract batch request expired or expiry invalid");
    if (
        !Array.isArray(request.entries) ||
        request.entries.length < 1 ||
        request.entries.length > MAX_BATCH_CONTRACTS
    )
        throw new Error("contract batch entries invalid");
    const allowedEntryKeys = new Set([
        "repo",
        "ticket",
        "hash",
        "contract",
        "plannerTests",
    ]);
    const verifiedEntries = [];
    for (const entry of request.entries) {
        if (!entry || typeof entry !== "object" || Array.isArray(entry))
            throw new Error("contract batch entry invalid");
        const keys = Object.keys(entry);
        if (
            keys.some((k) => !allowedEntryKeys.has(k)) ||
            !["repo", "ticket", "hash", "contract"].every((k) =>
                keys.includes(k),
            ) ||
            !config.allowedRepos.includes(entry.repo) ||
            entry.ticket !== entry.contract?.ticket ||
            !/^[a-f0-9]{64}$/.test(entry.hash ?? "")
        )
            throw new Error("contract batch entry identity invalid");
        const { ticket: _ticket, ...schema } = entry.contract;
        const contract = validateContract(entry.ticket, schema);
        const hash = hex(await hashBytes(canonicalContract(contract)));
        if (hash !== entry.hash)
            throw new Error("contract hash differs from displayed content");
        const normalized = { repo: entry.repo, ticket: entry.ticket, hash, contract };
        if (Object.prototype.hasOwnProperty.call(entry, "plannerTests")) {
            normalized.plannerTests = validatePlannerTests(entry.plannerTests);
        }
        verifiedEntries.push(normalized);
    }
    verifiedEntries.sort(compareBatchEntries);
    for (let i = 1; i < verifiedEntries.length; i++) {
        if (compareBatchEntries(verifiedEntries[i - 1], verifiedEntries[i]) === 0)
            throw new Error("duplicate contract in batch");
    }
    return {
        kind: "contract-batch",
        scope,
        exp: request.exp,
        entries: verifiedEntries,
    };
}
export async function signContractBatchRequest(
    request,
    { credentials, config, now = Date.now, permissions },
) {
    const approvedAt = new Date(now()).toISOString();
    if (
        Date.parse(request.exp) <= now() ||
        Date.parse(request.exp) - Date.parse(approvedAt) > 24 * 3600000
    )
        throw new Error("contract batch request expired");
    const validatedPerms = validateBatchPermissions(
        permissions ?? {
            approvePlans: true,
            plannerAmendments: false,
            mergeWhenReady: false,
        },
    );
    const canonicalEntries = [...request.entries]
        .sort(compareBatchEntries)
        .map((entry) => {
            const item = {
                repo: entry.repo,
                ticket: entry.ticket,
                hash: entry.hash,
            };
            if (Array.isArray(entry.plannerTests))
                item.plannerTests = entry.plannerTests;
            return item;
        });
    const identity = {
        kind: "contract-batch",
        scope: request.scope,
        permissions: validatedPerms,
        entries: canonicalEntries,
        approvedAt,
        exp: request.exp,
    };
    const challenge = new Uint8Array(
        await hashBytes(contractBatchPayload(identity)),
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
        throw new Error("passkey assertion differs from contract batch request");
    const batchGrant = {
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
    return `${CONTRACT_BATCH_PREFIX} ${toBase64Url(encoder.encode(JSON.stringify(batchGrant)))}`;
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
    const params = new URLSearchParams(location.search || "");
    const isBatch =
        params.get("mode") === "batch" ||
        params.get("kind") === "contract-batch";
    let request,
        lastSignedLine = null,
        submittedBatchPermissions = null,
        batchPermInputs = [],
        retryBtn = null,
        batchSignedPre = null,
        batchModeLabel = null,
        batchPermissions = {
            approvePlans: true,
            plannerAmendments: false,
            mergeWhenReady: false,
        },
        busy = false;
    const status = (text) => {
        $("status").textContent = text;
    };
    const el = (tag, text, className) => {
        const node = document.createElement(tag);
        if (text !== undefined) node.textContent = String(text);
        if (className) node.className = className;
        return node;
    };
    function applyContractChrome() {
        document.title = "Approve contract";
        const heading = $("page-title");
        if (heading) heading.textContent = "Approve contract";
        const label = $("wordmark-label");
        if (label) label.textContent = "Contract approval";
        const intro = $("intro");
        if (intro)
            intro.textContent =
                "Review the contract summary, requirements, allowed files, and exact signed text, then approve with your passkey.";
        const footer = $("page-footer");
        if (footer) footer.textContent = "Contract approvals / Passkey approval";
    }
    function renderContract(req) {
        const list = $("list");
        list.textContent = "";

        // Summary card
        const summary = el("section", undefined, "card summary-card");
        summary.append(el("h2", "Contract summary"));
        const dl = el("dl", undefined, "summary-grid");
        const addMeta = (term, value, valueClass) => {
            const cell = el("div", undefined, "summary-item");
            cell.append(el("dt", term));
            const dd = el("dd", undefined, valueClass);
            if (valueClass === "hash-value") {
                dd.append(el("code", value, "hash"));
            } else {
                dd.textContent = String(value);
            }
            cell.append(dd);
            dl.append(cell);
        };
        addMeta("Repo", req.repo);
        addMeta("Ticket", req.ticket);
        addMeta("Linear title (unverified link metadata)", req.title || req.ticket);
        addMeta("Expires", req.exp);
        addMeta("Contract SHA-256", req.hash, "hash-value");
        summary.append(dl);
        list.append(summary);

        // Requirements: one card per requirement with ID, plain claim, and collapsed check argv
        const reqSection = el("section", undefined, "requirements-section");
        reqSection.append(
            el("h2", `Requirements (${req.contract.requirements.length})`),
        );
        for (const item of req.contract.requirements) {
            const card = el("article", undefined, "card req-card");
            const header = el("div", undefined, "req-header");
            header.append(el("span", item.id, "req-id"));
            card.append(header);
            card.append(el("p", item.claim, "req-claim"));
            const details = el("details", undefined, "check-details");
            details.append(el("summary", "Show check"));
            const pre = el("pre", undefined, "check-argv");
            pre.append(el("code", JSON.stringify(item.check)));
            details.append(pre);
            card.append(details);
            reqSection.append(card);
        }
        list.append(reqSection);

        // Allowed files: red-flag sensitive / locked files
        const filesCard = el("section", undefined, "card files-card");
        filesCard.append(
            el("h2", `Allowed files (${req.contract["allowed-files"].length})`),
        );
        const ul = el("ul", undefined, "allowed-files");
        for (const file of req.contract["allowed-files"]) {
            const sensitive = isSensitiveFile(file);
            const li = el(
                "li",
                undefined,
                sensitive ? "allowed-file sensitive-file" : "allowed-file",
            );
            if (sensitive) {
                li.append(el("span", "SENSITIVE", "flag-badge"));
            }
            li.append(el("code", file, "file-path"));
            ul.append(li);
        }
        filesCard.append(ul);
        list.append(filesCard);

        // Exact signed text: collapsed by default, every signed byte recoverable
        const signedDetails = el("details", undefined, "card signed-text-details");
        signedDetails.append(el("summary", "Exact signed text"));
        signedDetails.append(
            el(
                "p",
                "Exact payload signed by your passkey (approvedAt is stamped when you approve) and the canonical contract JSON covered by its SHA-256 hash.",
                "signed-text-note",
            ),
        );
        const payloadPreview = contractGrantPayload({
            kind: "contract",
            repo: req.repo,
            ticket: req.ticket,
            hash: req.hash,
            approvedAt: "<approvedAt>",
            exp: req.exp,
        });
        const canonical = canonicalContract(req.contract);
        const signedPre = el("pre", undefined, "signed-text");
        signedPre.append(
            el(
                "code",
                `${payloadPreview}\n\nCanonical contract JSON:\n${canonical}`,
            ),
        );
        signedDetails.append(signedPre);
        list.append(signedDetails);
    }
    function batchPayloadPreview(req, perms) {
        const canonicalEntries = [...req.entries]
            .sort(compareBatchEntries)
            .map((entry) => {
                const item = {
                    repo: entry.repo,
                    ticket: entry.ticket,
                    hash: entry.hash,
                };
                if (Array.isArray(entry.plannerTests))
                    item.plannerTests = entry.plannerTests;
                return item;
            });
        return contractBatchPayload({
            kind: "contract-batch",
            scope: req.scope,
            permissions: perms,
            entries: canonicalEntries,
            approvedAt: "<approvedAt>",
            exp: req.exp,
        });
    }
    function setBatchPermissionsDisabled(disabled) {
        for (const input of batchPermInputs) {
            input.disabled = disabled;
        }
    }
    function formatBatchPermissions(perms) {
        const active = [];
        if (perms.approvePlans) active.push("approve plans");
        if (perms.plannerAmendments) active.push("planner-signed amendments");
        if (perms.mergeWhenReady) active.push("merge when ready (flag only)");
        return active.join(", ");
    }
    function updateBatchPermissionsUI() {
        const displayPerms = submittedBatchPermissions || batchPermissions;
        const locked = submittedBatchPermissions !== null || lastSignedLine !== null;
        const anyEnabled =
            displayPerms.approvePlans ||
            displayPerms.plannerAmendments ||
            displayPerms.mergeWhenReady;
        $("sign").disabled = !anyEnabled || locked || busy;
        setBatchPermissionsDisabled(locked || busy);
        if (batchModeLabel) {
            if (!anyEnabled) {
                batchModeLabel.textContent =
                    "Select at least one permission to enable signing.";
            } else if (
                displayPerms.approvePlans &&
                !displayPerms.plannerAmendments &&
                !displayPerms.mergeWhenReady
            ) {
                batchModeLabel.textContent = "Mode: Approve plans only";
            } else {
                batchModeLabel.textContent = `Mode: ${formatBatchPermissions(displayPerms)}`;
            }
        }
        if (batchSignedPre && request) {
            if (anyEnabled) {
                batchSignedPre.textContent = batchPayloadPreview(
                    request,
                    displayPerms,
                );
            } else {
                batchSignedPre.textContent =
                    "At least one permission must be selected before signing.";
            }
        }
    }
    function renderBatch(req) {
        const list = $("list");
        list.textContent = "";

        const scopeCard = el("section", undefined, "card summary-card");
        scopeCard.append(el("h2", "Scoped contract approval"));
        const dl = el("dl", undefined, "summary-grid");
        const addMeta = (term, value) => {
            const cell = el("div", undefined, "summary-item");
            cell.append(el("dt", term));
            const dd = el("dd");
            dd.textContent = String(value);
            cell.append(dd);
            dl.append(cell);
        };
        addMeta("Scope kind", req.scope.kind);
        addMeta("Scope", req.scope.label);
        addMeta("Contracts", req.entries.length);
        addMeta("Expires", req.exp);
        scopeCard.append(dl);
        list.append(scopeCard);

        const permsCard = el("section", undefined, "card permissions-card");
        permsCard.append(el("h2", "Permissions signed with passkey"));
        batchPermInputs = [];
        const addPerm = (key, cls, labelText, checked) => {
            const label = el("label", undefined, "perm-option");
            const input = el("input");
            input.type = "checkbox";
            input.className = cls;
            input.checked = checked;
            input.addEventListener("change", () => {
                if (submittedBatchPermissions || lastSignedLine || busy) {
                    input.checked = Boolean(
                        (submittedBatchPermissions || batchPermissions)[key],
                    );
                    return;
                }
                batchPermissions[key] = Boolean(input.checked);
                updateBatchPermissionsUI();
            });
            batchPermInputs.push(input);
            label.append(input);
            label.append(el("span", labelText));
            permsCard.append(label);
        };
        addPerm(
            "approvePlans",
            "perm-approve-plans",
            "Approve plans and planner tests",
            batchPermissions.approvePlans,
        );
        addPerm(
            "plannerAmendments",
            "perm-planner-amendments",
            "Allow planner-signed test or contract changes (Neon plan record required)",
            batchPermissions.plannerAmendments,
        );
        addPerm(
            "mergeWhenReady",
            "perm-merge-when-ready",
            "Record mergeWhenReady flag (merge integration pending; per-PR passkey still required)",
            batchPermissions.mergeWhenReady,
        );
        batchModeLabel = el("p", "", "perm-mode-label");
        permsCard.append(batchModeLabel);
        list.append(permsCard);

        for (const entry of req.entries) {
            const card = el("article", undefined, "card batch-entry-card");
            card.append(el("h3", `${entry.repo} ${entry.ticket}`));
            const hashLine = el("p", undefined, "hash-value");
            hashLine.append(el("code", entry.hash, "hash"));
            card.append(hashLine);
            for (const item of entry.contract.requirements) {
                const reqEl = el("div", undefined, "req-item");
                reqEl.append(el("span", item.id, "req-id"));
                reqEl.append(el("p", item.claim, "req-claim"));
                const pre = el("pre", undefined, "check-argv");
                pre.append(el("code", JSON.stringify(item.check)));
                reqEl.append(pre);
                card.append(reqEl);
            }
            const ul = el("ul", undefined, "allowed-files");
            for (const file of entry.contract["allowed-files"]) {
                const sensitive = isSensitiveFile(file);
                const li = el(
                    "li",
                    undefined,
                    sensitive ? "allowed-file sensitive-file" : "allowed-file",
                );
                if (sensitive) {
                    li.append(el("span", "SENSITIVE", "flag-badge"));
                }
                li.append(el("code", file, "file-path"));
                ul.append(li);
            }
            card.append(ul);
            if (Array.isArray(entry.plannerTests)) {
                const pt = el("ul", undefined, "planner-tests");
                for (const t of entry.plannerTests) {
                    pt.append(el("li", `${t.path}: ${t.sha256}`));
                }
                card.append(pt);
            }
            list.append(card);
        }

        const signedDetails = el(
            "details",
            undefined,
            "card signed-text-details",
        );
        signedDetails.append(el("summary", "Exact signed text"));
        const signedPre = el("pre", undefined, "signed-text");
        batchSignedPre = el("code", "");
        signedPre.append(batchSignedPre);
        signedDetails.append(signedPre);
        list.append(signedDetails);

        retryBtn = el("button", "Retry", "batch-retry");
        retryBtn.type = "button";
        retryBtn.hidden = true;
        retryBtn.addEventListener("click", async () => {
            if (!lastSignedLine || busy) return;
            busy = true;
            retryBtn.disabled = true;
            try {
                await submitBatchLine(lastSignedLine);
            } finally {
                busy = false;
                retryBtn.disabled = false;
            }
        });
        $("output").append(retryBtn);

        updateBatchPermissionsUI();
    }
    async function submitBatchLine(line) {
        status(
            "Signed. Posting scoped approval to the designated contract ledger…",
        );
        let response, result;
        try {
            response = await fetch(
                `${String(config.relayUrl).replace(/\/+$/, "")}/grant`,
                {
                    method: "POST",
                    credentials: "same-origin",
                    referrerPolicy: "no-referrer",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ line }),
                },
            );
            result = await response.json();
        } catch {
            if (retryBtn) retryBtn.hidden = false;
            status(
                "Signed, but relay request failed. No approval confirmed yet. Use Retry to submit again.",
            );
            return;
        }
        const landed = Array.isArray(result?.posted) ? result.posted : [];
        const failed = Array.isArray(result?.failed) ? result.failed : [];
        const resultRows = Array.isArray(result?.results) ? result.results : [];
        const allConfirmed =
            response.ok &&
            result?.ok === true &&
            request.entries.every((entry) =>
                resultRows.some(
                    (row) =>
                        row.repo === entry.repo &&
                        row.ticket === entry.ticket &&
                        (row.status === "posted" || row.status === "skipped"),
                ),
            );
        if (allConfirmed) {
            if (retryBtn) retryBtn.hidden = true;
            status(
                `Scoped contract approval stored in the designated ledger (${landed.join(", ")}).`,
            );
            return;
        }
        if (retryBtn) retryBtn.hidden = false;
        status(
            `Approval not complete. Landed: ${landed.length ? landed.join(", ") : "none"}. Failed: ${failed.length ? failed.join(", ") : "unknown"}. Click Retry to post missing comments.`,
        );
    }
    async function sign() {
        if (!request || busy) return;
        busy = true;
        $("sign").disabled = true;
        try {
            if (isBatch) {
                submittedBatchPermissions = { ...batchPermissions };
                updateBatchPermissionsUI();
                const line = await signContractBatchRequest(request, {
                    credentials,
                    config,
                    now,
                    permissions: submittedBatchPermissions,
                });
                lastSignedLine = line;
                $("out").value = line;
                $("output").hidden = false;
                $("signed").textContent =
                    `${request.scope.kind}=${request.scope.label}: ${request.entries.length} contract(s); permissions: ${formatBatchPermissions(submittedBatchPermissions)}; expires ${request.exp}`;
                await submitBatchLine(line);
                return;
            }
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
            if (isBatch && !lastSignedLine) {
                submittedBatchPermissions = null;
            }
            status(
                "Contract not approved: cancelled, expired or relay unavailable. No approval claimed.",
            );
        } finally {
            busy = false;
            if (isBatch) {
                updateBatchPermissionsUI();
            } else {
                $("sign").disabled = false;
            }
        }
    }
    async function start() {
        applyContractChrome();
        $("sign").hidden = true;
        try {
            if (
                location.origin !== config.origin ||
                !config.relayUrl ||
                !config.rpId
            )
                throw new Error();
            if (isBatch) {
                request = await parseContractBatchRequest(
                    location.hash,
                    config,
                    now(),
                );
                renderBatch(request);
                $("exp").textContent =
                    `Scoped approval expires ${request.exp}.`;
            } else {
                request = await parseContractRequest(
                    location.hash,
                    config,
                    now(),
                );
                renderContract(request);
                $("exp").textContent =
                    `Contract approval expires ${request.exp}. Editing the Linear block requires approval again.`;
            }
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
