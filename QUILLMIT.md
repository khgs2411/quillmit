# Quillmit Agent Guide

- Stage the intended changes, then run `quill -c`. Use `quill -a -c` to stage everything first.
- When authorized to push a new commit, add `-p`. Use `quill -f` to stage everything, commit and push.
- To push existing commits when authorized, use `git push`.
- Open a PR with `quill pr --base <branch> --no-preview`. Add `--remote <name>` when several remotes exist.
- Add `--closes 12,13` to close issues or `--prompt "<focus>"` to steer the PR description.

For worktree commands and recovery, see `quill worktree --help` and the [README](https://github.com/khgs2411/quillmit#worktrees).

Auto mode may block removal with `--discard-ignored`; never discard secrets or local config. `./install --auto-mode-cleanup` allows it in Claude Code, but only the user may choose that.
