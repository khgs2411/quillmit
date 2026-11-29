# Quillmit Agent Guide

- Run `quill` alone per call.
- **Commit:** `quill -c` (staged), `quill -a -c` (all). `-p` pushes. `quill -f` stages, commits, pushes.
- To commit in another worktree, `cd` there in one call and run `quill -c` alone in the next. The shell keeps its directory.
- `quill -c <path>` is accepted. Claude Code prompts since the exact `Bash(quill -c)` rule misses it.
- `quill --prepare` writes the message only.
- **PR:** after `git push`, `quill pr --base <branch> --no-preview` (`--remote <name>`, `--closes 1,2`, `--prompt "<focus>"`).
- **Worktrees:** `quill worktree create --kind <kind> --topic <topic> --from <branch> --no-preview`. `list`, `remove`, `land` (local), `sweep`. `--discard-ignored` (remove/land/sweep) deletes ignored files, even `.env`. See `quill worktree --help`, [README](https://github.com/khgs2411/quillmit#worktrees).

Plain `quill` needs a terminal.
