# Installer asks before allowing auto mode cleanup

Status: superseded in part by [ADR 0011](0011-installer-has-a-pipeline-per-provider.md): the entry's wording about secrets, and what a plain install without a terminal changes.

Claude Code's auto mode can block `quill worktree remove <branch> --delete-branch --delete-remote --discard-ignored`, which stops agents from finishing cleanup. The installer can add an auto mode cleanup allowance to `~/.claude/settings.json`: one `autoMode.allow` entry telling the classifier when that command is acceptable. Unlike the Agent Guide, it widens what an agent may do without asking, so it is opt-in.

- **Ask in a terminal, default no.** Without a terminal, and without a flag, install changes nothing. `--auto-mode-cleanup` and `--no-auto-mode-cleanup` answer for scripts.
- **A no is remembered** in `auto-mode-cleanup-disabled` under the install root, so later installs do not ask again. `--auto-mode-cleanup` clears it.
- **Entries are owned by prefix.** Install recognizes its entry by the text `Quillmit worktree cleanup is allowed:`, refreshes it on every install and removes only entries with that prefix. The prefix is a permanent contract: changing it orphans entries already written.
- **`"$defaults"` only for an empty list.** Claude Code replaces its built-in rules for a list that omits `"$defaults"`, so install adds it when `autoMode.allow` is absent or empty. A non-empty list the user wrote is left as written.
- **Only the user file.** Auto mode ignores project and local settings, so install writes `~/.claude/settings.json` only, never creates `~/.claude`, and skips the release preflight (`QUILLMIT_SKIP_AGENT_GUIDE=1`).

[ADR 0008](0008-installer-writes-permission-rules-for-worktree-commands.md) adds permission rules to this decision.

## How this differs from ADR 0001

[ADR 0001](0001-installer-links-agent-guide-by-default.md) links the Agent Guide by default because an opt-in nobody discovers changes nothing, and the guide only tells agents how to use Quillmit. The allowance is the reverse: it loosens a safety check in a tool the user owns, so it needs their consent. ADR 0001 stands unchanged.

## Considered Options

- **On by default, like the Agent Guide.** Rejected: it changes how Claude Code judges destructive commands, and the user did not ask for it.
- **Flag only, no prompt.** Rejected: few would find it. The prompt reaches users at the one moment they are already installing.
- **Write project or local settings.** Rejected: auto mode ignores them.

## Consequences

- Install rewrites `settings.json` with two-space indentation and may change number formats (`1e5` becomes `1E+5`). It writes nothing when the file is invalid, a symlink, or changed during the install.
- Editing the entry's text by hand is undone by the next install; a user who wants other wording uses a differently prefixed entry.
- The entry says never to discard secrets or local configuration, yet each worktree usually holds a `.env` that `--discard-ignored` removes. With the entry installed, a live auto mode session ran the command on a merged scratch branch with ignored files and was not blocked (2026-11-28). The wording is therefore kept as is, and the entry is not loosened for `.env` files. The run did not test the same command without the entry, so it shows the entry is compatible with the command, not that the classifier blocks it otherwise.
