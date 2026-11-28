# Quillmit

Use `quill` for commits and PRs instead of writing messages yourself.

- Commit: stage what you want, then `quill -c`. `quill -a -c` stages everything first.
- Push: add `-p`. `quill -f` stages all, commits and pushes. Push only when your other instructions allow it.
- `-p` only pushes a commit quill just made. To push existing commits, run `git push` (when allowed).
- PR: `quill pr --base <branch> --no-preview`. Add `--closes 12,13` to close issues and `--prompt "<focus>"` to steer the description. Add `--remote <name>` if the repo has several remotes.
- Never run plain `quill` or `quill pr` without these flags: they wait for a terminal prompt.
- Worktree removal: `quill worktree remove [name|path]` keeps the branch. Add `--delete-branch` to delete a branch proven merged into its recorded base or one with no commits of its own. Add `--delete-remote` with it to delete a remote branch proven merged. Pass `--discard-ignored` to list and discard ignored paths. Staged, unstaged and untracked changes still block removal. See the README Worktrees section for output and exit codes.
- Worktree landing: `quill worktree land <branch> [--into BASE] [--verify CMD] [--keep] [--discard-ignored] [--delete-remote]` merges locally into the checked-out base. Pass `--into` to override the recorded base and quote `--verify` as one command run in that worktree before commit. Land never pushes the base. It retires the branch unless you pass `--keep`. A branch without a worktree prints `Deleted branch: <branch>` during cleanup. If removal is blocked, fix the block and run land again with the same base, even if Git already removed the worktree. Use `--discard-ignored` to list and discard ignored paths during cleanup. See the README Worktrees section for exact output and exit codes.
- When land retires a branch, `--delete-remote` also deletes its proven merged remote branch and prints `Deleted remote branch: <remote>/<branch>`. `--keep` skips both local and remote retirement. For another worktree action, stderr reads `Worktree command blocked: --delete-remote applies only to remove, land, and sweep. Use the corresponding worktree command.`
- A land verifier must not commit, switch branches, or change the pending merge. If it does, land stops without restoring the worktree. Otherwise, a failed verifier or an interrupt while the merge is open restores the base's HEAD, index and tracked files. `Left untracked: <path>` goes to stdout for files left by verify. The path can be in a `quill-verify-untracked.*` directory if the file obstructed restoration. `Land blocked: verify failed (exit <status>).` goes to stderr and land exits 1 on a failed verifier. INT, TERM and HUP exit 130, 143 and 129 respectively.
- If Git refuses to start the merge, stderr reads `Land blocked: Git could not merge <branch> into <base>. Check the base worktree.`
- Rollback errors on stderr are `Land blocked: the base worktree changed during verification. Check its state.` `Land blocked: could not preserve untracked files before restoring the base. Check the worktree.` `Land blocked: could not restore the base after verification. Check its state.` `Land blocked: could not list untracked files after verification. Check the worktree.`
- Land accepts a merged PR for the exact branch tip. For a branch without `quill-start`, land also accepts a merge in the base's history whose second parent is the branch tip. A retry with that proof prints `Already merged: <branch>` and skips verification. If Git cannot check merge parents, stderr reads `Land blocked: merge parents could not be verified. Check the repository history.`
- Worktree sweep: `quill worktree sweep [--dry-run] [--delete-remote] [--discard-ignored] [--repo path]` checks recorded-base branches and retires those proven merged. A legacy branch without a recorded start requires an exact-tip merged PR. Use `--dry-run` to preview without changes, `--discard-ignored` to list and discard ignored paths, and `--delete-remote` to delete the proven merged remote branch too. Sweep needs no AI, fzf or terminal.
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
