import os, { constants } from "node:os";

/** Run the offline test cases from the repository root on one shared pool. */

type Outcome = { passed: boolean; skipped: boolean; output: string };
type TimedOutcome = { started: number; finished: number; outcome: Outcome };
type Case = { suite: string; name: string; command: string[] };

// Follow the original Python runner's CPU-based pool width.
const poolWidth = os.cpus().length || 1;
const realSuite = "test_tui_real.ts";
const worktreeSuite = "test_worktree.ts";
const suiteCommands: [string, string[]][] = [
  ["test_quill.sh", ["zsh", "test_quill.sh"]],
  ["test_large_context.ts", ["bun", "--no-env-file", "--config=/dev/null", "test_large_context.ts"]],
  ["test_release.sh", ["zsh", "test_release.sh"]],
  ["test_tui.ts", ["bun", "--no-env-file", "--config=/dev/null", "test_tui.ts"]],
  [worktreeSuite, ["bun", "--no-env-file", "--config=/dev/null", worktreeSuite]],
  [realSuite, ["bun", "--no-env-file", "--config=/dev/null", realSuite]],
];

async function commandOutput(command: string[]) {
  const process = Bun.spawn(command, { stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, status] = await Promise.all([
    new Response(process.stdout).text(), new Response(process.stderr).text(), process.exited,
  ]);
  const signal = process.signalCode;
  return { stdout, stderr, status: signal ? -(typeof signal === "number" ? signal : constants.signals[signal]) : status };
}

async function runCommand(command: string[]): Promise<Outcome> {
  const { stdout, stderr, status } = await commandOutput(command);
  let output = stdout + stderr;
  if (status) output += `\nCommand exited with status ${status}: ${command.join(" ")}\n`;
  return { passed: status === 0, skipped: false, output };
}

async function discoverSuites(quick: boolean) {
  const suites = new Map<string, Case[]>();
  for (const [suite, command] of suiteCommands) {
    if (quick && (suite === worktreeSuite || suite === realSuite)) continue;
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
  }
  return failed === 0;
}

async function main(quick: boolean) {
  const suites = await discoverSuites(quick);
  const queue: Case[] = [];
  const lists = [...suites.values()];
  for (let index = 0; index < Math.max(...lists.map(cases => cases.length)); index++) {
    for (const cases of lists) if (cases[index]) queue.push(cases[index]);
  }

  const results = new Map(queue.map(test => [test, Promise.withResolvers<TimedOutcome>()]));
  let resolveSetup!: (result: TimedOutcome) => void;
  const setup = new Promise<TimedOutcome>(resolve => { resolveSetup = resolve; });
  let next = quick ? 0 : -1;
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
          worker ??= new Worker(new URL("./check_offline_worker.ts", import.meta.url).href);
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
    const setupResult = quick ? undefined : await setup;
    if (setupResult) {
      console.log(`scripts/setup-deps: ${((setupResult.finished - setupResult.started) / 1000).toFixed(2)}s`);
      console.log(setupResult.outcome.output.trimEnd());
    }
    let passed = setupResult?.outcome.passed ?? true;
    for (const [suite, cases] of suites) {
      if (suite === realSuite && setupResult && !setupResult.outcome.passed) console.log(`${suite}: blocked by scripts/setup-deps failure`);
      else {
        const outcomes = await Promise.all(cases.map(test => results.get(test)!.promise));
        if (!reportSuite(suite, cases, outcomes)) passed = false;
      }
    }
    if (quick && passed) console.log("Quick subset checks passed.");
    return passed ? 0 : 1;
  }
  const [status] = await Promise.all([reportSuites(), Promise.all(slots)]);
  return status;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length > 0 && !(args.length === 1 && args[0] === "--quick")) {
    console.error("Usage: bun scripts/check_offline.ts [--quick]");
    process.exitCode = 1;
  } else process.exitCode = await main(args.length === 1);
}
