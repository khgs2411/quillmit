# Spec: Token efficiency — V1

Status: approved (Liad, 2026-12-16)

## Objective

Liad asked on 2026-12-16 for quill to spend substantially fewer tokens and less
time per AI operation, and for its commit and PR messages to be more concise.
The [baseline](research/baseline.md) shows where the cost is:

- **Provider overhead, not quill's prompt, dominates.** A Codex call carries
  ~16.4k tokens of its own system prompt, tool schemas and user config: 88% of
  a commit's input. Claude Code adds ~3.5k.
- **PR diffs are the one large payload quill sends.** A 48 KB diff costs ~25k
  tokens, while the commit-message digest of ADR 0002 produced an equally good
  draft for ~5k.
- **Claude's PR bodies are about three times Codex's** (~2.2k chars vs ~700).
- **A spent quota is paid for on every call.** With Gemini's quota exhausted, every
  call fails at Gemini first, then falls back.

This effort cuts the provider overhead, sends PR diffs only when they are
small, tightens the message format, and skips a provider whose quota is known
to be spent. The agent-side measure from
[the command token cost effort](../2026-12-11-command-token-cost/SPEC.md)
keeps guarding the commands agents call. Two small agent-side trims ride
along.

**Users.** Everyone running `quill -c`, `quill -f`, `quill --prepare` and
`quill pr`, human or agent.

### Assumptions (correct any before approval)

1. **Codex is isolated without copying credentials.** quill runs Codex from an
   empty scratch dir with `--skip-git-repo-check`, `--ignore-user-config`, a
   one-line `model_instructions_file`, project docs, environment context,
   permission instructions and web search off, and every optional feature and
   the shell tool disabled. It never copies `auth.json` into a temporary
   `CODEX_HOME`: that writes a secret to disk on every call. The probe did not measure
   `--ignore-user-config`, so the first ticket measures it. If
   `~/.codex/AGENTS.md` still loads (~1.4k tokens), we accept that.
2. **Claude replaces its default system prompt** with the same one-line
   instruction via `--system-prompt`, on top of today's isolation flags.
3. **Provider isolation is the default, not an option.** Quill's prompts carry
   everything the model needs inline and tell it not to touch the repo, so no
   caller needs tools, repo docs or user config in the provider call.
4. **The minimum Codex version is the one measured, 0.177.4.** These `-c` keys and
   `--disable` names are not stable across versions. quill names the minimum
   in `docs/configuration.md`; it does not probe versions at runtime.

## Changes

### C1 Isolated provider calls

Recorded in [ADR 0016](../../adr/0016-provider-calls-run-isolated.md).


- Codex runs as in Assumption 1. Its stderr warning about approvals is not a
  failure; `-c approval_policy="never"` is added if it silences it.
- Claude gains `--system-prompt "<one line>"` (Assumption 2).
- Gemini already runs isolated (`scripts/run-provider.ts`) and is unchanged.
- One instruction line for all providers lives in one place in `quill`.

### C2 PRs send their diff only when it is small

A PR whose `base...HEAD` diff exceeds **`PR_DIFF_MAX_BYTES` (default 24000,
~14k tokens)** is drafted from its commit messages and diffstat, the ADR 0002
digest. A diff at or under the limit is sent whole, as today. The existing
`*_MAX_PROMPT_BYTES` budgets still apply on top. `PR_DIFF_MAX_BYTES=0` always
uses the digest. Recorded in [ADR 0015](../../adr/0015-prs-send-their-diff-only-when-it-is-small.md), which amends ADR 0002.

### C3 Concise messages

- **Commit**: a title, then a body of at most 2 lines, each under 100 chars.
  When the title says it all, there is no body. The title rules and examples
  stay, trimmed to the lines that change model behaviour.
- **PR**: a title, then at most 5 bullets in the body, no headings, each bullet
  one sentence, unless `--prompt` asks for more. The body is about intent and
  behaviour, never a file list.
- The commit prompt sends either `--name-status` or `--stat`, not both.

### C4 Collapse generated files in diffs

`scripts/filter-diff.ts`, which already replaces data-URL payloads, also
collapses the hunks of lockfiles (`*.lock`, `package-lock.json`,
`pnpm-lock.yaml`, `bun.lock`, `Cargo.lock`, `go.sum`) and minified files
(`*.min.js`, `*.min.css`) to one line naming the file and its added and
removed line counts.

### C5 Skip a provider whose quota is spent

