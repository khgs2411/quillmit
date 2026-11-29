// Own the command's process group until it completes or is cancelled.
import { constants } from "node:os";
let child: ReturnType<typeof Bun.spawn> | undefined;
let cancelled = 0;
let groupTerminated = false;
function terminateGroup() {
  if (child && !groupTerminated) {
    try {
      process.kill(-child.pid, "SIGKILL");
      groupTerminated = true;
    } catch (error: any) {
      if (error.code !== "ESRCH" && !(error.code === "EPERM" && (child.exitCode !== null || child.signalCode !== null))) throw error;
    }
  }
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(signal, () => {
    cancelled = constants.signals[signal];
    terminateGroup();
  });
}
let result = 0;
try {
  if (!cancelled) {
    child = Bun.spawn(process.argv.slice(2), {
      detached: true,
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    });
    if (cancelled) terminateGroup();
    result = await child.exited;
  }
} finally {
  terminateGroup();
}
process.exit(
  cancelled
    ? 128 + cancelled
    : child?.signalCode
      ? 128 + (typeof child.signalCode === "number" ? child.signalCode : constants.signals[child.signalCode])
      : result,
);
