# Quillmit Agent Guide

- Run `quill` alone. No `cd`, pipe, `&&` or `;`.
- `quill -c` (staged) or `quill -a -c` (all). `-p` also pushes. `quill -f` stages, commits, pushes.
- `quill --prepare` writes only the message.
- After `git push`, `quill pr --base <branch> --no-preview` (`--remote <name>`, `--closes 1,2`, `--prompt "<focus>"`).
- For worktrees use `create`, `list`, `remove`, `land` (local merge, no push), `sweep` (retires merged branches). `--pull` fast-forwards main first. Plain `remove` preserves the branch and needs no upstream if it has its own commits and its tree matches its recorded local `quill-base`. `--discard-ignored` on `remove`, `land`, `sweep` deletes ignored files, `.env` included. `--repo <path>` picks the repo. See `quill worktree --help`, [README](https://github.com/khgs2411/quillmit#worktrees).

Plain `quill` needs a terminal. `quill --help` lists options.
