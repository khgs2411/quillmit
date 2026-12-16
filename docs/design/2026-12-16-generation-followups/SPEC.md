# Spec Delta: Claude reasoning effort and commit body bounds

Status: approved (Liad, 2026-12-16)

Changes the shipped [token efficiency spec](../2026-12-16-token-efficiency/SPEC.md),
C3, and closes issues #106 and #107.

## Objective

Two leftovers from the token efficiency re-measure:

- **#107.** Claude Haiku spends most of its PR output on thinking (659 of 938
  tokens, 4.7 s). Liad's call: run it at low reasoning, like Codex.
- **#106.** The commit rule "a body of at most 2 lines, each under 100
  characters" is obeyed as a line count, not a width: Claude writes one line of
  ~170–290 characters.

## Current behaviour

- Claude gets no effort setting. `--reasoning` is refused for Claude, and
  `--which` prints that its CLI manages reasoning.
- The commit prompt asks for a body of at most 2 lines under 100 characters,
  and the model's text is committed as written.

## New behaviour

### D1 Claude reasoning effort

- New config key `CLAUDE_REASONING_EFFORT`, default `low`, values `low`,
  `medium`, `high`, `xhigh`, `max` (what `claude --effort` accepts).
- Quill passes it as `--settings '{"effortLevel":"<value>"}'`, merged into the
  same JSON as `fastMode` when `CLAUDE_FAST=true`. A live probe on
  2026-12-16 found this setting gave 0 thinking tokens in both runs, while
  `--effort low` alone gave 358 once, and neither `MAX_THINKING_TOKENS=0` nor
  `alwaysThinkingEnabled: false` stopped thinking
  (`/Users/liadgoren/.claude/jobs/10398d4b/tmp/followups/`, summarised here).
- `quill --claude --reasoning <value>` sets it, validated against the list;
  `quill --claude --model default` restores `low` as it does for Codex.
  `--which` prints Claude's reasoning. Gemini is unchanged.
- An invalid `CLAUDE_REASONING_EFFORT` in a config is refused at execution,
  before any provider call (added in the build).

### D2 Commit prompt bounds in words

The commit rule line becomes: "Use a clear title of at most 72 characters. Add
a blank line and a body of one or two sentences, at most 30 words in total,
only if the title needs more context." The PR rules are unchanged.

### D3 Quill wraps the commit body

Before committing or writing the `--prepare` file, quill wraps each body line
of a generated commit message at 72 characters on word boundaries. The title
is never wrapped, a word longer than 72 characters (a URL, a path) stays whole
on its own line, and blank lines are kept. PR text is not wrapped.

## Success criteria

- A Claude PR call at the default settings reports 0 thinking tokens (Liad's
  live check, or the lead's with his approval).
- Every generated commit body line is at most 72 characters unless it is a
  single unbreakable word.
- `./scripts/check` passes.

## Testing strategy

| Seam | Catches | Misses |
| --- | --- | --- |
| S1 fake `claude` records argv (`test_large_context.ts`) | `effortLevel` in `--settings`, merged with `fastMode`; default `low`; config value passed through | whether Claude honours it |
| S2 settings commands (`test_quill.sh`) | `--claude --reasoning` sets and validates the key, `--model default` restores `low`, `--which` prints it, Gemini still refuses | — |
| S3 fake provider returns a long one-line body | the committed message and the `--prepare` file are wrapped at 72; the title and an unbreakable word are not | — |
| S4 prompt capture | the commit prompt carries the D2 line | model obedience |

## Boundaries

Inherits the token efficiency spec's boundaries and
[CONSTRAINTS.md](../../../CONSTRAINTS.md). Every new key, flag value and
output line is documented in `docs/configuration.md` and `docs/usage.md`.

## Result

Live Claude PR call on 2026-12-16 with the built flags: 0 thinking tokens,
277 output tokens (was 659 thinking of 938).
