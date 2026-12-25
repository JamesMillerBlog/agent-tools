// Credential-free Pi configuration. Limits are local conservative caps, not
// provider pricing/limits metadata. Key resolves from recipe tmpfs at call time.
import { readFile, writeFile, mkdir, rename } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
export const OPENCODE_GO_BASE_URL = "https://opencode.ai/zen/go/v1";
export const providerConfig = {
  providers: {
    opencode: {
      baseUrl: OPENCODE_GO_BASE_URL,
      api: "openai-completions",
      apiKey: "!cat /run/sdlc/opencode-api-key",
      models: [
        {
          id: "glm-5.3",
          reasoning: true,
          input: ["text"],
          contextWindow: 128000,
          maxTokens: 16384,
        },
      ],
    },
  },
};
const legacyConfig = {
  providers: { opencode: { apiKey: "!cat /run/sdlc/opencode-api-key" } },
};
const legacyZenConfig = {
  providers: {
    opencode: {
      ...providerConfig.providers.opencode,
      baseUrl: OPENCODE_GO_BASE_URL.replace("/zen/go/", "/zen/"),
    },
  },
};
export async function configureProvider(path) {
  let previous;
  try {
    previous = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT")
      throw new Error("Existing Pi model configuration is unreadable");
  }
  const same = (value) => JSON.stringify(value) === JSON.stringify(previous);
  if (
    previous &&
    !same(legacyConfig) &&
    !same(legacyZenConfig) &&
    !same(providerConfig)
  )
    throw new Error("Refusing unrelated Pi provider configuration");
  if (same(providerConfig)) return;
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(`${path}.computer-tmp`, JSON.stringify(providerConfig), {
    mode: 0o600,
    flag: "wx",
  });
  await rename(`${path}.computer-tmp`, path);
}
export async function removeLegacyShellExport(path) {
  let previous;
  try {
    previous = await readFile(path, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  const lines = previous.split("\n");
  if (
    lines[0] === "if [ -r /run/sdlc/opencode-api-key ]; then" &&
    lines[1]?.trim().startsWith("export ") &&
    lines[1].includes("OPENCODE_API_KEY=") &&
    lines[2] === "fi"
  ) {
    const next = lines.slice(3).join("\n");
    if (/^\s*export\s+OPENCODE_API_KEY\b/m.test(next))
      throw new Error("Unmanaged OpenCode shell export remains");
    await writeFile(`${path}.computer-tmp`, next, { mode: 0o600, flag: "wx" });
    await rename(`${path}.computer-tmp`, path);
  } else if (/^\s*export\s+OPENCODE_API_KEY\b/m.test(previous))
    throw new Error("Refusing unmanaged OpenCode shell export");
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  configureProvider("/home/agent/.pi/agent/models.json")
    .then(() => removeLegacyShellExport("/home/agent/.bashrc"))
    .then(() =>
      console.log(
        "Pi provider configured; no credential values written or exported",
      ),
    )
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
}
