# A repository lists the names and lines quill refuses

A repository can list in its **Setup file** the branch names it accepts and the lines it refuses in commit messages and pull requests. Quill ships no default list and names no AI vendor, for the reason [ADR 0012](0012-quill-reads-issue-trees-through-gh-and-knows-no-callers-vocabulary.md) gives. Names are checked where a branch is created or adopted and at `quill pr`. Lines are checked at **Land** and `quill pr`, where work is about to spread, and never on a commit. Approved by Liad on 2026-12-23. Spec: [2026-12-23-git-flow](../design/2026-12-23-git-flow/SPEC.md).

## Considered Options

- **A built-in switch that refuses AI attribution.** Rejected: quill would own a list of vendors that goes out of date, and a policy some repositories don't want.
- **A `pre-pr` command that greps the branch.** Rejected: it runs after the work has landed, when a commit can only be fixed by rewriting a merge, and it can't see the pull request's text.
- **Check every commit.** Rejected: Liad doesn't want checks on every commit, and only four commits carried an AI trailer in the four months measured.
- **Remove a refused line automatically.** Rejected: it would rewrite commits the user may have pushed.

## Consequences

- Both lists are data that quill compares text with, so they need no approval, unlike the commands in [ADR 0020](0020-repository-hooks-are-data-and-run-only-once-approved.md).
- Quill 1.6.0 refuses a setup file with either list, so a repository adds one only after everyone using it has upgraded.
- Work that reaches GitHub through plain `git push` or `gh pr create` is never checked.
