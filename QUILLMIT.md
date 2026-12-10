# Quillmit Agent Guide

- Run `quill` alone per call.
- Commit: `quill -c` (staged), `quill -a -c` (all). `-p` pushes. `quill -f` stages, commits, pushes.
- `cd` to the worktree in one call, then `quill -c` alone. The shell keeps its directory.
- `quill -c <path>` works. Claude Code prompts because `Bash(quill -c)` is exact.
- `quill --prepare` writes the message only.
- PR: after `git push`, `quill pr --base <branch> --no-preview` (`--remote <name>`, `--closes 1,2`, `--prompt "<focus>"`).
- **Worktrees:** `quill worktree create --kind <kind> --topic <topic> --from <branch> --no-preview`. `list`, `remove`, `land` (local). `sweep --pull` fast-forwards the main checkout first. Failed pull sweeps nothing. `--discard-ignored` (remove/land/sweep) deletes ignored files, even `.env`. `quill worktree --help`, [README](https://github.com/khgs2411/quillmit#worktrees).
- **Issue trees:** `quill issue tree <n>` prints an issue and two levels of sub-issues in one call (`--ready` free ones only, `--bodies`, `--all` expands closed). `quill issue close <n> --cascade` (`--reason not-planned`, `--comment-file -`) closes finished parents too. `quill issue move <n> --after <m>`. [README](https://github.com/khgs2411/quillmit#issue-trees).

Plain `quill` needs a TTY.
