# Installer writes permission rules for worktree commands

[ADR 0007](0007-installer-asks-before-allowing-auto-mode-cleanup.md) added one `autoMode.allow` entry so Claude Code's auto mode would let agents run `quill worktree remove ... --discard-ignored`. In use, auto mode still blocked `quill worktree sweep --delete-remote`, chained with `quill worktree create`. The entry is natural-language guidance the classifier reads; Claude Code's documentation promises no approval from it.

The same consent now also writes eight exact strings to `permissions.allow` in `~/.claude/settings.json`: `Bash(quill worktree create)`, `Bash(quill worktree create *)`, and the same pair for `remove`, `land` and `sweep`. Claude Code resolves a matching narrow rule before the classifier runs, so the result no longer depends on how the classifier reads prose. The prose entry stays as extra guidance for `--discard-ignored` removals. ADR 0007 still holds for everything it decided: the prompt, the remembered no, the prefix, `"$defaults"` and the user-file-only write. This ADR adds to it and supersedes none of it.

- **Rules are a bigger grant than prose.** They apply in every permission mode, not only auto mode, and approve those four commands without a prompt. So install writes them only on an explicit `--auto-mode-cleanup` or a `y`. A plain install that finds only the earlier entry leaves the rules out, because consent to the entry was not consent to the rules.
- **Ownership is by exact string.** Install appends missing rules, keeps present ones, and on opt-out removes exactly these strings. It never touches other rules or other `permissions` keys.
- **`list` gets no rule.** It is read-only.
- **A chained command needs every part allowed.** The documented rule is that every subcommand must match, which is why `create` is included beside `sweep`.

## Considered Options

- **Widen the prose entry to name `sweep`.** Rejected: it stays guidance, so the block could recur. This is the failure that prompted this ADR.
- **Allow `Bash(quill *)`.** Rejected: it would approve every quill command, including ones that rewrite history or push.
- **Add rules silently on upgrade.** Rejected: see the first point above.

## Consequences

- Claude Code's documentation does not say whether a literal prefix with a trailing `*` counts as a narrow rule that stays in force in auto mode. The release is proven live in an auto mode session before it is called done.
- Quill's own checks (merge proof, pending changes, ignored files, remote guards) still run for each command. The rules only remove the approval step, so they are only as safe as those checks.
- A user who accepted 0.9.0 has the entry but no rules, and gets them by running `./install --auto-mode-cleanup`.
