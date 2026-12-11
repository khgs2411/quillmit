import { resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  BYTES_PER_TOKEN, PER_CALL_TOKENS, estimateTokens, execute, measureRoute, routeTexts,
  runScenario, scenarios, writeGhRecording, type Route,
} from "./cost";

const usage = "Usage: scripts/measure [--repo <path>] [--issue <n>] [--record] [--exact [--model <m>]]";
const defaultModel = "haiku";
const emptySamples = 3;
const maxTextAttempts = 3;

function inputUsage(text: string, model: string, cwd: string) {
  const { stdout } = execute([
    "claude", "-p", "--output-format", "json", "--model", model,
    "--no-session-persistence", "--setting-sources", "", "--strict-mcp-config", "--tools", "",
    "--", "Reply with OK.",
  ], cwd, process.env, text);
  const result = JSON.parse(stdout);
  const usage = result.usage;
  const counts = [usage?.input_tokens, usage?.cache_creation_input_tokens, usage?.cache_read_input_tokens];
  if (result.is_error || counts.some(count => !Number.isSafeInteger(count) || count < 0)) {
    throw new Error("Claude Code returned invalid input-token usage");
  }
  return counts.reduce((total, count) => total + count, 0);
}

function exactCounter(model: string, cwd: string) {
  const empty = Math.min(...Array.from({ length: emptySamples }, () => inputUsage("", model, cwd)));
  const counted = new Map([["", 0]]);
  return (value: string) => {
    const cached = counted.get(value);
    if (cached !== undefined) return cached;
    for (let attempt = 0; attempt < maxTextAttempts; attempt++) {
      const count = inputUsage(value, model, cwd) - empty;
      if (count >= 0) {
        counted.set(value, count);
        return count;
      }
    }
    throw new Error("Claude Code reported fewer input tokens than for empty text");
  };
}

export function formatReport(
  rows: { id: string; job: string; quill: Route; baseline: Route }[],
  count = estimateTokens,
  model?: string,
) {
  const cells = [["id", "job", "quill calls/tokens", "baseline calls/tokens", "ratio", "provider tokens"]];
  let bytes = 0;
  let textTokens = 0;
  for (const { id, job, quill, baseline } of rows) {
    const q = measureRoute(quill, count);
    const b = measureRoute(baseline, count);
    cells.push([id, job, `${quill.calls.length} / ${q}`, `${baseline.calls.length} / ${b}`, (q / b).toFixed(2),
      quill.providerTokens?.toString() ?? "-"]);
    if (model) {
      for (const text of [...routeTexts(quill), ...routeTexts(baseline)]) {
        bytes += Buffer.byteLength(text, "utf8");
        textTokens += count(text);
      }
    }
  }
  const widths = cells[0].map((_, index) => Math.max(...cells.map(row => row[index].length)));
  const table = cells.map(row => row.map((cell, index) => cell.padEnd(widths[index])).join("   ").trimEnd());
  const textRule = model
    ? `--exact (${model}), observed ${textTokens ? (bytes / textTokens).toFixed(2) : "unavailable"} bytes/token`
    : `estimated UTF-8 bytes ÷ BYTES_PER_TOKEN (${BYTES_PER_TOKEN})`;
  const providerRule = rows.some(row => row.quill.providerTokens !== undefined)
    ? `; estimated provider tokens from fake prompt and response bytes ÷ BYTES_PER_TOKEN (${BYTES_PER_TOKEN})`
    : "";
  return [...table, `${textRule}; estimated PER_CALL_TOKENS = ${PER_CALL_TOKENS}${providerRule}.`].join("\n");
}

function main() {
  const { values } = parseArgs({
    options: {
      repo: { type: "string" },
      issue: { type: "string" },
      record: { type: "boolean" },
      exact: { type: "boolean" },
      model: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) { console.log(usage); return; }
  if (values.model !== undefined && (!values.exact || !values.model.trim())) {
    throw new Error("--model requires --exact and a model name");
  }
  const repo = resolve(values.repo ?? process.cwd());
  const gh = Bun.which("gh");
  if (!gh) throw new Error("scripts/measure needs the GitHub CLI (gh)");
  const env = { ...process.env, GH_REPO: undefined, GH_PROMPT_DISABLED: "1" };
  const fields = values.record ? "nameWithOwner,visibility" : "nameWithOwner";
  const { nameWithOwner: repository, visibility } = JSON.parse(
    execute(["gh", "repo", "view", "--json", fields], repo, env).stdout,
  );
  if (values.record && visibility !== "PUBLIC") {
    throw new Error(`Record blocked: ${repository} is private; fixtures would publish its issues.`);
  }
  // When no root is selected, use the repository's most recent open issue.
  const issueArg = values.issue ?? execute(["gh", "issue", "list", "--state", "open", "--limit", "1", "--json", "number", "--jq", ".[0].number"], repo, env).stdout.trim();
  const issue = Number(issueArg);
  if (!/^[1-9][0-9]*$/.test(issueArg) || issue > 2_147_483_647) {
    throw new Error("--issue must name a positive GitHub issue number (required if the repository has no open issues)");
  }
  const rows = scenarios.map(scenario => ({ ...scenario, ...runScenario(scenario, { repo, repository, issue, gh }) }));
  const model = values.exact ? values.model ?? defaultModel : undefined;
  console.log(formatReport(rows, model ? exactCounter(model, repo) : estimateTokens, model));
  if (values.record) {
    for (const row of rows) if (row.recording) console.log(`Wrote ${writeGhRecording(row.id, row.recording)}`);
  }
}

if (import.meta.main) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
