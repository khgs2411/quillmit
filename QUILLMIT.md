# Quillmit Agent Guide

Use `quill` for commit messages and pull requests. Use these forms to skip interactive prompts.

- Stage the intended changes, then run `quill -c`. Use `quill -a -c` to stage everything first.
- When authorized to push a new commit, add `-p`. Use `quill -f` to stage everything, commit and push.
- To push existing commits when authorized, use `git push`.
- Open a PR with `quill pr --base <branch> --no-preview`. Add `--remote <name>` when several remotes exist.
- Add `--closes 12,13` to close issues or `--prompt "<focus>"` to steer the PR description.

## Worktrees

- Create with `quill worktree create --kind feature --topic <topic> --from HEAD`. Use `--prefix <prefix>` in place of `--kind` for a custom prefix.
- List with `quill worktree list` to find and reuse a suitable worktree.
- Land with `quill worktree land <branch> --verify './scripts/check'` to merge locally, then retire the branch by default. Use `--keep` to keep it.
- Sweep with `quill worktree sweep` to retire branches proven merged into their recorded bases. Use `quill worktree sweep --dry-run` to preview.
- Remove with `quill worktree remove <branch> --delete-branch` to also delete the branch if it is merged into its recorded base or has no commits of its own.

Create records the base and starting commit. `--from HEAD` uses the current branch when attached. The remote default branch is the default base.
Land never pushes. If retirement is blocked, resolve the block and re-run land with the same base to finish retirement.
Pass `--discard-ignored` to list and discard ignored paths during removal or retirement. Staged, unstaged and untracked changes still block removal.
Without `gh` or a GitHub remote, quill prints a note when it needs PR proof and cannot detect squash merges.

For flags, run `quill worktree --help`. For exact output, exit codes and recovery, see the [README’s Worktrees section](https://github.com/khgs2411/quillmit#worktrees).
