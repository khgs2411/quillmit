# Quillmit Agent Guide

- **Run `quill` alone:** one per call; no `cd`, pipe, `&&`, `;`.
- **Commit:** `quill -c` (staged), `quill -a -c` (all), or `quill -c <path>` for another checkout. `-p` also pushes; `quill -f` stages, commits and pushes.
- **Review:** `quill --prepare` writes only the message.
- **Pull request:** after `git push`, `quill pr --base <branch> --no-preview` (`--remote <name>`, `--closes 1,2`, `--prompt "<focus>"`).
- **Worktrees:** `quill worktree create --kind <kind> --topic <topic> --from <branch> --no-preview`; also `list`, `remove`, `land` (local merge), `sweep` (retires merged; `--pull` fast-forwards main). For `remove`, `land`, `sweep`, `--discard-ignored` deletes ignored files, `.env` too. `--repo <path>` picks a repo. See `quill worktree --help`, [README](https://github.com/khgs2411/quillmit#worktrees).

Plain `quill` needs a terminal; see `quill --help`.
