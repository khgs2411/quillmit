# Quillmit Agent Guide

- Run one `quill` per call. Omit `cd`, pipes, `&&` or `;`.
- Commit staged changes with `quill -c` or all with `quill -a -c`. `-p` also pushes. `quill -f` stages, commits and pushes.
- `quill --prepare` only writes the message.
- After `git push`, run `quill pr --base <branch> --no-preview` (`--remote <name>`, `--closes 1,2`, `--prompt "<focus>"`).
- Worktrees support create, list, remove, land (local merge, no push) and sweep (retires merged branches). `--pull` first fast-forwards main. On remove, land or sweep, `--discard-ignored` deletes ignored files including `.env`. `--repo <path>` selects the repo. PR proof uses the base remote. See `quill worktree --help` and [README](https://github.com/khgs2411/quillmit#worktrees).

PR proof may report `Note: gh not authenticated; squash merges are not detected.`

Plain `quill` needs a terminal. See `quill --help`.
