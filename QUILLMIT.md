# Quillmit Agent Guide

- Run `quill` alone.
- Commit: `quill -c` (staged), `quill -a -c` (all). `-p` pushes. `quill -f` stages, commits, pushes.
- `cd` to the worktree in one call, then `quill -c` alone. The shell keeps its directory.
- `quill -c <path>` works. Claude Code prompts because `Bash(quill -c)` is exact.
- `quill --prepare` writes the message only.
- `--gemini` requires Antigravity CLI (`agy`).
- PR: after `git push`, `quill pr --base <branch> --no-preview` (`--remote <name>`, `--closes 1,2`, `--prompt "<focus>"`).
- **Worktrees:** `quill worktree create --kind <kind> --topic <topic> --from <branch> --no-preview`. Local `land`. `sweep --pull` fast-forwards the main checkout first. Failed pull sweeps nothing. `--discard-ignored` deletes ignored files (`.env`, nested repos). Clones with remotes block on unpushed or uncommitted work. `quill worktree --help`, [README](https://github.com/khgs2411/quillmit#worktrees).
- **Issues:** `quill issue tree <n>` shows blockers. `--ready` excludes claims. `--bodies` adds text. `status <n>[,<n>...] <name>` sets Status. `start <n>` claims. `close <n> --cascade` closes finished parents. `quill issue --help`.

Plain `quill` needs a TTY.
