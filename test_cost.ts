import assert from "node:assert/strict";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { budgetMessages, execute, measureRoute, runScenario, scenarios } from "./scripts/cost";
import { readGhFixture } from "./scripts/cost-gh";
import { formatReport } from "./scripts/measure.ts";
import budgets from "./test_fixtures/cost/budget.json";
import { copyFixtureExecutable, writeFixtureExecutable } from "./test_fixtures/executable";

function fakeMeasureGh(args: string[]) {
  const visibility = process.env.MEASURE_TEST_VISIBILITY;
  const { repository } = readGhFixture("C1");
  if (args[0] === "repo" && args[1] === "view") {
    const fields = args[args.indexOf("--json") + 1].split(",");
    const values = { nameWithOwner: repository, visibility };
    const jq = args.indexOf("--jq");
    console.log(jq < 0
      ? JSON.stringify(Object.fromEntries(fields.map(field => [field, values[field as keyof typeof values]])))
      : values[args[jq + 1].slice(1) as keyof typeof values]);
    return;
  }
  assert.equal(visibility, "PUBLIC", "private --record must stop before issue lookups");
  const { quill, baseline } = readGhFixture("C2");
  const reply = [...quill, ...baseline].find(call => JSON.stringify(call.args) === JSON.stringify(args));
  assert(reply, `Unexpected gh call: ${args.join(" ")}`);
  process.stdout.write(reply.stdout);
  process.stderr.write(reply.stderr);
  process.exitCode = reply.status;
}

function fakeMeasureClaude() {
  const text = readFileSync(0, "utf8");
  const log = process.env.MEASURE_TEST_USAGE!;
  const kind = text ? "text" : "empty";
  const priorCalls = readFileSync(log, "utf8").split("\n").filter(call => call === kind).length;
  appendFileSync(log, kind + "\n");
  const mode = process.env.MEASURE_TEST_COUNTS;
  const lowText = mode === "always-negative" || (mode === "one-negative" && priorCalls === 0);
  const emptySamples = [[9, 1, 3], [5, 2, 3], [1, 9, 5]];
  const counts = mode === "high-empty"
    ? (text ? [4, 5, 7] : emptySamples[priorCalls])
    : [text ? (lowText ? 4 : 7) : 5, 2, 3];
  const [input_tokens, cache_creation_input_tokens, cache_read_input_tokens] = counts;
  console.log(JSON.stringify({ usage: { input_tokens, cache_creation_input_tokens, cache_read_input_tokens } }));
}

