# PRs send their diff only when it is small

Status: amends [ADR 0002](0002-large-prs-draft-from-commit-messages.md): a PR that fits the prompt budget is no longer sent whole when its diff exceeds `PR_DIFF_MAX_BYTES`.

`quill pr` sends the `base...HEAD` diff only when it is at most `PR_DIFF_MAX_BYTES` (default 24000, about 14k tokens). Above that it drafts from the commit messages and diffstat, the ADR 0002 digest, and `PR_DIFF_MAX_BYTES=0` always does. The live baseline on 2026-12-16 showed a 48 KB diff costing about 25k input tokens, while the digest of a 316 KB branch produced an equally usable draft for about 5k: the commit messages quill already wrote carry the intent a PR description needs (Liad, 2026-12-16).

## Considered Options

- **Keep the 160 KB budget as the only switch.** Rejected: every PR between 24 and 160 KB pays several times the digest's cost for no better draft.
- **Always draft from commit messages.** Rejected: a branch of one sloppy commit still deserves its diff, and small diffs are cheap.

## Consequences

- A mid-size PR's draft is only as good as its commit history, as ADR 0002 already says for large ones.
- The per-provider `*_MAX_PROMPT_BYTES` budgets still apply on top.
