# Quillmit

Use `quill` for commits and PRs instead of writing messages yourself.

- Commit: stage what you want, then `quill -c`. `quill -a -c` stages everything first.
- Push: add `-p`. `quill -f` stages all, commits and pushes. Push only when your other instructions allow it.
- `-p` only pushes a commit quill just made. To push existing commits, run `git push` (when allowed).
- PR: `quill pr --base <branch> --no-preview`. Add `--closes 12,13` to close issues and `--prompt "<focus>"` to steer the description. Add `--remote <name>` if the repo has several remotes.
- Never run plain `quill` or `quill pr` without these flags: they wait for a terminal prompt.
- Worktree removal: `quill worktree remove [name|path]` keeps the branch. Add `--delete-branch` to delete a branch proven merged into its recorded base or one with no commits of its own. Add `--delete-remote` with it to delete a remote branch proven merged. Pass `--discard-ignored` to list and discard ignored paths. Staged, unstaged and untracked changes still block removal. See the README Worktrees section for output and exit codes.
