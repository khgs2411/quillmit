# Gemini runs on Antigravity CLI, and a spent usage limit switches provider once

Status: accepted (2026-12-14). Amended by [ADR 0017](0017-a-spent-usage-limit-is-remembered-until-its-reset.md): a recorded reset skips the provider before any call.

Gemini CLI stopped serving personal Google logins on 2026-06-18, and Antigravity CLI (`agy`) replaced it. `--gemini` keeps its name and its `GEMINI_*` keys, and now runs `agy`. The default model for both Gemini keys is `gemini-4-hydrogen-low`: it is the cheapest model a personal plan reaches, and `agy models` lists only Gemini 4 Hydrogen on Free and AI Plus.

- **`agy` runs a minimal agent from a scratch directory.** Quota is spent "proportionally to the cost of the tokens" (`agy usage --json`). The default agent sends about 12k tokens of system prompt and tool definitions with every call. It also loads `AGENTS.md`, `GEMINI.md` and `.agents/` rules from the working directory up to the repository root. A `commit-writer` agent with no tools and no default components, run from a fresh `/tmp` directory, cut a one-line prompt from 12,224 input tokens to 431, and its quota cost from about 0.76% of the weekly pool to about 0.22% (measured 2026-12-14).
- **Tools are denied as well.** `permissions.deny: ["*"]` with `toolPermission: strict` stops `agy` from running commands or writing files even if the agent definition is ignored.
- **The prompt goes in on stdin as stream-json.** `agy -p` ignores plain stdin. Putting a 160 KB prompt in an argument breaks Linux's 128 KB limit on a single argument.
- **A spent usage limit switches provider once.** After the provider's own model fallback, a usage-limit failure reruns the same prompt on `FALLBACK_PROVIDER` (default `codex`) and prints `<provider> usage limit reached; switching to <fallback>`. Gemini's error text for an exhausted quota is unknown, so after a failure quill confirms with `agy usage --json`, which spends nothing and has a 15-second limit. The switch is skipped when the fallback CLI is not installed, and it never chains.

## Considered Options

- **A Gemini API provider calling Flash-Lite directly.** Rejected for now. It costs about $0.0005 a commit on the paid tier with no subscription quota, but it needs an API key and a new HTTP provider. The free tier uses prompts to improve Google products, so private diffs rule it out.
- **A new `--antigravity` provider beside `--gemini`.** Rejected: Gemini CLI no longer serves personal logins, so a second name would keep a dead path alive.
- **Checking quota before every run.** Rejected: it adds a call to every generation to catch a case that ends the week once.

## Consequences

- A personal plan's weekly Hydrogen pool covers roughly a few hundred commits. Large diffs and PRs spend more, and the switch to Codex covers the rest of the week.
- `agy` flags have changed between releases (`-p` swallows the next flag unless written `-p=""`). An `agy` upgrade can break `--gemini`, and only `./scripts/check --live` would catch it.
