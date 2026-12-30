// @ts-check
// Installs the pinned Antigravity CLI binary into /usr/local/libexec/agy
// and writes the fail-closed tmpfs credential wrapper to /usr/local/bin/agy.
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { installAntigravity } from "/opt/agent-tools/src/lib/antigravity-install.js";
import { renderAntigravityWrapper } from "/opt/agent-tools/src/lib/antigravity-provider.js";

await installAntigravity({ destDir: "/usr/local/libexec", arch: process.arch });
mkdirSync("/usr/local/bin", { recursive: true });
writeFileSync("/usr/local/bin/agy", renderAntigravityWrapper("/usr/local/libexec/agy"), { mode: 0o600 });
chmodSync("/usr/local/bin/agy", 0o755);
console.log(`installed antigravity (${process.arch}) wrapper to /usr/local/bin/agy`);
