#!/usr/bin/env node
// OPERATOR-RUN ONLY (JAM-358). Never called from create, restart, refresh or any lifecycle path.
// Reads a Claude credential from STDIN (whatever command the operator pipes in) and writes it
// to tmpfs /run/sdlc/claude-credential (mode 0400, uid 1001) in keith-computer over docker
// exec stdin. This script does not read the Keychain, files, env or argv for the value, and
// prints nothing about it.
//   <operator command that prints the credential> | node bin/keith-inject-credential.mjs
import { injectClaudeCredential } from "./lib/keith-host.mjs";

if (process.stdin.isTTY) {
  console.error("Usage: pipe the credential on stdin; refusing to read a terminal");
  process.exit(2);
}
const chunks = [];
let size = 0;
for await (const chunk of process.stdin) {
  size += chunk.length;
  if (size > 65536) {
    console.error("Credential on stdin too large; nothing written");
    process.exit(2);
  }
  chunks.push(chunk);
}
try {
  const credential = Buffer.concat(chunks).toString("utf8").replace(/\r?\n$/, "");
  console.log(JSON.stringify(await injectClaudeCredential(credential)));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
