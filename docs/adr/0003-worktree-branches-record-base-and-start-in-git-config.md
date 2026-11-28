# Worktree branches record their base and start in git config

`quill worktree create` writes two keys on the new branch:
- `branch.<b>.quill-base` is the branch it was cut from and merges back into.
- `branch.<b>.quill-start` is the commit it started at.

`land`, `sweep` and `remove --delete-branch` read these keys instead of asking
the caller or guessing. The start commit is what keeps a freshly cut branch
with no commits from counting as merged. Without it, a sweep run right after
a branch is created would delete it. Quill also reads the legacy
`branch.<b>.drive-base`, which Liad's agent framework wrote before this, so
existing branches keep working. Spec:
[2026-11-28-scripted-worktree-ops](../design/2026-11-28-scripted-worktree-ops/SPEC.md).

## Considered Options

- **Infer the base from the remote default branch.** Rejected: worker
  branches are cut from a working branch, not the default branch.
- **A state file under `.git/` or `.worktrees/`.** Rejected: git config moves
  with branch renames and deletes (`git branch -m` and `-D` carry or drop the
  section). A separate file would drift.
- **Use the reflog to tell fresh branches from merged ones.** Rejected:
  reflogs expire and can be turned off.
- **Keep the name `drive-base`.** Rejected: it's another tool's term, and
  quill stays generic. It's still read as a fallback.

## Consequences

- A branch created before this change has no `quill-start`. It counts as
  merged only when `gh` finds a merged PR for it. For `land` only, this is
  superseded by
  [ADR 0005](0005-land-accepts-its-own-merge-as-proof.md), which also accepts
  a merge commit whose second parent is the branch tip.
- When a recorded base no longer exists, quill keeps or blocks the branch and
  never guesses another base. `land --into` overrides.
- Plain `git branch` users get none of this. `land` needs `--into` for a
  branch quill didn't create, and `sweep` never touches one.
