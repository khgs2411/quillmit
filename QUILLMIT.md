# Quillmit Agent Guide

Run git yourself, without a subagent.

- **quill commits:** `quill -c` (staged) or `quill -a -c` (all). When authorized to push, add `-p` or use `quill -f`.
- **quill opens PRs:** `git push -u <remote> <branch>`, then `quill pr --base <branch> --no-preview` (`--remote <name>`, `--closes 1,2`, `--prompt "<focus>"`).
- **quill runs worktrees:** `quill worktree create|list|land|sweep|remove`. See `quill worktree --help`, [README](https://github.com/khgs2411/quillmit#worktrees).
- **git does the rest,** including `git push` of existing commits. **`gh` merges PRs.**

Permissions match commands as typed: bare `quill`, one per call, inside the repository. Report a block; never skip or work around it.

`--discard-ignored` deletes `.env` too: never discard secrets or local config. Only the user may run `./install --auto-mode-cleanup`.
