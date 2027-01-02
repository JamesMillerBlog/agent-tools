// Render Access configuration only. No account access, authentication or deployment.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

let template;
try {
  template = JSON.parse(
    readFileSync(new URL("./access.json", import.meta.url), "utf8"),
  );
} catch {
  throw new Error("Access template is missing or malformed");
}
export function accessApplication(env) {
  const id = env.ACCESS_GITHUB_IDP_ID;
  const email = env.ACCESS_JAMES_EMAIL;
  if (
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(
      id ?? "",
    )
  ) {
    throw new Error(
      "ACCESS_GITHUB_IDP_ID must identify the GitHub IdP created by James",
    );
  }
  if (
    !/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,}$/.test(
      email ?? "",
    )
  ) {
    throw new Error(
      "ACCESS_JAMES_EMAIL must contain exactly one verified GitHub email",
    );
  }
  if (template.identity_provider.type !== "github")
    throw new Error("GitHub IdP required");
  const rendered = structuredClone(template.application);
  rendered.allowed_idps = [id];
  rendered.policies[0].include = [{ email: { email } }];
  rendered.policies[0].require = [{ login_method: { id } }];
  if (
    rendered.policies.length !== 1 ||
    rendered.policies[0].decision !== "allow"
  )
    throw new Error("Exactly one allow policy required");
  return rendered;
}

export function shortLinkAccessApplication(env) {
  const tokenId = env.ACCESS_SHORT_LINK_SERVICE_TOKEN_ID;
  if (
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(
      tokenId ?? "",
    )
  ) {
    throw new Error(
      "ACCESS_SHORT_LINK_SERVICE_TOKEN_ID must be a valid Cloudflare Access service token UUID",
    );
  }
  const rendered = structuredClone(template.short_link_application);
  if (
    !rendered ||
    rendered.domain !== "grant.jamesmiller.blog/api/short-link/create" ||
    rendered.type !== "self_hosted"
  ) {
    throw new Error("Short link Access application template invalid");
  }
  rendered.policies[0].include = [{ service_token: { token_id: tokenId } }];
  if (
    rendered.policies.length !== 1 ||
    rendered.policies[0].decision !== "non_identity"
  ) {
    throw new Error("Exactly one non_identity service-token policy required");
  }
  return rendered;
}

export function planRecordAccessApplication(env) {
  const tokenId = env.ACCESS_PLAN_RECORD_SERVICE_TOKEN_ID;
  if (
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(
      tokenId ?? "",
    )
  ) {
    throw new Error(
      "ACCESS_PLAN_RECORD_SERVICE_TOKEN_ID must be a valid Cloudflare Access service token UUID",
    );
  }
  const rendered = structuredClone(template.plan_record_application);
  if (
    !rendered ||
    rendered.domain !== "grant.jamesmiller.blog/api/plan-record" ||
    rendered.type !== "self_hosted"
  ) {
    throw new Error("Plan record Access application template invalid");
  }
  rendered.policies[0].include = [{ service_token: { token_id: tokenId } }];
  if (
    rendered.policies.length !== 1 ||
    rendered.policies[0].decision !== "non_identity"
  ) {
    throw new Error("Exactly one non_identity service-token policy required");
  }
  return rendered;
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  try {
    const args = process.argv.slice(2);
    if (args.length === 0) {
      console.log(JSON.stringify(accessApplication(process.env), null, 2));
    } else if (args.length === 1 && args[0] === "--short-link") {
      console.log(
        JSON.stringify(shortLinkAccessApplication(process.env), null, 2),
      );
    } else if (args.length === 1 && args[0] === "--plan-record") {
      console.log(
        JSON.stringify(planRecordAccessApplication(process.env), null, 2),
      );
    } else {
      console.error(
        "Usage: node relay/access-config.mjs [--short-link|--plan-record]",
      );
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
