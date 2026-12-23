# An adopted branch starts where it left either copy of its base

Status: extends [ADR 0003](0003-worktree-branches-record-base-and-start-in-git-config.md) to worktrees quill didn't make, and amends [ADR 0009](0009-commits-are-pre-approved-and-land-is-not.md): the allowance adds rules for `quill worktree start`.

`quill worktree start` finds the caller's worktree, adopts one a host made, or creates one. To **Adopt**, it must work out the start commit that `create` would have known. It takes the best common ancestor of the branch with the local base and its remote copies together: the base's upstream, whatever its name, and the base's name on every remote. Measured against one copy that is behind, a new worktree gets a start older than its tip, looks **Merged**, and the next **Sweep** deletes it. This was reproduced on 1.6.0 with the start recorded by hand as `git merge-base HEAD master`. Approved by Liad on 2026-12-23. Spec: [2026-12-23-git-flow](../design/2026-12-23-git-flow/SPEC.md).

## Considered Options

- **Keep adoption as two `git config` lines agents type.** Rejected: that is the recipe with the fault above.
- **Leave the start unrecorded.** Rejected: the branch would then need a merged pull request as proof, so a landed one could never be swept.
- **Sweep merged branches from `start` as well.** Rejected: sweeping deletes branches, remote branches and ignored files. `start` can be repeated at any time only because it deletes nothing.

## Consequences

- Work already pushed to another remote's base branch, such as a fork's `main`, counts as part of the base. A branch adopted after that has **no commits** of its own, so `land` refuses it and `remove --delete-branch` deletes it. Its commits are then lost to branches only if that remote's branch is later rewound. This is accepted: missing a remote copy lets a sweep delete new worktrees, which is far more likely.
- `start` refuses to rename a branch that has a remote copy, since that would separate it from its pull request.
- The installer writes `Bash(quill worktree start)` and `Bash(quill worktree start *)` under the consent that covers `create`. An install whose consent predates them needs `--auto-mode-cleanup` again, as for every added rule.
