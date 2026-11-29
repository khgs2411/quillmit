# Quillmit Agent Guide

- **Commit:** `quill -c` (staged) or `quill -a -c` (all). `-p` also pushes; `quill -f` stages, commits and pushes.
- **Review first:** `quill --prepare` writes the message without committing.
- **Pull request:** after `git push`, `quill pr --base <branch> --no-preview` (`--remote <name>`, `--closes 1,2`, `--prompt "<focus>"`).
- **Worktrees:** `create`, `list`, `remove`, `land` (merges locally, never pushes), `sweep` (retires merged branches; `--pull` fast-forwards the main checkout first). By default, pass `--discard-ignored` to `remove`, `land` and `sweep`. Ignored dependencies and build output block cleanup. `--repo <path>` picks the repository. See `quill worktree --help`, [README](https://github.com/khgs2411/quillmit#worktrees).

`--discard-ignored` deletes ignored files, `.env` included. Plain `quill` needs a terminal. `quill --help` lists every option.
