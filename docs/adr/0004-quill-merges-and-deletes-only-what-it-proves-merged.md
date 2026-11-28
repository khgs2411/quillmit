# Quill merges and deletes only what it can prove merged

Until now, `quill worktree` never merged anything, and `remove` always kept
the branch. Now `land` makes a local `--no-ff` merge into the branch's base.
`land`, `sweep` and `remove --delete-branch` delete a branch, but only once
quill has proved it merged. That means the tip is an ancestor of the base,
or `gh` finds a merged PR, and the branch has commits of its own. The one
exception is an explicit `remove --delete-branch` of a branch with no commits,
which loses nothing; `land` and `sweep` never delete one. Every other
removal guard stays. Quill never pushes. The only remote write anywhere is
`--delete-remote`, and only for a branch already proven merged. Spec:
[2026-11-28-scripted-worktree-ops](../design/2026-11-28-scripted-worktree-ops/SPEC.md).

## Considered Options

- **Keep quill read-only for merges, and have callers script git themselves.**
  Rejected: every agent framework and person re-implements the same recipe,
  each with its own gaps. Centralising the recipe is the point.
- **A `--force` to delete unmerged branches.** Rejected: `git branch -D`
  already exists. Quill's value is the proof, not another way to skip it.
- **Squash or rebase landing in `land`.** Rejected for V1: those merges belong
  to the PR, and `sweep` recognises their result through `gh`.

## Consequences

- `remove` with no new flags is unchanged, byte for byte.
- A conflict or failing verify in `land` aborts the merge, leaving the base
  as it was. A failed cleanup leaves the merge committed, and running `land`
  again finishes the job.
- Squash-merge detection depends on `gh`. Without it, only merges git can see
  are recognised, and quill says so.
