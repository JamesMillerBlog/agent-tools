// Create's success requires both registered repos, not merely a reachable pairing.
// Keep registration outside the pairing condition: a recreated registry can be
// empty even when the host still remembers a paired environment.
function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("Computer repo operation returned invalid JSON; raw output withheld");
  }
}

export async function completeComputerCreate({ state, pair, execute, cli, name, container }) {
  if (!state.paired) await pair(state);
  await execute("docker", [
    "exec", "--user", "agent", container, "sh", "-c",
    "test -d /work/blog/.git || git clone https://github.com/JamesMillerBlog/blog.git /work/blog",
  ]);
  const paths = ["/work/agent-tools", "/work/blog"];
  for (const path of paths) {
    const result = parseJson(await execute(cli, [
      "repo", "add", "--environment", name, "--path", path, "--json",
    ]));
    if (!result.ok) throw new Error("Remote repo registration refused");
  }
  const response = parseJson(await execute(cli, [
    "repo", "list", "--environment", name, "--json",
  ]));
  if (response.ok !== true || !Array.isArray(response.result?.repos))
    throw new Error("Remote repo registration readback refused");
  const missing = paths.filter((path) =>
    !response.result.repos.some((repo) => repo?.path === path));
  if (missing.length)
    throw new Error(`Remote repo registration missing required repos: ${missing.join(", ")}`);
}