When a provider fails with a confirmed usage limit that carries a reset time
(today Gemini's `Resets in …`), quill records the provider and the reset time
under `~/.cache/quill/`. Until then, a call that would start with that
provider goes straight to `FALLBACK_PROVIDER` and prints one line saying so.
Without a fallback, it fails at once with the recorded reset time. A run that
succeeds on the provider clears the record.

### C6 Agent-side trims

- In a non-terminal run, progress lines lose their `[dd/mm/yyyy hh:mm:ss AM]:`
  prefix.
- `quill -c` in a non-terminal run does not echo the generated message: git's
  commit summary already prints its title. `--prepare` still prints the
  message, because reviewing it is the point. A terminal run is unchanged.

## Commands

Standing commands are in [AGENTS.md](../../../AGENTS.md) and
[docs/development.md](../../development.md). New: the config key
`PR_DIFF_MAX_BYTES`. No new flags.

## Project structure

Changes stay in `quill` (provider invocation, prompts, digest threshold, quota
record, output), `scripts/filter-diff.ts` (C4), `test_large_context.ts`,
`test_quill.sh` and `test_cost.ts`/`test_fixtures/cost/budget.json`.
Documentation: `docs/configuration.md` (isolation, minimum Codex version,
`PR_DIFF_MAX_BYTES`, quota record), `docs/usage.md` (message format,
non-terminal output), `QUILLMIT.md` only if an agent-visible line changes, and
the new ADR.

## Code style and boundaries

[CONSTRAINTS.md](../../../CONSTRAINTS.md) is the definition of done and is not
weakened. Every changed output line and the new config key are documented
(Hyrum's law row).

## Testing strategy

| Seam | Catches | Misses |
| --- | --- | --- |
| S1 `test_large_context.ts` fake `codex`/`claude` record argv and cwd | the isolation flags are passed, the cwd is a scratch dir outside the repo, no `auth.json` is written anywhere | whether the real Codex version honours the flags |
| S2 fake provider, PR diffs of 23,999 and 24,001 bytes | the digest threshold and `PR_DIFF_MAX_BYTES=0` | draft quality |
| S3 `filter-diff.ts` unit cases | lockfile and minified collapse, other files untouched | new lockfile names |
| S4 fake provider prints a usage limit with a reset time, then a second run | the second run makes no call to that provider, uses the fallback, and a success clears the record | real provider error wording drift |
| S5 `test_cost.ts` C9 | non-terminal `quill -c` output shrinks; budget lowered to the new number | — |
| S6 prompt snapshot | commit and PR output requirements carry the new limits | whether models obey them |
| S7 live re-run of the [baseline](research/baseline.md) harness (Liad's call, a handful of model calls) | the success numbers below on real providers | variance (one run each) |

`./scripts/check --live` is Liad's to run, not the lead's or a worker's.

## Success criteria

Measured by S7 on the baseline samples, against the baseline:

- Codex COMMIT input **≤ 8k tokens** (from 18.7k), provider call **≤ 4 s**
  (from 6.0).
- Claude COMMIT input **≤ 5.5k** (from 7.2k).
- PR-small (48 KB diff) input **≤ 8k** on either provider (from ~28–30k).
- Commit messages: body at most 2 lines. PR bodies **≤ 900 chars** on both
  providers (Claude from ~2.2k).
- A spent-quota provider costs no call within its reset window (S4).
- `./scripts/check` passes; offline gate stays under 30 s.

## Boundaries

- **Always:** keep quill's prompt self-contained, since the provider has no
  tools or repo access after C1.
- **Ask first (Liad):** any change to
  `DEFAULT_PROVIDER` or `FALLBACK_PROVIDER` defaults; the S7 live run.
- **Never:** copy `auth.json` or other credentials; read or copy
  `~/.codex/config.toml` (it holds tokens).

## Out of scope (deferred)

- Switching the default provider to Claude Haiku (2.5× faster commits in the
  baseline): a product choice. Raise it after C1 narrows the gap.
- Fewer diff context lines (`-U1`): quality risk, unmeasured.
- Truncating `quill issue tree --bodies` (~4k tokens): bodies are what the
  flag is for.
- Output token caps: neither CLI exposes one cleanly; C3's format does the
  work.

## Settled questions

1. The PR diff limit stays at 24 KB rather than always using the digest: a
   one-commit branch still deserves its diff (Liad, 2026-12-16).
2. Dropping the commit message echo for agents is safe: git's commit summary
   carries the title (Liad, 2026-12-16).
