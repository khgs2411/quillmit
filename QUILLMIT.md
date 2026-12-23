# Quillmit Agent Guide

- Run `quill` alone per call.
- Commit: `quill -c` (staged), `quill -a -c` (all). `-p` pushes. `quill -f` stages, commits, pushes.
- `cd` to the worktree in one call, then `quill -c` alone. The shell keeps its directory.
- `quill -c <path>` works. Claude prompts because `Bash(quill -c)` is exact.
- Message only: `quill --prepare`.
- `--gemini` needs `agy`.
- After `git push`, `quill pr --base <branch> --no-preview` (`--remote <name>`, `--closes 1,2`, `--prompt "<focus>"`).
- `quill init --hook pre-pr "<cmd>"`. Ask user before `quill approve`.
- **Worktrees:** `quill worktree create --kind <kind> --topic <topic> --from <branch> --no-preview`. `list`, `remove`, `land` (local). `sweep --pull` fast-forwards main checkout first. Failed pull sweeps nothing. `--discard-ignored` deletes ignored files, repos, `.env`. Dirty/unpushed clones block. `quill worktree --help`, [README](https://github.com/khgs2411/quillmit#worktrees).
- **Issues:** `quill issue tree <n>` shows blockers. `--ready` omits claims. `status <n,...> <name>` sets Status. `start <n>` claims, moves parents. `close <n> --cascade` closes finished parents. `quill issue --help`.

Bare `quill` needs TTY.
