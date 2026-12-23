# Install, update and uninstall

[README](../README.md) · [Usage](usage.md) · [Worktrees](worktrees.md) · [Issues](issues.md) · [Configuration](configuration.md) · [Install](install.md)

## Requirements

Use `zsh` and Git on macOS or Linux. Provider-backed flows and `quill pr
--create-from` require Bun 1.4.4. For AI generation, install and authenticate at
least one provider CLI:

- Codex CLI for the default provider.
- Claude Code CLI with `--safe-mode` support for `--claude` (verified with 2.1.311).
- Antigravity CLI (`agy`) for `--gemini` or `--provider gemini`.

Quillmit does not install or authenticate provider CLIs for you. Worktree listing,
removal, and creation with `--topic` or `--branch` do not require an AI CLI.

The `quill pr` workflow and `quill issue` also require an installed and
authenticated GitHub CLI (`gh`); `quill issue` needs 2.94 or later.

Quillmit manages its own pinned [fzf](https://github.com/junegunn/fzf) dependency
for PR and worktree creation interfaces. The installer downloads the platform
binary, checks its SHA-256 checksum against `third-party/fzf.lock`, and includes it and its license
inside the installed Quillmit version. No global fzf installation is required.
Dependency downloads require `curl`, `tar`, and `sha256sum` or `shasum`.
The packaged TUI supports macOS and Linux on ARM64 and x86-64.

## Install

By default, install links the Agent Guide into existing Claude Code and Codex
Global Instructions Files. Use `./install --no-agent-guide` to opt out; this
choice is remembered across reinstalls and upgrades. In a terminal, install also
asks once whether to add the [auto mode cleanup allowance](#auto-mode-cleanup-allowance)
to Claude Code, and while it is on, whether to add the [land rule](#land-rule);
the default for both is no.

Install a published version from the [releases page](https://github.com/khgs2411/quillmit/releases/latest).
For version `1.0.0`:

```sh
git clone --branch v1.0.0 --depth 1 https://github.com/khgs2411/quillmit.git
cd quillmit
./install
```

For another release, replace `v1.0.0` with its published tag.

You can also download and extract **Source code (tar.gz)** from that release,
then run `./install` in the extracted directory. GitHub releases provide source
archives; the installer downloads the pinned fzf binary for your platform.
You need `zsh`, `git`, `curl`, `tar`, and `sha256sum` or `shasum`.

The installer creates a private package at
`${XDG_DATA_HOME:-~/.local/share}/quillmit/versions/<version>/` and a launcher at
`~/.local/bin/quill`. The command works independently of the source checkout.
Add the launcher directory to your shell's `PATH` if needed:

```sh
export PATH="$HOME/.local/bin:$PATH"
quill --version
```

Put the `export` line in `~/.zshrc` to keep it for future zsh sessions.

To update, download or clone the new release into a new directory and run its
installer. The installer verifies the dependency checksum before it switches
the launcher. It then removes older recognized Quillmit packages. It preserves
unrecognized directories. Keep personal configuration outside the packages;
see [Configuration](configuration.md).

Reinstalling the same release repairs its launcher. If installed files differ,
the installer stops instead of overwriting them. Every install currently needs
network access for dependency verification, including a reinstall.

Custom locations, including relative paths, are supported:

```sh
./install --bin-dir /path/on/PATH --install-root /path/for/quillmit-packages
```

The installer refuses to replace a command that it does not recognize as a
Quillmit launcher. Resolve that conflict before installing. A failed install
leaves the existing launcher in place; fix the reported cause and run it again.

## Agent Guide

Install runs one pipeline per provider and prints each one's output under
`Claude Code:` or `Codex:`. It writes a Quillmit-owned `QUILLMIT.md` next to each
existing `~/.claude/CLAUDE.md` and `${CODEX_HOME:-~/.codex}/AGENTS.md`, and adds
one line to that file if it does not already name the guide:

- **Claude Code** gets the import `@QUILLMIT.md`.
- **Codex** does not expand `@` lines, so it gets a sentence naming the absolute
  path and when to read it:

  ```text
  Quillmit Agent Guide: read <CODEX_HOME>/QUILLMIT.md before you commit, open a PR, or create, land, remove or sweep worktrees.
  ```

  An earlier `@QUILLMIT.md` or absolute import of the guide next to `AGENTS.md`
  is replaced in place, and owned duplicates are dropped. Other absolute imports
  are preserved. Install owns every line that starts with
  `Quillmit Agent Guide: read `.

Any other line containing the literal `QUILLMIT.md` counts as your own pointer
to the guide. Install preserves it verbatim and adds no link. If the file also
contains an installer-owned link, that link is refreshed as usual.

It refreshes the guide on every install, preserves the rest of your instructions,
and reports which files it linked, refreshed, or skipped. It does not create
instructions files for tools you do not use. Link detection ignores trailing
whitespace, including CRLF line endings.

`./install --no-agent-guide` removes installer-owned links and the guide files,
leaving your own pointers, separating blank lines and all other content in place.
The opt-out is stored in the install root. Later plain installs leave agent
instructions alone. `./install --agent-guide` clears the opt-out and links the
guide again. The two flags cannot be combined.

When linking or refreshing the Codex guide, install warns if a non-blank
`AGENTS.override.md` exists, since Codex ignores `AGENTS.md` and the guide.
It never edits the override file.

## Auto mode cleanup allowance

Claude Code's auto mode can block quill commands, such as
`quill worktree remove <branch> --delete-branch --delete-remote --discard-ignored`,
`quill worktree sweep --delete-remote` or a plain `quill -c`. The allowance has two
parts, both written to `~/.claude/settings.json`:

- **Permission rules.** Twelve exact strings in `permissions.allow`:
  `Bash(quill -c)`, `Bash(quill -a -c)`, and a bare and a ` *` form for each of
  `quill worktree start`, `create`, `remove` and `sweep`, and `quill issue tree`. Claude Code resolves a matching rule
  before the auto mode classifier runs, so these commands are approved without a
  prompt, in auto mode and in every other mode. The rules match the command as typed:
  a prefix, a wrapper or a full path to `quill` does not match, and a chain is
  approved only when every part is. The two commit rules match those exact commands,
  so nothing that pushes is approved. `quill worktree land` is not among them; it has
  [its own consent](#land-rule). `list` has no rule. `quill issue tree` only
  reads; `quill issue close` and `move` change GitHub and have no rule. Quill's own safety
  checks still apply to each command. The rules are not limited to one repository:
  `--repo` points the worktree commands at any repository on disk, and
  `--delete-remote` deletes a proven merged remote branch without asking. The sweep
  rule also covers `quill worktree sweep --pull`, which fetches, changes the main
  checkout's files and runs that repository's Git hooks.
- **One guidance entry** in `autoMode.allow` that tells the classifier that
  `quill worktree remove` and `sweep` may run with `--discard-ignored`. It deletes
  ignored files, including `.env` and nested Git repositories. A nested repository
  with a configured remote and unpushed or uncommitted work blocks removal.
  Quill also refuses to remove a worktree with pending changes or to delete an
  unmerged branch. The classifier reads this guidance and can still block a command.

It applies to Claude Code only. Auto mode reads `autoMode` from the user file
alone, so install never writes project or local settings.

Install asks first, and approves nothing without consent:

```text
Add the auto mode entry and permission rules for quill -c, quill -a -c, quill worktree start, create, remove and sweep, and quill issue tree to ~/.claude/settings.json? Start can name or rename an unpushed worktree branch. The existing sweep permission also allows quill worktree sweep --pull, which fast-forwards the main checkout before retiring branches and runs repository hooks. Remove and sweep may be given --discard-ignored. This deletes ignored files, including .env and nested Git repositories. A nested repository with a configured remote and unpushed or uncommitted work blocks removal. [y/N]
```

- The prompt appears only when both stdin and stdout are terminals and no flag
  is given. Without a terminal, install adds nothing.
- Anything other than `y` or `yes` is a no. A no removes the Quillmit entry and
  rules and is remembered in `auto-mode-cleanup-disabled` under the install root, so later
  plain installs do not ask again.
- `./install --auto-mode-cleanup` adds the entry and the permission rules
  without asking and clears the remembered no. `./install --no-auto-mode-cleanup`
  removes the entry and those rules, and remembers the no. Your other rules are
  untouched. Install owns those rules by their exact text, so one you wrote yourself
  with the same text is removed too. Neither needs a terminal.
- The two flags cannot be combined: install prints
  `--auto-mode-cleanup and --no-auto-mode-cleanup are mutually exclusive.` and
  exits `1`.
- Once the entry exists, every plain install refreshes it to the current wording
  without asking, with or without a terminal. The permission rules are different: a plain install never adds
  them. Run `./install --auto-mode-cleanup` to add them if you accepted an earlier
  version that wrote only the entry, or one without the start rules. Start can create worktrees or name an unpushed branch in place. Rules already present are left in place.
- The entry is recognized by the prefix `Quillmit worktree cleanup is allowed:`; an edit to the entry's own text is
  overwritten, and entries of yours without that prefix are never touched.
- When `autoMode.allow` is absent or empty, install writes `"$defaults"` first so
  Claude Code's built-in rules still apply. A non-empty list you wrote is left
  as written, with the entry appended.
- The allowance needs an existing `~/.claude/CLAUDE.md`; install creates neither it
  nor `~/.claude`. With `--auto-mode-cleanup` and no `~/.claude` at all it prints
  `Claude Code was not found; auto mode guidance skipped.` and continues.
  Otherwise it skips silently.
- The edit needs Python 3. Without it, and with an allowance or land flag, install
  prints `Claude Code auto mode guidance skipped: python3 is unavailable.` and
  continues.
- Install rewrites `settings.json` with two-space indentation, so the file is
  re-indented. Number formats may change: `1e5` becomes `1E+5`. If the file is
  not valid JSON, has duplicate keys, is a symlink, has an `autoMode` or
  `allow` of the wrong type, or changes while install runs, nothing is
  written. With an explicit flag install prints `Could not update Claude Code auto
  mode settings; existing settings were preserved.` and continues.
- If the remembered-no file cannot be written or cleared, install prints `Could
  not update Claude Code auto mode preference.`
- Any other failure prints `Claude Code auto mode guidance skipped: an unexpected
  error occurred.` and the install still succeeds.
- The release preflight sets `QUILLMIT_SKIP_AGENT_GUIDE=1`, which skips the
  allowance too, even with a flag.

Run `claude auto-mode config` to see the merged rules and `claude auto-mode
critique` to review custom entries.

### Land rule

`land` merges into the base branch, and its `--verify` runs any command you give
it, so it takes a separate consent. A yes writes `Bash(quill worktree land)` and
`Bash(quill worktree land *)` to `permissions.allow`. Install offers it only while
the allowance is on:

```text
Also add a permission rule for quill worktree land? Land merges into the base branch, and its --verify option runs any command passed to it, without a prompt. [y/N]
```

- The prompt appears only in a terminal, and only when neither answer is already
  remembered or given by flag. The default is no.
- `./install --land-rule` adds the two rules without asking;
  `./install --no-land-rule` removes them. The answer is remembered in
  `land-rule-enabled` or `land-rule-disabled` under the install root. A land-only
  opt-out is remembered after settings are validated and the rules are removed;
  if settings cannot be updated, fix them and retry.
- Declining or removing the allowance also removes the land rules and forgets a
  land yes.
- A plain install never adds the rules without a remembered yes, and removes
  them when there is none, including rules an earlier version wrote.
- `--land-rule` with `--no-land-rule` prints
  `--land-rule and --no-land-rule are mutually exclusive.`;
  with `--no-auto-mode-cleanup` it prints
  `--land-rule cannot be combined with --no-auto-mode-cleanup.`
- `--land-rule` prints `--land-rule requires the auto mode cleanup allowance.`
  when the allowance is neither installed, asked for by flag nor offered at a
  prompt, or when `~/.claude/CLAUDE.md`, Python 3 or valid settings are missing.

All three errors exit `1` and change nothing.

## Uninstall or return to an older release

To take Quillmit out of your agents, first run
`./install --no-agent-guide --no-auto-mode-cleanup`: it removes the Agent Guide
lines and the `settings.json` entry and rules, which removing the files below
leaves in place.

For the default locations, first confirm that the following paths contain your
Quillmit launcher and packages. Then remove them:

```sh
rm "$HOME/.local/bin/quill"
rm -r "${XDG_DATA_HOME:-$HOME/.local/share}/quillmit"
```

For a custom installation, use the paths passed to `--bin-dir` and
`--install-root`. Personal configuration and logs are separate and remain in
place. Remove any shell alias you created for Quillmit.

To return to an older release, download that release and run its installer.
Older installers may have different dependency requirements. The current
installer does not retain previous packages for offline rollback.
