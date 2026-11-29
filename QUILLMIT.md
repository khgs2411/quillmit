# Quillmit Agent Guide

- **Run `quill` alone:** no `cd`, pipe, `&&`, `;`.
- **Commit:** `quill -c` (staged), `quill -a -c` (all), or `quill -c <path>` for another checkout. `-p` pushes; `quill -f` stages, commits, pushes.
- **Review:** `quill --prepare` writes message.
- **Pull request:** after `git push`, `quill pr --base <branch> --no-preview` (`--remote <name>`, `--closes 1,2`, `--prompt "<focus>"`).
- **Worktrees:** `quill worktree create --kind <kind> --topic <topic> --from <branch> --no-preview`; `list`, `remove`, `land` (local merge), `sweep` (retires merged; `--pull` fast-forwards first; a failed pull sweeps nothing). PR proof: base remote. `remove` keeps the branch; no upstream needed if tree equals `quill-base`. `--discard-ignored` (`remove`, `land`, `sweep`) deletes ignored files, `.env` too. See `quill worktree --help`, [README](https://github.com/khgs2411/quillmit#worktrees).

Plain `quill` needs a terminal.
