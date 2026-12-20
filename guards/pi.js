import { checkHostGuard } from "./policy.mjs";

export default function hostGuard(pi) {
  pi.on("tool_call", (event, ctx) => {
    // ctx.cwd, not event.input.cwd: tool arguments must not select guard scope.
    const result = checkHostGuard({
      cwd: ctx.cwd,
      tool: event.toolName,
      command: event.input?.command,
    });
    if (!result.allow) return { block: true, reason: result.reason };
  });
  pi.on("user_bash", (event, ctx) => {
    const result = checkHostGuard({
      cwd: ctx.cwd,
      tool: "user_bash",
      command: event.command,
    });
    if (!result.allow)
      return {
        result: {
          output: result.reason,
          exitCode: 2,
          cancelled: false,
          truncated: false,
        },
      };
  });
}
