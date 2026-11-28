# Land accepts its own merge as proof for a branch with no start

A branch with no `quill-start` was made outside `quill worktree create`, so
git ancestry can't tell a fresh branch from a merged one, and
[ADR 0003](0003-worktree-branches-record-base-and-start-in-git-config.md)
counts it as merged only when `gh` finds a merged PR. `land` makes local
merges, which no PR records. A `land --into` of such a branch whose cleanup
was blocked could then never be retried: the retry would find no PR and
refuse.

So `land` alone accepts one more proof for a branch with no start: a merge
commit on the base whose second parent is the branch tip. A fresh branch's
tip sits on the base's own history and is never a merge's second parent, so
this can't mistake a fresh branch for a merged one. `sweep` and
`remove --delete-branch` keep ADR 0003's rule unchanged. This supersedes that
one consequence of ADR 0003 for `land` only. Spec:
[2026-11-28-scripted-worktree-ops](../design/2026-11-28-scripted-worktree-ops/SPEC.md),
D9 and I4 step 4a.

## Considered Options

- **Accept the second-parent proof everywhere.** Rejected: `sweep` runs
  unattended over every recorded branch, and widening its proof was not
  needed to fix the stuck retry.
- **Keep ADR 0003's rule.** Rejected: a branch `land` itself merged would
  need a manual `git branch -D`, which breaks the promise that a re-run
  finishes cleanup.
- **Match the merge commit's message.** Rejected: messages can be edited or
  forged. The second-parent link is structural.

## Consequences

- A re-run of `land` retires any branch it merged, with or without a start.
- A plain branch merged by hand with `--no-ff` is also accepted by `land`.
  Squash and rebase merges still need `gh`.
