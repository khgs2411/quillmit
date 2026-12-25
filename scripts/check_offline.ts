import os, { constants } from "node:os";
import { accessSync, constants as fsConstants, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync } from "node:fs";
import { isAbsolute, join } from "node:path";

/** Run the offline test cases from the repository root on one shared pool. */

type Outcome = { passed: boolean; skipped: boolean; output: string };
type TimedOutcome = { started: number; finished: number; outcome: Outcome };
type Case = { suite: string; name: string; command: string[] };

// Follow the original Python runner's CPU-based pool width.
const poolWidth = os.cpus().length || 1;
const realSuite = "test_tui_real.ts";
const worktreeSuite = "test_worktree.ts";
const costSuite = "test_cost.ts";
const suiteCommands: [string, string[]][] = [
  ["test_quill.sh", ["zsh", "test_quill.sh"]],
  ["test_large_context.ts", ["bun", "--no-env-file", "--config=/dev/null", "test_large_context.ts"]],
  ["test_issue.ts", ["bun", "--no-env-file", "--config=/dev/null", "test_issue.ts"]],
  ["test_release.sh", ["zsh", "test_release.sh"]],
  ["test_tui.ts", ["bun", "--no-env-file", "--config=/dev/null", "test_tui.ts"]],
  [worktreeSuite, ["bun", "--no-env-file", "--config=/dev/null", worktreeSuite]],
  [costSuite, ["bun", "--no-env-file", "--config=/dev/null", costSuite]],
  [realSuite, ["bun", "--no-env-file", "--config=/dev/null", realSuite]],
];

function useDeveloperGit() {
  if (process.platform !== "darwin") return;
  const git = Bun.which("git", { PATH: process.env.PATH });
  if (!git || realpathSync(git) !== "/usr/bin/git") return;

  let result: ReturnType<typeof Bun.spawnSync>;
  try { result = Bun.spawnSync(["/usr/bin/xcrun", "--find", "git"]); }
  catch { return; }
  if (result.exitCode !== 0) return;
  const developerGit = result.stdout.toString().trim();
  try {
    if (!isAbsolute(developerGit) || !statSync(developerGit).isFile()) return;
    accessSync(developerGit, fsConstants.X_OK);
    if (realpathSync(developerGit) === "/usr/bin/git") return;
  } catch { return; }

  const directory = mkdtempSync(join(os.tmpdir(), "quill-check-git-"));
  const cleanup = () => rmSync(directory, { recursive: true, force: true });
  process.on("exit", cleanup);
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => { cleanup(); process.kill(process.pid, signal); });
  }
  symlinkSync(developerGit, join(directory, "git"));
  process.env.PATH = `${directory}:${process.env.PATH}`;
}

