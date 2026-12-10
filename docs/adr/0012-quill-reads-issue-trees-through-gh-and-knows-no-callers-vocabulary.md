# Quill reads issue trees through gh and knows no caller's vocabulary

Status: amends [ADR 0009](0009-commits-are-pre-approved-and-land-is-not.md): the allowance adds rules for `quill issue tree`.

Agents that keep work as a GitHub **Issue tree** (Liad's tenet keeps roadmaps this way) read it one level and one issue at a time through `gh api`, about 9 calls and 63 KB for a tree of five issues. On 2026-12-10 Liad settled that the cheap read belongs in quill rather than in the caller's skill: `quill issue` reads a whole tree in one `gh api graphql` request and prints a short outline, lists **Ready issues**, closes with a **Cascade**, and reorders sub-issues by number. It goes through gh only, so gh's authentication and repository choice apply, and it knows sub-issues, blocked-by links and issue state, never a caller's roadmaps, steps or labels. What gh already does in one cheap call (listing, viewing, creating, editing an issue) quill does not wrap.

## Considered Options

- **A script inside the caller's skill.** Rejected: every caller would carry its own copy, and quill already ships to the same agents with a test harness.
- **One `gh api graphql` query pasted into the caller's instructions.** Rejected: fragile prose every agent retypes, and it can't cascade or reorder.
- **Call the GitHub API directly.** Rejected: it would duplicate gh's authentication and host handling.

## Consequences

Quill's scope widens from commits, PRs and worktrees to the repeating git and GitHub operations around them. gh becomes required for `quill issue`, though it stays optional elsewhere. A read covers the root and two levels, because GitHub's query node limit can't hold a third level at full page size. The auto mode cleanup allowance gains `Bash(quill issue tree)` and `Bash(quill issue tree *)` under its existing consent, because `tree` only reads and agents call it most; `close` and `move` change GitHub and get no rule, as `land` has none.
