# Quillmit Agent Guide

- Run `quill` alone per call.
- Commit: `quill -c` (staged), `quill -a -c` (all). `-p` pushes. `quill -f` stages, commits, pushes.
- `cd` to the worktree in one call, then `quill -c` alone. The shell keeps its directory.
- `quill -c <path>` works. Claude Code prompts because `Bash(quill -c)` is exact.
- Message only via `quill --prepare`.
- `--gemini` needs Antigravity CLI (`agy`).
- After `git push`, `quill pr --base <branch> --no-preview` (`--remote <name>`, `--closes 1,2`, `--prompt "<focus>"`).
- **Worktrees:** `quill worktree create --kind <kind> --topic <topic> --from <branch> --no-preview`. `list`, `remove`, `land` (local). `sweep --pull` fast-forwards the main checkout first. Failed pull sweeps nothing. `--discard-ignored` (remove/land/sweep) deletes ignored files and repos, even `.env`. Dirty/unpushed clones block. `quill worktree --help`, [README](https://github.com/khgs2411/quillmit#worktrees).
- **Issues:** `quill issue tree <n>` shows blockers. `--ready` omits claims. `--bodies` adds text. `status <n>[,<n>...] <name>` sets Status. `start <n>` claims. `close <n> --cascade` closes finished parents. `quill issue --help`.

Bare `quill` needs a TTY.
