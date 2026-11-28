# Quillmit

Use `quill` for commits and PRs instead of writing messages yourself.

- Commit: stage what you want, then `quill -c`. `quill -a -c` stages everything first.
- Push: add `-p`. `quill -f` stages all, commits and pushes. Push only when your other instructions allow it.
- `-p` only pushes a commit quill just made. To push existing commits, run `git push` (when allowed).
- PR: `quill pr --base <branch> --no-preview`. Add `--closes 12,13` to close issues and `--prompt "<focus>"` to steer the description. Add `--remote <name>` if the repo has several remotes.
- Never run plain `quill` or `quill pr` without these flags: they wait for a terminal prompt.

## Worktrees

### Create a worktree

```sh
quill worktree create --kind feature --topic parser-retries --from HEAD
```

Choose a branch kind (`feature`, `issue`, `change-request` or `release`) with
`--kind`, or use `--prefix` for a custom prefix such as `release/0.8.0`.
Supply `--topic` as lowercase letters and digits separated by single hyphens.
This runs without AI, fzf or a terminal. The example creates
`feature/parser-retries` under the main checkout's `.worktrees/` directory.
Use the printed worktree path to enter it.

Run the example on the branch you want as the base. `--from HEAD` records the
current branch when attached. Use `--from` with a local branch to name the base
explicitly, or omit it to use the remote default branch. Create records the
starting commit alongside the base and prints `Base: <base>`. For a commit or
detached HEAD it prints `No base recorded: <ref> is not a branch.`

### Land a reviewed branch

```sh
quill worktree land feature/parser-retries --verify './scripts/check'
```

Land merges into the clean, checked-out base on this machine. Commit the work
and leave its worktree clean before landing. Use `--into` to supply or override
the base. Quote `--verify` as one command to run in the base worktree before
committing the merge. Land keeps the merge local and retires the branch by
default. Use `--keep` to skip retirement. With retirement enabled,
`--delete-remote` also deletes the proven merged remote branch and prints
`Deleted remote branch: <remote>/<branch>`. For a branch without a worktree,
local retirement prints `Deleted branch: <branch>`. If retirement is blocked,
the merge stays committed. Resolve the block and rerun land with the same base,
even if Git already removed the worktree.

### Sweep merged branches

```sh
quill worktree sweep
```

Sweep checks branches with a recorded base and retires those proven merged.
It keeps branches with no commits of their own. A legacy branch without a
recorded start requires a merged PR for its exact tip. Use `--dry-run` to
preview without changes. Use `--delete-remote` to delete proven merged remote
branches too.

### Remove a worktree and its branch

```sh
quill worktree remove feature/parser-retries --delete-branch
```

Use `--delete-branch` to delete the local branch after removing the worktree
when the branch is proven merged into its recorded base or has no commits of
its own. Omit the flag to keep the branch. Use `--delete-remote` together with
`--delete-branch` to delete the proven merged remote branch too. Pass the
branch name or worktree path, or omit the target from inside the worktree.

Staged, unstaged and untracked changes block worktree removal, including during
land and sweep. To discard ignored paths during retirement or removal, pass
`--discard-ignored`. Quill lists those paths before deleting them.

### Worktree output and recovery

Use `quill worktree --help` and the README Worktrees section for exact output and
exit codes. Land, sweep and remove run without AI, fzf or a terminal. Use
`--repo` to select a repository explicitly.

**Land**


- A land verifier must not commit, switch branches, or change the pending merge. If it does, land stops without restoring the worktree. A failed verifier or an interrupt while the merge is open, while the original commit, branch and merge state are still in place, restores the base's HEAD, index and tracked files. `Left untracked: <path>` goes to stdout for files left by verify. The path can be in a `quill-verify-untracked.*` directory if the file obstructed restoration. `Land blocked: verify failed (exit <status>).` goes to stderr and land exits 1 on a failed verifier. INT, TERM and HUP exit 130, 143 and 129 respectively.
- If Git refuses to start the merge, stderr reads `Land blocked: Git could not merge <branch> into <base>. Check the base worktree.`
- Rollback errors on stderr are `Land blocked: the base worktree changed during verification. Check its state.` `Land blocked: could not preserve untracked files before restoring the base. Check the worktree.` `Land blocked: could not restore the base after verification. Check its state.` `Land blocked: could not list untracked files after verification. Check the worktree.`
- Land accepts a merged PR for the exact branch tip. For a branch without `quill-start`, land also accepts a merge in the base's history whose second parent is the branch tip. A retry with that proof prints `Already merged: <branch>` and skips verification. If Git cannot check merge parents, stderr reads `Land blocked: merge parents could not be verified. Check the repository history.`
- For an action other than remove, land or sweep, stderr reads `Worktree command blocked: --delete-remote applies only to remove, land, and sweep. Use the corresponding worktree command.`

**Sweep**

- Sweep stdout includes `swept <branch>`, `would sweep <branch>`, `kept <branch>: <reason>` and `Nothing to sweep.` The optional lines are `Note: several remotes and no origin; merge ancestry is checked against local refs only.`, `Note: gh not found; squash merges are not detected.`, `Discarding ignored: <path>` and `Deleted remote branch: <remote>/<branch>`. Kept branches exit 0. Git or gh failure exits 1 and stops further retirement. A failed recheck after remote deletion also exits 1 and preserves the local branch and worktree for retry. A PR lookup failure prints `Sweep failed: gh pr list exited <status>.` to stderr.
- Sweep can report these reasons in `kept` lines.
  `no commits yet`, `no start recorded; merge unconfirmed`, `base <base> not found`, `not merged into <base>`, `ignored files (pass --discard-ignored)`.
  `staged, unstaged, or untracked changes exist`, `a Git operation is in progress`, `the main worktree cannot be removed`, `the worktree is locked`, `the worktree match is ambiguous`, `the worktree is unavailable or detached`, `the worktree branch changed`, `the worktree changed during verification`, `the branch changed during verification`, `the recorded base changed during verification`, `the base changed during verification`, `no unambiguous remote for branch deletion`, `<remote>/<branch> is not merged into <base>`.
- Sweep uses the shared removal errors from README Worktrees and these specific stderr lines.
  - `Worktree command blocked: --dry-run applies only to sweep. Use quill worktree sweep.`
  - `Sweep blocked: creation flags cannot be used with sweep. Use quill worktree create.`
  - `Sweep blocked: sweep does not accept a name. Omit the name.`
  - `Sweep blocked: Git could not list worktrees. Check the repository.`
  - `Sweep blocked: the main worktree is unavailable. Check the repository.`
  - `Sweep blocked: Git could not read branch configuration. Check the repository Git config.`
  - `Sweep blocked: Git could not read branch refs. Check the repository.`
  - `Sweep blocked: Git could not list remotes. Check the repository Git config.`
  - `Sweep blocked: Git could not locate the repository objects. Check the repository.`
  - `Sweep blocked: Git could not prepare the fetch repository. Check the temporary directory.`
  - `Sweep blocked: Git could not fetch <remote>. Check the remote.`
  - `Sweep blocked: commit ancestry could not be verified. Check the repository history.`
  - `Sweep blocked: Git could not list ignored files. Check the worktree.`
  - `Sweep blocked: Git could not check for an operation in progress. Check the worktree.`
  - `Sweep blocked: Git could not read the worktree HEAD. Check the worktree.`
  - `Sweep blocked: Git could not read the worktree branch. Check the worktree.`
  - `Sweep blocked: local removal checks failed after deleting <remote>/<branch>. Check the local branch and worktree, then retry.`
