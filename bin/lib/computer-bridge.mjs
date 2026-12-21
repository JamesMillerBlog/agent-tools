// Host loopback-only stdio transport. No Docker socket enters the computer.
import net from "node:net";
import http from "node:http";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { runProcess as run } from "../../src/commands/recipe.js";
const [id, root, name = "sdlc-computer"] = process.argv.slice(2);
const { validateComputer, main } = await import(
  pathToFileURL(`${root}/bin/container-computer.mjs`).href
);
const { profileFor } = await import(
  pathToFileURL(`${root}/bin/lib/keith-computer.mjs`).href
);
const profile = profileFor(name);
const CONTAINER = profile.container;
let initial;
try {
  initial = validateComputer(
    JSON.parse(await run("docker", ["inspect", CONTAINER]))[0],
    id,
    profile,
  );
} catch {
  process.exit(1);
}
let started = initial.State.StartedAt;
let lastRefresh = Date.now();
let refreshing = false;
let stopping = false;
let refreshHealthy = true;
const children = new Set();
const transport = net.createServer({ allowHalfOpen: true }, (socket) => {
  if (children.size >= 32 || stopping) {
    socket.destroy();
    return;
  }
  // Constant in-container address, unprivileged exec, no secrets in argv/env.
  const code =
    'const n=require("net");const s=n.connect(7678,"127.0.0.1");process.stdin.pipe(s);s.pipe(process.stdout);s.on("error",()=>process.exit(1));s.on("close",()=>process.exit(0));';
  const child = spawn(
    "docker",
    ["exec", "-i", "--user", "agent", id, "node", "-e", code],
    { stdio: ["pipe", "pipe", "ignore"] },
  );
  children.add(child);
  socket.pipe(child.stdin);
  child.stdout.pipe(socket);
  child.stdin.on("error", () => socket.destroy());
  child.on("error", () => socket.destroy());
  child.on("close", () => {
    children.delete(child);
    socket.destroy();
  });
  socket.on("error", () => child.kill());
  socket.on("close", () => child.kill());
});
transport.listen(profile.transportPort, "127.0.0.1");
transport.on("error", () => process.exit(1));
const health = http.createServer((request, response) => {
  if (request.url === "/health" && request.method === "GET") {
    response.end(id);
    return;
  }
  if (request.url === "/status" && request.method === "GET") {
    response.end(JSON.stringify({ id, refreshHealthy, refreshing }));
    return;
  }
  if (request.url !== "/stop" || request.method !== "POST") {
    response.writeHead(404);
    response.end();
    return;
  }
  let body = "";
  request.on("data", (data) => {
    body += data;
    if (body.length > 128) request.destroy();
  });
  request.on("end", () => {
    if (body !== id) {
      response.writeHead(409);
      response.end();
      return;
    }
    stopping = true;
    clearInterval(timer);
    response.end("stopped");
    for (const child of children) child.kill();
    transport.close();
    health.close();
  });
});
health.listen(profile.controlPort, "127.0.0.1");
health.on("error", () => process.exit(1));
// Service supervision, not an agent wait loop. Restart clears tmpfs; rehydrate
// exclusively through the existing recipe credential path. No raw errors/logs.
const timer = setInterval(async () => {
  if (refreshing || stopping) return;
  refreshing = true;
  try {
    const info = validateComputer(
      JSON.parse(await run("docker", ["inspect", CONTAINER]))[0],
      id,
      profile,
    );
    if (
      info.State.Running &&
      (info.State.StartedAt !== started ||
        Date.now() - lastRefresh > 45 * 60 * 1000)
    ) {
      await main(["refresh", "--name", name]);
      started = info.State.StartedAt;
      lastRefresh = Date.now();
    }
    refreshHealthy = true;
  } catch {
    refreshHealthy = false;
  } finally {
    refreshing = false;
  }
}, 10000);
