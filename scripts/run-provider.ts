// Own the command's process group until it completes or is cancelled.
import { constants } from "node:os";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
function agyResponse(output: string): string | undefined {
  for (const line of output.split("\n")) {
    if (!line.trim()) continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (event?.event !== "result") continue;
    const result = event.result;
    // The provider log drives quota fallback, even when agy exits non-zero.
    if (typeof result?.error === "string") console.error(result.error);
    if (result?.status === "SUCCESS" && typeof result.response === "string" && result.response.trim()) {
      return result.response;
    }
    return;
  }
}

const command = process.argv.slice(2);
const agy = command[0] === "agy";
let scratch: string | undefined;
let output: Promise<string> | undefined;
let result = 0;
try {
  if (!cancelled) {
    if (agy) {
      // Even TMPDIR can be inside the repository whose instructions agy would load.
      scratch = mkdtempSync("/tmp/quill-agy.");
      mkdirSync(`${scratch}/.agents/agents`, { recursive: true });
      writeFileSync(`${scratch}/.agents/agents/commit-writer.md`, `---
name: commit-writer
description: Writes commit messages and pull request text from the task text only.
tools: []
excludeDefaultComponents: true
skills: []
mcpServers: []
---
Follow the task text exactly. Output only what it asks for.
`);
    }
    const stdin = agy
      ? Buffer.from(JSON.stringify({ event: "user", message: { content: await Bun.stdin.text() } }) + "\n")
      : "inherit";
    child = Bun.spawn(command, {
      cwd: scratch,
      detached: true,
      stdin,
      stdout: agy ? "pipe" : "inherit",
      stderr: "inherit",
    });
    if (agy) output = new Response(child.stdout).text();
    if (cancelled) terminateGroup();
    result = await child.exited;
  }
} finally {
  try {
    terminateGroup();
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
}
if (output && !cancelled) {
  const response = agyResponse(await output);
  if (!result && response) {
    process.stdout.write(response);
  } else if (!result) {
    console.error("agy returned no successful non-empty response.");
    result = 1;
  }
}
process.exit(
  cancelled
    ? 128 + cancelled
    : child?.signalCode
      ? 128 + (typeof child.signalCode === "number" ? child.signalCode : constants.signals[child.signalCode])
      : result,
);
