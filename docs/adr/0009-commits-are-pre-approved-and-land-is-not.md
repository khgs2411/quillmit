# Commits are pre-approved, worktree land is not

Status: supersedes [ADR 0008](0008-installer-writes-permission-rules-for-worktree-commands.md) in part: which rules the installer writes. Its consent, ownership and user-file-only rules stand. It is superseded in part by [ADR 0011](0011-installer-has-a-pipeline-per-provider.md): no rule for `land`. It is amended by [ADR 0012](0012-quill-reads-issue-trees-through-gh-and-knows-no-callers-vocabulary.md): the allowance adds rules for `quill issue tree`, and by [ADR 0021](0021-an-adopted-branch-starts-where-it-left-either-copy-of-its-base.md): it adds rules for `quill worktree start`.

`Bash(quill worktree land *)` approved `land --verify "<command>"`, which runs any shell command, in every permission mode and with no prompt. That is far more than the cleanup the user agreed to. Meanwhile an ordinary commit had no rule and could be blocked. With the same consent, install now writes `Bash(quill worktree create)`, `remove` and `sweep`, each bare and with ` *`, and the exact strings `Bash(quill -c)` and `Bash(quill -a -c)`. It writes no rule for `land`, and every run that can edit the settings removes the two `land` rules an earlier version wrote.

## Considered Options

- **Keep `land` and refuse a free-form `--verify`.** Rejected: verifying the merged result with the repository's own command is the point of `land`.
- **`Bash(quill -c *)`.** Rejected: it also approves `-p`, which pushes.
- **Approve push and `quill pr`.** Rejected: they publish, and a stranger's machine should not do that unasked.

## Consequences

- `land` goes to Claude Code's classifier each time, which sees the verify command it is approving.
- The commit rules match `quill -c` and `quill -a -c` exactly; any other spelling or extra argument goes to the classifier. The agent guide names these forms.
- Removing the `land` rules needs no consent, since it only narrows what is approved. Adding the commit rules does: a plain install adds nothing.
- `remove` and `sweep` stay approved with any flags, `--discard-ignored` included. Quill's own checks are the guard there. That includes `--delete-remote`, a remote change accepted because quill only deletes a branch it proves merged, and `--repo`, so the rules reach any repository on disk.
- An opt-out removes the rules by exact text, so an identical rule the user wrote goes too.
