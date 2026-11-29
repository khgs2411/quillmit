# Quillmit Agent Guide

Run git work in your own shell; don't start a subagent for it. Quill does four jobs. git and `gh` do the rest.

| Job | Command |
| --- | --- |
| Commit what is staged | `quill -c` |
| Stage everything and commit | `quill -a -c` |
| Commit and push (only when authorized) | `quill -c -p`, or `quill -f` to stage everything first |
| Open a PR (only when authorized) | `git push -u <remote> <branch>`, then `quill pr --base <branch> --no-preview` |
| Worktrees | `quill worktree create`, `list`, `land`, `sweep`, `remove` |

- **git:** status, diff, log, staging chosen paths, pushing commits that already exist, fetch, pull, and anything not in the table.
- **`gh`:** viewing and merging PRs, issues, everything else on GitHub. Quill doesn't merge PRs, and `quill worktree land` merges locally without pushing.

## How to call quill

Permission rules match the command as typed, and every part of a chain has to be allowed. So:

- Type `quill`, with no path, wrapper or prefix in front of it.
- Give each quill command its own call. Don't chain it with `&&` or `;`. Piping its output to trim it is fine.
- Run it from inside the repository.
- If a command is blocked, say so. Don't drop the step, split it to slip past, or swap in raw git that does the same thing.

## Options

- PRs: `--remote <name>` when there are several remotes, `--closes 12,13`, `--prompt "<focus>"`.
- Worktrees: `quill worktree --help` and the [README](https://github.com/khgs2411/quillmit#worktrees).

`--discard-ignored` deletes ignored files, `.env` included: never discard secrets or local config. `./install --auto-mode-cleanup` pre-approves some quill commands in Claude Code, and only the user may choose that.
