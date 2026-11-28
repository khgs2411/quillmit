# Land previews its merge to protect untracked files, and needs Git 2.38

`land` merges into a base worktree that may hold ignored files the base
doesn't track, such as `.env`. Git's `merge --no-overwrite-ignore` looks like
it protects them, but Git honours it only on a fast-forward. Both real-merge
checkouts set `preserve_ignored = 0` under a `FIXME` (`builtin/merge.c`,
`merge-ort.c`, unchanged through 2.54). `land` always merges `--no-ff`. So the
merge silently overwrote such files, deleted them where a directory had to
go, and after a conflict left them gone once `merge --abort` ran (#13).

So before merging, `land` previews the result with
`git merge-tree --write-tree` and blocks when the merge would write over or
remove anything on disk that the base's commit doesn't track. It lists each
path as `In the way: <path>`. The base must already be clean, so whatever the
check finds is ignored. The same preview gives `land` the paths a merge adds,
which lets it clean up a merge that was interrupted before Git recorded it.

`merge-tree --write-tree` arrived in Git 2.38, so `land` now needs Git 2.38
or later and blocks on older Git without merging. Spec:
[2026-11-28-scripted-worktree-ops](../design/2026-11-28-scripted-worktree-ops/SPEC.md),
I4 step 5.

## Considered Options

- **Trust `--no-overwrite-ignore`.** Rejected: it does nothing on the path
  `land` takes. It stays on the command, so it still covers any Git version
  that fixes the FIXME.
- **Compare tip-only paths with ignored files.** Rejected: it misses paths a
  directory rename writes and case-only matches on case-insensitive
  filesystems. Only the merged tree knows what the merge writes.
- **Move ignored obstructions aside and restore them after.** Rejected: the
  merge would then replace a file such as `.env` with the branch's version,
  silently. Blocking leaves that choice to the caller.

## Consequences

- A branch that tracks a path the base ignores cannot land while that file
  sits in the base worktree. The caller moves or deletes it first.
- A tracked file that becomes a directory, or the reverse, still lands: only
  untracked content counts as in the way.
- A case-only rename lands on a case-insensitive filesystem. A path on disk
  that is the same file as a tracked path is not in the way.
- Rolling back a merge Git didn't record requires that every tracked change
  is one the preview makes, checked again just before merging. An edit made
  during the merge itself, to a path the merge also changes, can still be
  lost.
- Hosts with Git older than 2.38 can no longer use `land`.
