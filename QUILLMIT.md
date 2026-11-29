# Quillmit Agent Guide

- **Run `quill` alone:** one command per call, no `cd`, pipe, `&&` or `;`.
- **Commit:** `quill -c` (staged) or `quill -a -c` (all). `-p` also pushes; `quill -f` stages, commits and pushes.
- **Review first:** `quill --prepare` writes the message only.
- **Pull request:** after `git push`, `quill pr --base <branch> --no-preview` (`--remote <name>`, `--closes 1,2`, `--prompt "<focus>"`).
- **Worktrees:** `create`, `list`, `remove`, `land` (local merge, no push), `sweep` (retires merged branches; `--pull` fast-forwards main first). Pass `--discard-ignored` to `remove`, `land` and `sweep`: it deletes ignored files, `.env` included. `--repo <path>` picks the repository. See `quill worktree --help`, [README](https://github.com/khgs2411/quillmit#worktrees).
- For **PR proof**, `remove --delete-branch`, `land` and `sweep` look for a merged PR at the exact tip using `gh pr list -R` against the base remote's fetch URL. Quill uses the base's configured remote and falls back to `origin` or the sole remote for a base that has no configured remote or tracks a local branch. Quill prints an applicable note once per command when it cannot recognize the remote as GitHub, `gh` is missing, or `gh repo set-default --view` exits 4. Exit 4 prints `Note: gh not authenticated; squash merges are not detected.` A `gh pr list` failure is fatal.

Plain `quill` needs a terminal. `quill --help` lists every option.
