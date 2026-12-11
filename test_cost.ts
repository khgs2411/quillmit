import assert from "node:assert/strict";
import { budgetMessages, estimateTokens, measureRoute, runScenario, scenarios } from "./scripts/cost";
import { formatReport } from "./scripts/measure.ts";
import budgets from "./test_fixtures/cost/budget.json";

const cases = {
  "UTF-8 estimate"() {
    assert.equal(estimateTokens("é🙂ab"), 2);
  },
  "two-call route includes overhead and both streams"() {
    assert.equal(measureRoute({
      calls: [
        { command: "git status", stdout: "OK", stderr: "" },
        { command: "git diff", stdout: "", stderr: "warn" },
      ],
    }), 106);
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
    assert.equal(measureRoute(rows[1].quill), 52);
    assert.equal(measureRoute(baseline), 53);
    const [, worktree, commit, pr] = formatReport(rows).split("\n");
    assert.match(worktree, /^C8\s+Job\s+1 \/ 52\s+1 \/ 53\s+0.98\s+-$/);
    assert.match(commit, /^C9\s+Job\s+1 \/ 52\s+1 \/ 53\s+0.98\s+2600$/);
    assert.match(pr, /^C10\s+Job\s+1 \/ 52\s+1 \/ 53\s+0.98\s+2600$/);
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
if (args.length === 1 && args[0] === "--list-cases") {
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
