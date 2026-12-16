# Performance ledger

Every performance attempt, kept or reverted, with its numbers.

## 2026-12-16 — Token efficiency of AI generation (kept)

Effort: `docs/design/2026-12-16-token-efficiency/`. Measured live, one run per
sample, before and after; full tables in its `research/baseline.md`.

- **Isolated provider calls** (ADR 0016): Codex fixed overhead 16.4k → 5.9k
  input tokens, 4.4 → 2.8 s; Claude 3.5k → 0.9k. Codex commit 18.7k → 8.1k
  tokens, 6.0 → 4.4 s.
- **PR diff only under 24 KB** (ADR 0015): a 48 KB-diff PR 28–31k → 2.2–6.7k
  tokens with drafts of the same quality.
- **Concise message rules**: Claude PR bodies ~2.2k → ~0.75k chars.
- **Spent-quota memory** (ADR 0017): no failed call (~3 s each) while a
  provider's quota is spent.
- **Non-terminal output**: agent cost of `quill -c` 439 → 215 estimated tokens
  (`test_cost.ts` C9).

## 2026-12-16 — Claude reasoning effort low (kept)

Effort: `docs/design/2026-12-16-generation-followups/`. `effortLevel: low`
in Claude's settings: PR call thinking 659 → 0 tokens, output 938 → 277,
~4.7 → ~2.0 s. `MAX_THINKING_TOKENS=0` and `alwaysThinkingEnabled: false`
were tried and had no effect; `--effort low` alone was unreliable.