async function commandOutput(command: string[]) {
  // Bun otherwise passes its startup environment, not later process.env changes.
  const child = Bun.spawn(command, { env: process.env, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, status] = await Promise.all([
    new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
  ]);
  const signal = child.signalCode;
  return { stdout, stderr, status: signal ? -(typeof signal === "number" ? signal : constants.signals[signal]) : status };
}

async function runCommand(command: string[]): Promise<Outcome> {
  const { stdout, stderr, status } = await commandOutput(command);
  let output = stdout + stderr;
  if (status) output += `\nCommand exited with status ${status}: ${command.join(" ")}\n`;
  return { passed: status === 0, skipped: false, output };
}

async function discoverSuites() {
  const suites = new Map<string, Case[]>();
  for (const [suite, command] of suiteCommands) {
    const result = await commandOutput([...command, "--list-cases"]);
    if (result.status) throw new Error(`${suite} case discovery exited with status ${result.status}\n${result.stdout}${result.stderr}`);
    const names = result.stdout.split(/\r?\n/).filter(Boolean);
    if (!names.length) throw new Error(`${suite} discovered no test cases`);
    suites.set(suite, names.map(name => ({ suite, name, command: [...command, "--case", name] })));
  }
  return suites;
}

async function timed(run: () => Promise<Outcome>): Promise<TimedOutcome> {
  const started = performance.now();
  let outcome: Outcome;
  try { outcome = await run(); }
  catch (error) { outcome = { passed: false, skipped: false, output: error instanceof Error ? error.stack ?? String(error) : String(error) }; }
  return { started, finished: performance.now(), outcome };
}

function reportSuite(suite: string, cases: Case[], results: TimedOutcome[]) {
  const entries = cases.map((test, index) => [test.name, results[index]] as const);
  const duration = (Math.max(...entries.map(([, result]) => result.finished)) - Math.min(...entries.map(([, result]) => result.started))) / 1000;
  const passed = entries.filter(([, result]) => result.outcome.passed).length;
  const skipped = entries.filter(([, result]) => result.outcome.skipped).length;
  const failed = entries.length - passed - skipped;
  console.log(`${suite}: ${duration.toFixed(2)}s, ${passed} passed, ${skipped} skipped, ${failed} failed`);
  for (const [name, { outcome }] of entries) {
    if (!outcome.passed && !outcome.skipped) console.log(`  FAIL ${name}\n${outcome.output.trimEnd()}`);
    else if (suite === costSuite) {
      for (const line of outcome.output.split("\n")) {
        if (line.endsWith(": lower the budget")) console.log(line);
      }
    }
  }
  return failed === 0;
}

async function main() {
  const suites = await discoverSuites();
  const queue: Case[] = [];
  const lists = [...suites.values()];
  for (let index = 0; index < Math.max(...lists.map(cases => cases.length)); index++) {
    for (const cases of lists) if (cases[index]) queue.push(cases[index]);
  }

  // Start the measured long installer case before the round-robin queue.
  const longest = queue.findIndex(test => test.name === "test_install_auto_mode_cleanup_allowance");
  if (longest !== -1) queue.unshift(queue.splice(longest, 1)[0]);

  const results = new Map(queue.map(test => [test, Promise.withResolvers<TimedOutcome>()]));
  let resolveSetup!: (result: TimedOutcome) => void;
  const setup = new Promise<TimedOutcome>(resolve => { resolveSetup = resolve; });
  let next = -1;
  async function slot() {
    let worker: Worker | undefined;
    const message = (value: string | null) => new Promise<Outcome | null>((resolve, reject) => {
      worker!.onmessage = event => resolve(event.data as Outcome | null);
      worker!.onerror = event => {
        event.preventDefault();
        worker!.terminate();
        worker = undefined;
        reject(new Error(event.message));
      };
      worker!.postMessage(value);
    });
    try {
      while (true) {
        const index = next++;
        if (index === -1) { resolveSetup(await timed(() => runCommand(["./scripts/setup-deps"]))); continue; }
        const test = queue[index];
        if (!test) break;
        if (test.suite === realSuite && !(await setup).outcome.passed) continue;
        const result = await timed(async () => {
          if (test.suite !== worktreeSuite) return runCommand(test.command);
          if (!worker) {
            worker = new Worker(new URL("./check_offline_worker.ts", import.meta.url).href);
            // Workers also start with Bun's startup environment.
            worker.postMessage({ env: { ...process.env } });
          }
          return (await message(test.name))!;
        });
        results.get(test)!.resolve(result);
      }
    } finally {
      if (worker) { await message(null); worker.terminate(); }
    }
  }
  const slots = Array.from({ length: poolWidth }, () => slot());
  async function reportSuites() {
    const setupResult = await setup;
    console.log(`scripts/setup-deps: ${((setupResult.finished - setupResult.started) / 1000).toFixed(2)}s`);
    console.log(setupResult.outcome.output.trimEnd());
    let passed = setupResult.outcome.passed;
    for (const [suite, cases] of suites) {
      if (suite === realSuite && !setupResult.outcome.passed) console.log(`${suite}: blocked by scripts/setup-deps failure`);
      else {
        const outcomes = await Promise.all(cases.map(test => results.get(test)!.promise));
        if (!reportSuite(suite, cases, outcomes)) passed = false;
      }
    }
    return passed ? 0 : 1;
  }
  const [status] = await Promise.all([reportSuites(), Promise.all(slots)]);
  return status;
}

if (import.meta.main) {
  useDeveloperGit();
  const gitConfig = [
    ["gc.auto", "0"],
    ["maintenance.auto", "false"],
    ["core.fsmonitor", "false"],
    ["core.untrackedCache", "false"],
    ["receive.autogc", "false"],
  ];
  const count = Number(process.env.GIT_CONFIG_COUNT ?? 0);
  for (const [index, [key, value]] of gitConfig.entries()) {
    process.env[`GIT_CONFIG_KEY_${count + index}`] = key;
    process.env[`GIT_CONFIG_VALUE_${count + index}`] = value;
  }
  process.env.GIT_CONFIG_COUNT = String(count + gitConfig.length);
  const executables = mkdtempSync(join(os.tmpdir(), "quill-check-executables-"));
  process.env.QUILL_TEST_EXECUTABLES = executables;
  const cleanup = () => rmSync(executables, { recursive: true, force: true });
  process.on("exit", cleanup);
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => { cleanup(); process.kill(process.pid, signal); });
  }
  try { process.exitCode = await main(); }
  finally { cleanup(); }
}
