# Quillmit Agent Guide

- **Run `quill` alone:** one command per call, no `cd`, pipe, `&&` or `;`.
- **Commit:** `quill -c` (staged) or `quill -a -c` (all). `-p` also pushes; `quill -f` stages, commits and pushes.
- **Review first:** `quill --prepare` writes the message only.
- **Pull request:** after `git push`, `quill pr --base <branch> --no-preview` (`--remote <name>`, `--closes 1,2`, `--prompt "<focus>"`).
- **Worktrees:** `create`, `list`, `remove`, `land` (local merge, no push), `sweep` (retires merged branches; `--pull` fast-forwards main first). Plain `remove` also accepts a branch with no configured upstream when it has commits of its own and its tree exactly matches its recorded local `quill-base`; it preserves the branch. Pass `--discard-ignored` to `remove`, `land` and `sweep`: it deletes ignored files, `.env` included. `--repo <path>` picks the repository. See `quill worktree --help`, [README](https://github.com/khgs2411/quillmit#worktrees).

Plain `quill` needs a terminal. `quill --help` lists every option.
