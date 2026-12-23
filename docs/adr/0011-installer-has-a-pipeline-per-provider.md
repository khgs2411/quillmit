# The installer has a pipeline per provider, and chains are not approved by a hook

Status: supersedes [ADR 0001](0001-installer-links-agent-guide-by-default.md) in part (the Codex link), [ADR 0007](0007-installer-asks-before-allowing-auto-mode-cleanup.md) in part (the entry's wording about secrets, and what a plain install without a terminal changes) and [ADR 0009](0009-commits-are-pre-approved-and-land-is-not.md) in part (no rule for `land`).

Claude Code and Codex load instructions and approve commands differently, so `install` handles each in its own pipeline. Claude Code gets the `@QUILLMIT.md` import and, with consent, the `settings.json` entry and rules. Codex does not expand `@` lines, so it gets a sentence naming the absolute path and when to read it. In both pipelines, a line the user wrote that names `QUILLMIT.md` counts as the link and is left as it is ([#140](https://github.com/khgs2411/quillmit/issues/140)).

- **`land` has its own consent.** Its `--verify` runs any command, which is why ADR 0009 gave it no rule. Without one, cleanup through `land` could be blocked. A separate prompt and flag let the user accept that, and the cleanup consent never carries it.
- **The entry says `.env` is deleted.** Agents pass `--discard-ignored` by default, so wording that says never to discard secrets contradicted what the rules already approve.
- **A worktree command with a rule refuses `--config`.** Quill reads a config file by sourcing it, so `quill worktree remove --config <file>` ran any code with no prompt.
- **A plain install refreshes an installed entry, with or without a terminal.** This narrows ADR 0007's "without a terminal, and without a flag, install changes nothing" to a user with no entry yet. It still adds no rule without a yes.
- **No hook.** Agents are told to run `quill` alone, and quill removes reasons to chain.

## Why no hook

Claude Code approves a chain by its rules only when every part is covered, so `quill worktree sweep; rtk git branch -vv` goes to the auto mode classifier, which can deny it. A `PreToolUse` hook returning `allow` was tested in auto mode on Claude Code 2.1.326 (2026-11-29): the classifier denied a force-push without the hook and the same push ran with it, and a chain was decided in 5 ms against 4 to 5 seconds without. So a hook would work, and it would approve a whole line with no second check.

## Considered Options

- **A hook approving chains of quill and read-only commands.** Rejected. An adversarial review broke the first grammar: `git branch --list --no-list -D <branch>` deletes, `grep -re.` reads `.env`, and `cat` can follow a symlink created earlier in the same line. Cut to exact safe forms, it would have approved 3 of 34 chained `quill` lines from 2026-11-29; the rest used `cd`, `git pull`, `cat` or shell variables. The documentation also does not promise that a hook `allow` skips the classifier for Bash.
- **A hook that refuses chains.** Rejected: a blocked command is the failure being removed.
- **One `land` consent folded into the cleanup consent.** Rejected: it would grant arbitrary verification commands to someone who agreed to cleanup.

## Consequences

- Nothing forces an agent to run `quill` alone. A chain with an uncovered part can still be denied.
- A user who wants `--config` on a worktree command puts the settings in the personal config file.
