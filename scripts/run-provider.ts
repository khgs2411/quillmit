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

function geminiQuotaReset(output: string): number | undefined {
  let groups;
  try {
    groups = JSON.parse(output)?.command?.data?.groups;
  } catch {
    return;
  }
  if (!Array.isArray(groups)) return;
  let reset = Infinity;
  let spent = false;
  const now = Date.now();
  for (const group of groups) {
    if (typeof group?.name !== "string" || !/^gemini\b/i.test(group.name) || !Array.isArray(group.buckets)) continue;
    for (const bucket of group.buckets) {
      if (bucket?.remaining_fraction !== 0) continue;
      spent = true;
      const time = bucket.reset_time;
      if (typeof time !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(time)) continue;
      const deadline = Date.parse(time);
      if (deadline > now) reset = Math.min(reset, deadline);
    }
  }
  // Zero confirms exhaustion without a usable deadline.
  if (spent) return Number.isFinite(reset) ? Math.ceil(reset / 1000) : 0;
}

const command = process.argv.slice(2);
const agy = command[0] === "agy";
const usage = agy && command[1] === "usage";
let scratch: string | undefined;
let output: Promise<string> | undefined;
let usageTimer: ReturnType<typeof setTimeout> | undefined;
let usageTimedOut = false;
let result = 0;
try {
  if (!cancelled) {
    const isolated = agy || command[0] === "codex";
    if (isolated) {
      // TMPDIR can be inside the repository whose instructions the CLI would load.
      scratch = mkdtempSync(`/tmp/quill-${command[0]}.`);
    }
    if (agy) {
      mkdirSync(`${scratch}/.agents/agents`, { recursive: true });
      writeFileSync(`${scratch}/.agents/agents/commit-writer.md`, `---
name: commit-writer
description: Writes commit messages and pull request text from the task text only.
tools: []
excludeDefaultComponents: true
skills: []
mcpServers: []
---
${process.env.QUILL_PROVIDER_INSTRUCTION}
`);
    }
    const stdin = agy && !usage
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
    if (usage) {
      usageTimer = setTimeout(() => {
        usageTimedOut = true;
        terminateGroup();
      }, 15_000);
    }
    if (cancelled) terminateGroup();
    result = await child.exited;
  }
} finally {
  clearTimeout(usageTimer);
  try {
    terminateGroup();
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
}
if (output && !cancelled && usage) {
  // Exit zero only for a confirmed exhausted Gemini bucket.
  if (usageTimedOut || result) {
    result = 1;
  } else {
    const reset = geminiQuotaReset(await output);
    if (reset === undefined) result = 1;
    else if (reset > 0) console.log(reset);
  }
} else if (output && !cancelled) {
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
