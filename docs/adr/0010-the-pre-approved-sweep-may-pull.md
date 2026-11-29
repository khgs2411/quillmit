# The pre-approved sweep may pull

Status: extends [ADR 0009](0009-commits-are-pre-approved-and-land-is-not.md): what the `quill worktree sweep *` rule approves.

Agents start a task by sweeping merged branches and fast-forwarding the default branch, and chain the two. Claude Code approves a chain by its rules only when every part is covered, so the uncovered `git pull` sent the whole line to the classifier, which saw a remote delete and could deny it. `quill worktree sweep --pull` does both in one command: it fast-forwards the main checkout's branch from its upstream, never merging or rebasing, and only then sweeps. The existing sweep rule covers it, so the installer's rules stay the same strings.

## Considered Options

- **The installer also allows `git pull --ff-only`.** Rejected: quill would be granting permission for a plain `git` command on other people's machines.
- **Tell agents not to chain.** Rejected: an agent that had read that instruction chained anyway.

## Consequences

- The `sweep` rule now approves a pull. A pull runs the repository's own hooks, as the already approved commits do, and some of them run even when the branch is already up to date.
- With `--repo` the rule reaches any repository on disk, so that repository's hooks run with no prompt.
- Consent given for the earlier rules now covers this too; the allowance's prompt and its documentation say so.
- A pull that cannot fast-forward stops the command, and nothing is swept.