function measureWithFakes(args: string[], visibility = "PUBLIC", counts = "") {
  const root = mkdtempSync(join(tmpdir(), "quill-measure-test-"));
  try {
    const bin = join(root, "bin");
    const scripts = join(root, "scripts");
    const fixtures = join(root, "test_fixtures", "cost");
    mkdirSync(bin);
    cpSync(join(import.meta.dir, "scripts"), scripts, { recursive: true });
    copyFixtureExecutable(join(import.meta.dir, "quill"), join(root, "quill"));
    copyFixtureExecutable(join(import.meta.dir, "scripts/measure"), join(scripts, "measure"));
    for (const name of ["test_tui_fixtures.ts", "quill.config"]) {
      cpSync(join(import.meta.dir, name), join(root, name));
    }
    cpSync(join(import.meta.dir, "test_fixtures", "cost"), fixtures, { recursive: true });
    cpSync(join(import.meta.dir, "test_fixtures/executable.ts"), join(root, "test_fixtures/executable.ts"));
    for (const id of ["C1", "C2"]) rmSync(join(fixtures, `${id}.json`));
    const snapshot = () => Object.fromEntries(readdirSync(fixtures).sort().map(name => [
      name, readFileSync(join(fixtures, name), "utf8"),
    ]));
    for (const command of ["gh", "claude"]) {
      writeFixtureExecutable(join(bin, command),
        '#!/bin/sh\nexec bun --no-env-file --config=/dev/null "$MEASURE_TEST_SCRIPT" "--fake-measure-' + command + '" "$@"\n');
    }
    const usage = join(root, "usage");
    writeFileSync(usage, "");
    const env = {
      ...process.env, PATH: `${bin}:${process.env.PATH}`,
      MEASURE_TEST_SCRIPT: import.meta.path, MEASURE_TEST_USAGE: usage,
      MEASURE_TEST_VISIBILITY: visibility, MEASURE_TEST_COUNTS: counts,
    };
    execute(["git", "init", "-q", "-b", "main"], root, env);
    const before = snapshot();
    const result = Bun.spawnSync([join(scripts, "measure"), "--issue", String(readGhFixture("C1").issue), ...args], { cwd: root, env });
    const after = snapshot();
    return {
      status: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString(),
      calls: readFileSync(usage, "utf8").trim().split("\n").filter(Boolean),
      changed: Object.keys({ ...before, ...after }).filter(name => before[name] !== after[name]),
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const cases = {
  "C9 and C10 cost the same at one- and two-digit hours"() {
    const original = process.env.TZ;
    const costsAt = (hour: number) => {
      // Etc/GMT+N is N hours west of UTC. Both widths survive an hour rollover.
      const west = (new Date().getUTCHours() - hour + 12) % 12;
      process.env.TZ = west ? `Etc/GMT+${west}` : "UTC";
      return ["C9", "C10"].map(id => {
        const scenario = scenarios.find(candidate => candidate.id === id)!;
        const { quill, baseline } = runScenario(scenario);
        return { id, quill: measureRoute(quill), baseline: measureRoute(baseline) };
      });
    };
    try {
      assert.deepEqual(costsAt(11), costsAt(8));
    } finally {
      if (original === undefined) delete process.env.TZ;
      else process.env.TZ = original;
    }
  },
  "--exact uses the lowest of three empty totals"() {
    const { status, stdout, stderr, calls } = measureWithFakes(["--exact"], "PUBLIC", "high-empty");
    assert.equal(status, 0, stderr);
    assert.match(stdout, /--exact \(haiku\), observed [\d.]+ bytes\/token/);
    assert.match(stdout, /^C1\s+Read a two-level issue tree\s+1 \/ 62\s+/m);
    assert.deepEqual(calls.slice(0, 4), ["empty", "empty", "empty", "text"]);
  },
  "--exact retries a negative delta and succeeds"() {
    const { status, stderr } = measureWithFakes(["--exact"], "PUBLIC", "one-negative");
    assert.equal(status, 0, stderr);
  },
  "--exact fails after three negative deltas"() {
    const { status, stderr, calls } = measureWithFakes(["--exact"], "PUBLIC", "always-negative");
    assert.equal(status, 1);
    assert.equal(stderr, "Claude Code reported fewer input tokens than for empty text\n");
    assert.deepEqual(calls.filter(call => call === "text"), ["text", "text", "text"]);
  },
  "--record refuses a private repository before writing fixtures"() {
    const { status, stdout, stderr, changed } = measureWithFakes(["--record"], "PRIVATE");
    assert.equal(status, 1);
    assert.equal(stdout, "");
    assert.equal(stderr, "Record blocked: example/project is private; fixtures would publish its issues.\n");
    assert.deepEqual(changed, []);
  },
  "--record writes only C1 and C2 fixtures for a public repository"() {
    const { status, stdout, stderr, changed } = measureWithFakes(["--record"]);
    assert.equal(status, 0, stderr);
    assert.deepEqual(changed, ["C1.json", "C2.json"]);
    assert.deepEqual(stdout.split("\n").filter(line => line.startsWith("Wrote ")).map(line => line.split("/").at(-1)),
      ["C1.json", "C2.json"]);
  },
  "two-call route includes overhead and both streams"() {
    assert.equal(measureRoute({
      calls: [
        { command: "git status", stdout: "OK", stderr: "" },
        { command: "git diff", stdout: "", stderr: "warn" },
      ],
    }), 111);
  },
  "lowered budget fails with the regression message"() {
    assert.deepEqual(budgetMessages("C5", 101, 120, { quill: 100, baseline: 120 }), {
      failures: ["C5 costs 101 tokens, budget 100"], notes: [],
    });
  },
  "equal baseline fails without a tracked loss"() {
    assert.deepEqual(budgetMessages("C5", 120, 120, { quill: 120, baseline: 120 }), {
      failures: ["C5 costs 120 tokens, baseline 120: not cheaper"], notes: [],
    });
  },
  "lower cost prints a ratchet message"() {
    assert.deepEqual(budgetMessages("C5", 99, 120, { quill: 100, baseline: 120 }), {
      failures: [], notes: ["C5 now 99 tokens, budget 100: lower the budget"],
    });
  },
  "provider tokens are shown separately from agent totals"() {
    const call = { command: "abcd", stdout: "éé", stderr: "" };
    const baseline = { calls: [call], written: "abcd" };
    const rows = ["C8", "C9", "C10"].map(id => ({
      id, job: "Job", baseline,
      quill: { calls: [call], providerTokens: id === "C8" ? undefined : 2600 },
    }));
    assert.equal(measureRoute(rows[1].quill), 54);
    assert.equal(measureRoute(baseline), 56);
    const [, worktree, commit, pr, estimates] = formatReport(rows).split("\n");
    assert.match(worktree, /^C8\s+Job\s+1 \/ 54\s+1 \/ 56\s+0.96\s+-$/);
    assert.match(commit, /^C9\s+Job\s+1 \/ 54\s+1 \/ 56\s+0.96\s+2600$/);
    assert.match(pr, /^C10\s+Job\s+1 \/ 54\s+1 \/ 56\s+0.96\s+2600$/);
    assert.equal(estimates, "estimated UTF-8 bytes ÷ BYTES_PER_TOKEN (2.2); estimated PER_CALL_TOKENS = 50; estimated provider tokens from fake prompt and response bytes ÷ BYTES_PER_TOKEN (2.2).");
  },
  ...Object.fromEntries(scenarios.map(scenario => [scenario.id, () => {
    const { quill, baseline, ghCalls } = runScenario(scenario);
    if (scenario.gh) console.log(`${scenario.id} replayed ${ghCalls.baseline} baseline gh calls`);
    if (scenario.providerDraft) {
      assert((quill.providerTokens ?? 0) > 0, `${scenario.id} needs fake provider usage`);
      assert(baseline.written, `${scenario.id} needs authored text`);
      console.log(`${scenario.id} estimated ${quill.providerTokens} provider tokens separately`);
    }
    const q = measureRoute(quill);
    const b = measureRoute(baseline);
    const budget = budgets[scenario.id as keyof typeof budgets];
    assert(budget, `${scenario.id} needs a budget (quill ${q}, baseline ${b})`);
    const { failures, notes } = budgetMessages(scenario.id, q, b, budget);
    for (const note of notes) console.log(note);
    assert.equal(failures.join("\n"), "");
  }])),
};

const args = process.argv.slice(2);
if (args[0] === "--fake-measure-gh") {
  fakeMeasureGh(args.slice(1));
} else if (args[0] === "--fake-measure-claude") {
  fakeMeasureClaude();
} else if (args.length === 1 && args[0] === "--list-cases") {
  console.log(Object.keys(cases).join("\n"));
} else {
  const names = args.length === 0 ? Object.keys(cases) : args[0] === "--case" && args.length === 2 ? [args[1]] : [];
  assert(names.length && names.every(name => Object.hasOwn(cases, name)), "Usage: test_cost.ts [--list-cases | --case NAME]");
  for (const name of names) {
    try {
      cases[name as keyof typeof cases]();
      console.log(`PASS ${name}`);
    } catch (error) {
      console.error(`FAIL ${name}: ${error instanceof Error ? error.message : error}`);
      process.exitCode = 1;
    }
  }
}
