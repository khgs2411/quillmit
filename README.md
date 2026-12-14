# Quillmit

AI-assisted commits, pull requests, and linked Git worktrees from your terminal.

Quillmit uses your installed AI CLIs to write commit messages, prepare pull
requests, and propose worktree branches. Codex is the default provider. Claude
Code and Antigravity CLI (`agy`) are also supported. Git operations run on your
machine. AI CLIs can send repository context to their provider services.

The command is:

```sh
quill
```

The project is Quillmit. The executable is `quill`.

[Install or update](#install-or-update) · [Usage](#usage) · [Worktrees](#worktrees) ·
[Configuration](#config) · [Troubleshooting](docs/troubleshooting.md) ·
[Contributing](CONTRIBUTING.md) · [Release guide](docs/releasing.md)

## Common commands

| Task | Command |
| --- | --- |
| Generate a commit message and choose an action | `quill` |
| Stage all changes, generate a message, commit, and push | `quill -f` |
| Set the Codex model and reasoning for future runs | `quill --model gpt-6-sol --reasoning high` |
| Restore the selected provider's default model | `quill --model default` |
| Restore the default Claude model | `quill --claude --model default` |
| Turn the selected provider's fast mode on or off | `quill --fast true` / `quill --fast false` |
| Show the active provider settings | `quill --which` |
| Show commands and examples | `quill --help` |
| Select a PR target and approve the generated content | `quill pr` |
| Create a worktree from a task description | `quill worktree create "fix parser retries"` |
| Show registered worktrees and their status | `quill worktree list` |
| Remove a safe worktree and keep its branch | `quill worktree remove [branch-or-path]` |
| Merge a reviewed worktree and retire its branch | `quill worktree land <branch> --verify './scripts/check'` |
| Retire merged branches with a recorded base | `quill worktree sweep` |
| Print an issue and two levels of sub-issues as an outline | `quill issue tree <number>` |
| List the sub-issues free to start | `quill issue tree <number> --ready` |
| Close an issue and the parents it finishes | `quill issue close <number> --cascade` |

`quill -f` commits and pushes without an approval prompt. Review your changes
before running it. PR creation and AI-named worktree creation show an approval
preview unless you pass `--no-preview`.

## Features

- Uses your local AI CLI subscriptions instead of a separate hosted service.
- Supports Codex, Claude Code, and Gemini through Antigravity CLI.
- Supports a fallback model for each provider when the primary model reaches a usage limit.
- Reads staged changes first; if nothing is staged, reads the working tree.
- Stages all changes before generation when `--add` or `--full` is passed, after validation.
- Commits only staged changes.
- Provides `-a`, `-c`, `-p`, and `-f` aliases for common commit workflows.
- Creates AI-written pull requests with searchable branch selection and approval previews.
- Prepares `.git/COMMIT_EDITMSG` by default.
- Copies messages with `pbcopy`, `wl-copy`, `xclip`, or `xsel`.
- Keeps provider transcripts hidden unless `--verbose` is enabled.
- Avoids noisy conventional commit prefixes like `feat(scope):` and `chore:`.
- Proposes worktree branches with AI and checks Git state before removal.
- Reads a GitHub issue tree in one call and closes finished parents, for agents that keep work as sub-issues.
- Includes shell and TypeScript tests, real terminal checks, and optional live AI smoke tests.

## Requirements

Use `zsh` and Git on macOS or Linux. Provider-backed flows and `quill pr
--create-from` require Bun 1.4.4. For AI generation, install and authenticate at
least one provider CLI:

- Codex CLI for the default provider.
- Claude Code CLI with `--safe-mode` support for `--claude` (verified with 2.1.311).
- Antigravity CLI (`agy`) for `--gemini` or `--provider gemini`.

Quillmit does not install or authenticate provider CLIs for you. Worktree listing,
removal, and creation with `--topic` or `--branch` do not require an AI CLI.

Claude uses your existing Claude Code login; no `ANTHROPIC_API_KEY` is required.
Calls use [safe mode](https://code.claude.com/docs/en/cli-reference) to exclude
user and repository `CLAUDE.md`, hooks, plugins, MCP servers, skills, and
auto-memory. User, project, and local settings are excluded, tools are disabled,
and sessions are not persisted. Your normal Claude Code sessions are unchanged.

Quillmit runs `agy` in a fresh temporary directory with a minimal `commit-writer`
agent so it does not load repository instructions. Quillmit sends the full
prompt on stdin with all tools denied and removes the directory on exit. It uses
only the final response. A missing result, unsuccessful status or empty response
fails generation. If `agy` exits successfully in those cases, the provider log
reports `agy returned no successful non-empty response.` Both Gemini models
default to `gemini-4-hydrogen-low`, so a usage limit switches directly to Codex
by default. Use `quill --gemini --model default` to reset the primary
model and check any existing `GEMINI_FALLBACK_MODEL` override separately.

The `quill pr` workflow and `quill issue` also require an installed and
authenticated GitHub CLI (`gh`); `quill issue` needs 2.94 or later.

Quillmit manages its own pinned [fzf](https://github.com/junegunn/fzf) dependency
for PR and worktree creation interfaces. The installer downloads the platform
binary, checks its SHA-256 checksum against `third-party/fzf.lock`, and includes it and its license
inside the installed Quillmit version. No global fzf installation is required.
Dependency downloads require `curl`, `tar`, and `sha256sum` or `shasum`.
The packaged TUI supports macOS and Linux on ARM64 and x86-64.

## Compatibility

| Platform | Status | Notes |
| --- | --- | --- |
| macOS | Supported | Uses `pbcopy` for `--copy`. |
| Linux | Tested on Ubuntu CI | Uses `wl-copy`, `xclip`, or `xsel` for `--copy`. |
| Windows | Not supported | WSL may work if provider CLIs and clipboard tools are available. |

## Demo

```text
$ quill
✦ quillmit · my-project
  Codex · gpt-6-luna · staged changes only

[11/10/2026 1:04:09 PM]: Reading Git context...
[11/10/2026 1:04:09 PM]: ✓ Git context · 0.1s
[11/10/2026 1:04:09 PM]: Generating commit message with Codex...
[11/10/2026 1:04:15 PM]: Drafting commit message [==========>-------------] 0/1 · 6.2s elapsed
[11/10/2026 1:04:18 PM]: ✓ Drafting commit message · 8.7s
[11/10/2026 1:04:18 PM]: ✓ Generated commit message with Codex · 8.8s total

── Generated commit message: ──
Add provider-aware commit message preparation

Route the current Git context through the selected AI CLI and keep provider
output quiet by default.
Prepare COMMIT_EDITMSG before prompting so normal git commit remains available.
Support commit, copy, regenerate, and quit actions from the terminal flow.
──────────────────────────────
[11/10/2026 1:04:18 PM]: Prepared commit message at /path/to/repo/.git/COMMIT_EDITMSG
[c]ommit, [e]dit, co[p]y, [r]egenerate, [q]uit:
```

## Install or update

By default, install links the Agent Guide into existing Claude Code and Codex
Global Instructions Files. Use `./install --no-agent-guide` to opt out; this
choice is remembered across reinstalls and upgrades. In a terminal, install also
asks once whether to add the [auto mode cleanup allowance](#auto-mode-cleanup-allowance)
to Claude Code, and while it is on, whether to add the [land rule](#land-rule);
the default for both is no.

Install a published version from the [releases page](https://github.com/khgs2411/quillmit/releases/latest).
For version `0.5.0`:

```sh
git clone --branch v0.5.0 --depth 1 https://github.com/khgs2411/quillmit.git
cd quillmit
./install
```

For another release, replace `v0.5.0` with its published tag.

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
see [Configuration](#config).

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

### Agent Guide

Install runs one pipeline per provider and prints each one's output under
`Claude Code:` or `Codex:`. It writes a Quillmit-owned `QUILLMIT.md` next to each
existing `~/.claude/CLAUDE.md` and `${CODEX_HOME:-~/.codex}/AGENTS.md`, and adds
one line to that file:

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

It refreshes the guide on every install, preserves the rest of your instructions,
and reports which files it linked, refreshed, or skipped. It does not create
instructions files for tools you do not use. Link detection ignores trailing
whitespace, including CRLF line endings.

`./install --no-agent-guide` removes those lines and the guide files, leaving all
other content, including separating blank lines, in place. The opt-out is stored
in the install root. Later plain installs leave agent instructions alone;
`./install --agent-guide` clears the opt-out and links the guide again. The two
flags cannot be combined.

When linking or refreshing the Codex guide, install warns if a non-blank
`AGENTS.override.md` exists, since Codex ignores `AGENTS.md` and the guide.
It never edits the override file.

### Auto mode cleanup allowance

Claude Code's auto mode can block quill commands, such as
`quill worktree remove <branch> --delete-branch --delete-remote --discard-ignored`,
`quill worktree sweep --delete-remote` or a plain `quill -c`. The allowance has two
parts, both written to `~/.claude/settings.json`:

- **Permission rules.** Ten exact strings in `permissions.allow`:
  `Bash(quill -c)`, `Bash(quill -a -c)`, and a bare and a ` *` form for each of
  `quill worktree create`, `remove` and `sweep`, and `quill issue tree`. Claude Code resolves a matching rule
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
  `quill worktree remove` and `sweep` may run with `--discard-ignored`, which
  deletes the worktree's ignored files, `.env` included, and that Quill refuses to
  remove a worktree with pending changes or to delete an unmerged branch. This is
  guidance the classifier reads, not a rule it must obey.

It applies to Claude Code only. Auto mode reads `autoMode` from the user file
alone, so install never writes project or local settings.

Install asks first, and approves nothing without consent:

```text
Add the auto mode entry and permission rules for quill -c, quill -a -c, quill worktree create, remove and sweep, and quill issue tree to ~/.claude/settings.json? The existing sweep permission also allows quill worktree sweep --pull, which fast-forwards the main checkout before retiring branches and runs repository hooks. Remove and sweep may be given --discard-ignored, which deletes ignored files, .env included. [y/N]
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
  version that wrote only the entry. Rules already present are left in place.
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

#### Land rule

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

## Development and releases

Use `./quill` to run the source checkout. Changes in the checkout do not update
an installed copy. See [CONTRIBUTING.md](CONTRIBUTING.md) for setup and checks.

### Token cost

Quill exists partly to save an agent tokens, and the offline suite proves it.
For ten jobs (C1–C10: reading an issue tree, listing ready issues, cascade
close, move, worktree create, list, sweep and land, commit, and opening a pull
request), `test_cost.ts` measures the **token cost** of the quill command and
of its **baseline route**, the cheapest plain `git` or `gh` calls an agent
would make instead. A job's cost is the tokens of the commands typed and the
output read, plus `PER_CALL_TOKENS` (50) per call, plus, for commit and pull
request, the diff the agent would read and the text it would write. Quill's
own AI provider tokens are reported apart, never in the agent's total. Tokens
are estimated as UTF-8 bytes ÷ `BYTES_PER_TOKEN` (2.2, the ratio measured with
`--exact`).

`test_fixtures/cost/budget.json` holds each job's budget. The suite fails with
`C<n> costs <q> tokens, budget <b>` when a command grows, and with
`C<n> costs <q> tokens, baseline <g>: not cheaper` when a command stops beating
its baseline, unless the job is listed as a known loss with its issue. When a
command gets cheaper, it passes and prints
`C<n> now <q> tokens, budget <b>: lower the budget`. Only the maintainer raises
a budget.

`./scripts/measure [--repo <path>] [--issue <n>]` prints the same comparison as
a table, reading C1, C2 and C6 live from a repository (read-only on GitHub) and
running the rest offline.

- `--exact [--model <m>]` counts input tokens through Claude Code on your
  subscription (`haiku` by default) instead of estimating, and prints the
  observed bytes per token. It uses the lowest of three empty-input counts and
  retries negative differences twice. Three negative differences for the same
  text exit 1 with
  `Claude Code reported fewer input tokens than for empty text`.
- `--record` writes the C1 and C2 GitHub fixtures from a public repository and
  prints `Wrote <path>` for each. For a private repository it exits 1 without
  writing and prints
  `Record blocked: <owner>/<repo> is private; fixtures would publish its issues.`

Maintainers use `./deploy` to commit and publish all working-tree changes.
It runs all tests, including live AI smoke tests, verifies an isolated install,
waits for CI, publishes the release, then
updates the local installation. `./deploy --resume` continues a failed release.
See the [release guide](docs/releasing.md) for version selection, prerequisites,
publication boundaries, and recovery.

Plain `./deploy` keeps an unpublished prepared version. If the current version
is already published or tagged remotely, it increments the patch version.
`./deploy --no-bump` requires an unpublished current version.

## Usage

```sh
quill
```

Run it from a Git repository. Quillmit reads the Git state locally, asks the
selected provider to write a medium-sized commit message from that context,
previews it, prepares Git's `COMMIT_EDITMSG` file, then asks what to do next.
Git resolves that file separately for each worktree.

If files are staged, Quillmit generates the message from staged changes only.
If nothing is staged, it generates from the changed working tree.
Commit actions only commit staged changes by default.

When the Git context exceeds the selected provider's configured prompt budget,
Quillmit groups complete file diffs into bounded batches, summarizes those
batches sequentially, and makes one final provider call to synthesize the commit
message. A single file larger than a batch is split at diff-hunk boundaries,
with a byte-bounded fallback for an individual oversized hunk.

A pull request whose Git context exceeds the budget is drafted in one provider
call from its commit history instead of the diff: every non-merge commit's full
message, oldest first, plus the diff `--stat`. If the full messages do not fit,
Quillmit uses commit subjects only; if those do not fit either, it stops before
calling the provider. The draft is only as good as the commit messages
([why](docs/adr/0002-large-prs-draft-from-commit-messages.md)).

Before measuring or batching context, Quillmit replaces valid inline Base64 data
URL payloads with placeholders retaining the media type, normalized encoded byte
count, and SHA-256 fingerprint. Filtering recognizes literal JavaScript/JSON
escapes, HTML entities, percent encoding, omitted padding, whitespace-wrapped
payloads, and concatenated string literals. Headers and URL fragments, surrounding
code, string joins, and diff markers are preserved. Bare Base64 and malformed
data URLs remain untouched. No source code is evaluated.
This only changes AI context; staged files remain untouched. Commit and PR
generation use the same filtering. A failed batch stops
generation before synthesis. Cancellation terminates the active provider process
group and waits for its supervisor before removing temporary files.

Status messages use local timestamps in `[DD/MM/YYYY h:mm:ss AM/PM]:` format.
The loading bar shows the active stage and elapsed time. Status output reports
the time spent preparing context, summarizing each batch, writing the final
message, and the generation total. Commit and push actions also report their duration.
Terminal output adds color and emphasizes the message title. Set `NO_COLOR` to
disable color; redirected output and `TERM=dumb` use plain, timestamped text
without the loading animation. Display formatting never enters the generated
commit message or PR description.

By default it uses Codex. Other providers:

```sh
quill --claude
quill --gemini
quill --provider codex
```

For a specific repo:

```sh
quill /absolute/path/to/repo
```

To display the generated message and commit without an approval prompt:

```sh
quill -c
quill -c -p
```

`--commit`, `--push`, and `--yes` remain accepted for compatibility and scripts.

To stage all changes before committing:

```sh
quill -a -c
quill -a -c -p
quill -f
```

`-a` is the short form of `--add`. It stages everything before generating the
commit message, even in interactive or non-commit modes. `-f` is the short form
of `--full`; both are equivalent to `quill --add --commit --push`.

`-p` is the short form of `--push`. It runs `git push` only after a successful
local commit. In interactive mode, `quill -p` pushes only if you choose
`[c]ommit`. Push failures leave the local commit in place. Quillmit uses Git's
configured push target and does not set an upstream. On a clean working tree, it exits
without pushing. To retry a failed push, use `git push`.

The equivalent long-form commands remain available:

```sh
quill --commit --push
quill --add --commit --push
quill --full
```

To create a pull request:

```sh
quill pr
```

Quillmit fetches the selected remote and opens a searchable base-branch list.
Type to filter the branches. Use the arrow keys or click to select a branch,
then press Enter or double-click to continue. Press Esc to cancel.

Quillmit generates a title and Markdown description from the committed
`base...HEAD` changes, then shows a scrollable preview with the source and target.
Use the arrow keys, Page Up/Page Down, or the mouse wheel to scroll. Press Enter
to approve and create the PR. Press Esc to choose another branch and generate
new content. Press Ctrl-C to cancel. This workflow requires an interactive
terminal when selection or approval is needed. Piped numeric selections are
not supported.

For scripted use, provide the target and explicitly skip approval:

```sh
quill pr --remote origin --base master --no-preview
```

`--base` skips branch selection. `--remote` skips remote selection; it is optional
when the repository has only one remote. `--no-preview` approves PR creation
without displaying the preview. Omit it to review the generated content in the
TUI. Fully scripted use does not require a terminal or fzf. The branch must exist
on the selected remote and have commits to compare with the current branch.
If you press Esc from a preview, branch selection opens even when `--base` was
provided. Provider flags and the optional repository path work in both modes.

After approval, Quillmit calls `gh pr create`, assigns the pull request to your
authenticated GitHub account by default, and lets GitHub CLI push or fork the head
branch when necessary. Pass `quill pr --no-assignment` to skip assignment and assign
it yourself on GitHub later. Uncommitted changes are
not included. Provider and configuration flags remain available, for example
`quill pr --claude` or `quill pr --config /path/to/quill.config`.

### Agent PR review

Prepare a draft, read and optionally edit it with ordinary file tools, then approve
it with `--create-from`:

```sh
quill pr --prepare --base main --closes 3,4 --prompt "Explain the rollout"
# Read/edit the absolute path printed by prepare, for example:
quill pr --create-from /path/to/.git/QUILL_PR_EDITMSG
```

`--prepare` writes the same content as the preview to `QUILL_PR_EDITMSG` in Git's
metadata directory, prints its absolute path, and exits without creating a PR.
Each run overwrites the previous draft; linked worktrees get their own draft.
Provide `--base` and, with multiple remotes, `--remote` to run without a terminal
or fzf. `--prepare --no-preview` is also accepted. To decline, simply stop.
Commit-side `quill --prepare` continues to prepare `COMMIT_EDITMSG`.

The draft contains its entire target and reviewed content:

```text
From: feature
Into: owner/repo:main

Title

Markdown body
```

`--create-from <file>` uses the title and body exactly as written, without a
provider call, preview, remote selection, or fetch. It refuses a different current
branch (including detached HEAD), malformed target, missing title, or empty body.
It accepts `--no-assignment` and a repository path; target, generation, provider,
and preview flags cannot be combined with it. It does not push the branch itself;
GitHub CLI handles an unpushed head as in the existing creation flow.

`--closes 3,4` appends a separate `Closes #3` and `Closes #4` line at the end of
the generated body. GitHub needs one closing keyword per issue: `Closes #3, #4`
does not close both, and ranges are unsupported. Only positive decimal numbers
are accepted; `0`, leading zeros such as `03`, empty items, `#3`, signs, ranges,
and words are rejected before
generation. Order and duplicates are preserved. Issue numbers are not looked up
on GitHub. Closing keywords take effect only when a PR targets the default branch.

`--prompt "text"` supplies content guidance after Quillmit's output requirements,
including in the final synthesis of large changes. It cannot override the title
and body format. The provider is instructed not to write closing keywords;
deterministic closing lines come from `--closes`. Both flags also work with the
interactive preview and `--no-preview`, and closing lines survive regeneration
when another base branch is selected. They are rejected with `--create-from`,
which publishes the reviewed file without further generation or additions.

### Non-interactive use

The interactive commit prompt requires both stdin and stdout to be terminals.
Plain `quill` and `quill -a` refuse without them before staging or calling a
provider. A clean repository still prints "No changes to commit" and exits
successfully. Piping answers into the prompt is unsupported: replace `c` with
`-c`, `q` with `--quit`, and `p` with `--copy`. Editing and regeneration require
a person at a terminal.

To review a commit message before committing:

```sh
quill --prepare
# Read or edit the COMMIT_EDITMSG path printed on the last stdout line, then:
git commit -F /absolute/path/to/COMMIT_EDITMSG
```

`--prepare` keeps its human-readable "Prepared commit message at …" line and
prints the bare absolute path after it. Both `quill --prepare` and
`quill pr --prepare` report their prepared file as the last stdout line. Linked
worktrees use their own Git metadata file. When the commit repository is clean,
there is no prepared message or path; the successful no-op is reported instead.
Preparation leaves the index as it was unless you also pass `-a`.

For PRs, target selection and preview need a terminal. Provide `--base` and either
`--prepare` or `--no-preview`, plus `--remote` when there are several remotes:

```sh
quill pr --prepare --base main --remote origin
# Read or edit the QUILL_PR_EDITMSG path printed on the last stdout line, then:
quill pr --create-from /absolute/path/to/QUILL_PR_EDITMSG
```

Use `--no-preview` to create the generated PR immediately. Use the prepare and
`--create-from` loop above when review is needed.

Worktree creation from a task description needs a terminal for its preview. Agents should first
list existing worktrees and reuse a suitable one. When a new worktree is needed,
supply the topic or full branch name:

```sh
quill worktree list
quill worktree create --kind issue --topic retries
# For a local starting point without fetching:
quill worktree create --kind issue --topic local-retries --from HEAD
```

Review the listed worktrees, branch name, and starting point before creation.
The default starting point is the remote's default branch.

Commit flags `-c` (also `--commit` and `--yes`), `-f`, `--prepare`, `--copy`, and
`--quit` work without a terminal. `-c` with nothing staged refuses before calling
the provider and prints a `git add` hint; use `-a -c` to stage all changes first.
`-f` stages, commits, and pushes immediately. Clipboard modes still require a
working clipboard command.

### Other commit modes

To generate, preview, copy the message, and exit without committing:

```sh
quill --copy
```

`--copy` also prepares `.git/COMMIT_EDITMSG`.

To prepare and exit immediately:

```sh
quill --prepare
```

To print only and skip preparing:

```sh
quill --quit
```

To show the provider transcript while debugging:

```sh
quill --verbose
```

## Worktrees

Run `quill worktree --help` for command syntax and examples. Describe the
task to create a linked worktree:

```sh
quill worktree create "fix retries when PR creation fails"
quill worktree list
# If the proposed branch was issue/retries:
quill worktree remove issue/retries
# From inside a linked worktree:
quill worktree remove
```

Quillmit asks your configured AI provider to propose a branch kind and topic
and explain its choice. With `--kind` or `--prefix`, the AI proposes only the
topic. Quillmit supplies branch names, registered worktrees, and the first 120
lines of the main root's `AGENTS.md`, when present. Ignored file contents are not
collected. If an existing linked worktree looks relevant, the preview offers
**Use existing worktree** and prints its path without changing it.

The preview shows the proposed branch, exact starting commit, and destination.
Use arrows or a mouse click to select an action, then Enter to approve it.
Esc edits the task description. Regenerate requests another proposal. Ctrl-C or
Cancel stops without changing `.gitignore` or creating a branch or worktree.
Provider options such as `--claude` and `--provider` also apply. Of the worktree
commands only `list` takes `--config`: `create`, `remove`, `land` and `sweep`
exit 1 with `Worktree command blocked: --config is available only with quill
worktree list. Other worktree commands use your personal quill.config.` before
reading the file, because a config file runs as shell code.

New worktrees live at `<main-worktree>/.worktrees/<branch>`. A branch such as
`issue/retries` uses nested directories. Calls from a linked worktree still use
the main checkout's directory. On creation, Quillmit adds `/.worktrees/` to the
main root's `.gitignore`, creating that file when needed. Existing contents are
preserved. The change is not staged or committed, and only then does Quillmit print
`The root .gitignore update is not staged or committed.` Git manages all worktree links.
The worktree starts with committed files; local edits and ignored files are not copied.

By default, Quillmit fetches the remote's default branch and starts from that
commit. It uses `origin`, or the only remote. If there are several remotes and no
`origin`, specify `--remote name`. The new branch does not track the base branch.
Set its own upstream when you first push it. For example, from the new worktree,
use `git push --set-upstream origin HEAD` if `origin` is the intended remote.
Quillmit prints the worktree path; use `cd` to enter it.

For an explicit starting point or a repository without remotes:

```sh
quill worktree create "fix local import" --from HEAD
quill worktree create "extend parser" --from feature/parser
```

`--from` resolves an existing local ref or commit without fetching it. The
repository must have at least one commit. Bare repository layouts are not supported.

Create records the base under `branch.<branch>.quill-base` and the exact
starting commit under `branch.<branch>.quill-start` in repository Git config.
The base is the remote default branch's local name, the local branch named by
`--from`, or the current branch for `--from HEAD`.

Successful creation exits 0 and prints `Base: <base>` on stdout when it has
recorded a base. For a commit, detached HEAD, or another ref that does not
name a local branch, it writes neither key and prints
`No base recorded: <ref> is not a branch.` A config write failure exits 1,
leaves both keys unwritten, and reports the path and branch of the kept worktree.

For scripted creation, supply the topic or full branch name:

```sh
quill worktree create --kind issue --topic import --from HEAD
quill worktree create --prefix release/0.8.0 --topic notes --from HEAD
quill worktree create --branch custom/import --from HEAD
quill worktree list --repo /path/to/project
```

`--kind` accepts `feature`, `issue`, `change-request` or `release`.
`--prefix` accepts a custom prefix when the resulting branch name is valid
in Git. Use either `--kind` or `--prefix`. For a versioned release, use a prefix
such as `release/0.8.0`.

`--topic` takes a kebab-case slug of lowercase letters and digits with single
hyphens between words. Use it with `--kind` or `--prefix`. Quillmit joins the
kind or prefix to the topic with a slash. `--branch` takes the full name and
excludes `--kind`, `--prefix` and `--topic`.

With `--topic` or `--branch`, create runs without AI, fzf or a terminal. With
an AI task description, `--no-preview` skips interactive approval. `--repo`
selects the repository. Naming validation failures exit 1 and print one
blocked line to stderr.

The naming and base-record diagnostics are:

```text
Creation blocked: <flag> requires a value. Pass a value after <flag>.
Creation blocked: --branch cannot be combined with --kind, --prefix or --topic. Choose one naming method.
Creation blocked: --kind cannot be combined with --prefix. Choose one.
Creation blocked: unknown --kind. Choose feature, issue, change-request, release.
Creation blocked: --topic requires a branch kind or prefix. Pass --kind or --prefix.
Creation blocked: --topic must be a kebab-case slug. Use lowercase letters, digits and single hyphens between words.
Creation blocked: invalid branch name. Supply a valid Git branch name.
Creation blocked: the provider did not return a supported branch kind. Retry or supply --branch.
Creation blocked: the provider did not return a kebab-case topic. Retry or supply --branch.
Creation blocked: could not write the base record. Kept worktree <path> on branch <branch>. Check the repository Git config.
Worktree command blocked: --kind, --prefix and --topic apply only to create. Use quill worktree create.
```

List and remove do not require AI or fzf. List shows cached push status; it does
not fetch. Use Git to create a worktree for an existing branch; Quillmit creation
requires a new branch and an unused destination.

Removal accepts a branch name, directory name, or exact registered path, and
with `--delete-branch` a local branch that no longer has a worktree. If you
omit the target, Quillmit selects the linked worktree that contains the current
directory. With `--repo`, it selects the linked worktree that contains that path.
The main checkout remains protected. Removal:

- Refuses the main worktree, foreign worktrees, locked worktrees, and detached HEAD.
- Refuses staged, unstaged and untracked changes, and active Git operations.
- Refuses ignored files by default.
- Fetches and verifies the branch's remote upstream when any remote is configured.
  A missing upstream, missing remote branch, failed fetch, or unpushed commit blocks removal,
  except when the branch has no configured upstream, has commits of its own, and its
  tree exactly matches its recorded local `quill-base` branch. Plain removal still
  preserves the branch in that case.
- Allows removal without a remote when the worktree is clean and attached to a local branch.
- Uses `git worktree remove` and preserves the local branch and its commits by default.

```sh
quill worktree remove [name|path] [--delete-branch [--delete-remote]] [--discard-ignored]
```

With `--delete-branch`, Quillmit verifies the branch against its recorded
`quill-base` (or legacy `drive-base`). It checks whether the branch tip is an
ancestor of the local or freshly fetched base and then looks for a merged PR
for the exact tip with `gh`. A branch without `quill-start` requires the PR
proof. Quillmit blocks if it cannot find the recorded base. A branch whose
tip equals `quill-start` can be deleted locally because it has no commits of
its own. Both cases skip the feature branch's upstream and unpushed-commit
checks, so a merged branch can be removed even if its remote branch is gone.
When PR proof is needed, remove, land and sweep pin `gh pr list -R` to the
GitHub repository in the base remote's fetch URL. Quill uses the base's configured
remote, falling back to `origin` or the sole remote for a base without a
configured remote or one that tracks a local branch. For hosts Quill does not
recognize directly, it uses `gh repo set-default --view` as a local probe. Exit
4 from this probe means `gh` is unauthenticated. Quill prints the applicable
note once per command when the probe returns 4, `gh` is missing, or the remote
cannot be identified as GitHub. In those cases, it relies on the other proof
described for each command. A `gh pr list` failure stops remove, land, or
sweep with exit 1 and reports the `gh` exit status.

`--delete-remote` requires `--delete-branch`. It targets the same branch name
on its configured remote, or uses `origin` or the sole remote. A missing
remote branch needs no action. If the remote branch exists, its tip must also
be proven merged. A remote branch at the same no-commits tip blocks removal.
Quillmit verifies the push destination and guards the deletion against changes
to the remote tip. It deletes the remote branch first, so a rejected push
leaves the local worktree and branch available for retry.

A cleanup whose worktree is already gone can still finish. With
`--delete-branch`, a name that matches no registered worktree but names a local
branch selects that branch. This covers a partial removal, or a checkout a host
removed with `git worktree remove`. The same base, proof, no-commits and
remote-first rules apply, and the worktree checks are skipped because no
checkout is left to check. Just before deleting, quill confirms the branch still has no
registered worktree and its tip is unchanged. No checkout is removed, so there is
no `Removed worktree:` or `Main worktree:` line, and `--discard-ignored` does
nothing. A worktree that is still registered but whose directory is missing
stays blocked: run `git worktree prune` first. Without `--delete-branch`, an
unregistered name is refused as before.

Ignored files can include `.env` and build directories. Quillmit lists blocking
paths without reading their contents. Preserve or remove them explicitly, or
pass `--discard-ignored` to print one summary line per worktree on stdout,
`Discarding ignored: <count> files in <top-level entries>`, before deleting them.
A top-level directory ends with `/`. This happens before Git removes the worktree, so
the ignored files are already gone if that step later fails. All other
removal checks apply. Remove runs
without AI, fzf or a terminal. It exits 0 on success and 1 when blocked or
when a step fails. Without `--delete-branch` or `--discard-ignored`, Git's own
stderr passes through instead. A command removal depends on also passes through
its exit status; after a failed status, remote list, operation check or unpushed
count, removal carries on. The progress lines and note go to stdout:

```text
Note: gh not found; squash merges are not detected.
Note: no GitHub remote; squash merges are not detected.
Note: gh not authenticated; squash merges are not detected.
Discarding ignored: <count> files in <top-level entries>
Removed worktree: <path>
Preserved local branch: <branch>
Deleted branch: <branch>
Deleted branch: <branch> (no commits)
Deleted remote branch: <remote>/<branch>
Main worktree: <path>
```

The removal flags can add these diagnostics on stderr:

```text
Worktree command blocked: <flag> applies only to remove. Use quill worktree remove.
Worktree command blocked: <flag> applies only to remove, land, and sweep. Use the corresponding worktree command.
Removal blocked: no base recorded for <branch>.
Removal blocked: base <base> not found.
Removal blocked: <branch> is not merged into <base>.
Removal blocked: the remote base could not be verified. Check the remote.
Removal blocked: commit ancestry could not be verified. Check the repository history.
Removal blocked: Git could not list remotes. Check the repository Git config.
Removal blocked: Git could not list worktrees. Check the repository.
Removal blocked: Git could not read branch configuration. Check the repository Git config.
Removal blocked: Git could not read branch refs. Check the repository.
Removal blocked: Git could not list ignored files. Check the worktree.
Removal blocked: Git could not check for an operation in progress. Check the worktree.
Removal blocked: Git could not read the worktree HEAD. Check the worktree.
Removal blocked: Git could not read the worktree branch. Check the worktree.
Removal blocked: Git could not read the upstream ref. Check the repository.
Removal blocked: Git could not count unpushed commits. Check the repository history.
Removal blocked: gh pr list exited <status>. Verify GitHub CLI access.
Removal blocked: --delete-remote requires --delete-branch. Pass both flags.
Removal blocked: no unambiguous remote for branch deletion. Configure a branch remote.
Removal blocked: the remote push destination could not be verified. Check the remote.
Removal blocked: the remote branch could not be verified.
Removal blocked: <remote>/<branch> is not merged into <base>.
Removal blocked: the worktree status could not be verified. Check the worktree.
Removal blocked: ignored files could not be discarded. Preserve or remove them explicitly.
Removal blocked: Git could not remove the worktree. Check its state.
Removal blocked: the branch changed before deletion. Check its state.
Removal blocked: Git could not delete the local branch. Check its state.
Removal blocked: Git could not delete <remote>/<branch>. Check the remote branch.
```

### Land a reviewed worktree

```sh
quill worktree land <branch> [--into BASE] [--verify CMD] [--keep] [--discard-ignored] [--delete-remote] [--repo path]
```

Land reads the branch's `quill-base` or legacy `drive-base`. Use `--into BASE`
to select a different local base or supply a missing one. The base must be
checked out in an available worktree. The branch can be any local branch.
Land checks the base worktree and any registered branch worktree for pending
changes and Git operations, and refuses a branch still at its recorded start.

Land makes a local `--no-ff` merge commit named
`Merge branch '<branch>' into <base>`. Before merging, it previews the result
with `git merge-tree`, which needs Git 2.38 or later. Git's
`--no-overwrite-ignore` does not protect ignored files during a real merge.
So land blocks when the merge would write over or remove a file in the base
worktree that the base doesn't track, such as an ignored `.env`. It lists each
such path as `In the way: <path>`. Pass `--verify './scripts/check'` to run
one quoted zsh command in the base worktree after applying the merge and
before committing. The verify command must not commit, switch branches, or
change the merge in progress.
If it does, land stops without restoring the worktree. A conflict runs
`git merge --abort`. A failed verify or an interrupt while the merge is
open restores the base's original HEAD, index, and tracked files when
the original commit, branch, and merge state are still in place.
Land checks the base again just before merging. An interrupt or failure while
Git is still applying the merge, before the merge is recorded, restores the
same way when the base's branch and original commit are unchanged and every
tracked change in it is one the merge makes. Land also removes the files that
merge had added, since the preview proved nothing was there before. Otherwise
it leaves the base as it is.
Land keeps other untracked files and reports them on stdout.
If an untracked file is in the way of a tracked file that must be restored,
land moves it into a `quill-verify-untracked.*` directory in the base worktree
and reports its saved path. Land runs without AI, fzf or a terminal.

Land accepts a merged PR that matches the branch's current tip. For a branch
without `quill-start`, land also accepts a merge in the base's history whose
second parent is its current tip. If such a tip is already an ancestor of
the base and Quill lacks either proof, land blocks. When PR proof is unavailable,
land prints the applicable removal note above.

Land runs the removal checks and retires the branch by default. A branch
without a worktree produces `Deleted branch: <branch>` with no worktree lines.
`--discard-ignored` discards ignored files in the branch worktree during
retirement and prints the same summary line. If retirement is blocked, the merge stays committed. Fix
the block and re-run land with the same base to finish retirement without
making another merge commit or running verify again, including when Git
already removed the worktree.

Pass `--delete-remote` to also delete the branch's proven merged remote
counterpart through the removal checks. A successful remote deletion prints
`Deleted remote branch: <remote>/<branch>`, including when the branch has no
worktree. `--keep` skips both local and remote retirement. Land never pushes the base.

Land exits 0 on success and 1 when blocked or when a step fails. If interrupted,
it exits 130 for INT, 143 for TERM, or 129 for HUP. It prints one
of these progress lines on stdout, followed by the applicable removal output.
Verify command output also goes to stdout.

```text
Merged: <branch> into <base> (<short-commit>)
Already merged: <branch>
Left untracked: <path>
```

Landing diagnostics on stderr. Retirement reports the removal diagnostics
above, with their `Removal blocked:` prefix, except that a failed worktree listing
just before retirement reports `Land blocked:`:

```text
Use quill worktree create, list, remove, land, or sweep.
Worktree command blocked: <flag> applies only to land. Use quill worktree land.
Land blocked: <flag> requires a value. Pass a value after <flag>.
Land blocked: creation flags cannot be used with land. Use quill worktree create.
Land blocked: a branch is required. Pass a local branch name.
Land blocked: no base recorded for <branch>. Pass --into <branch>.
Land blocked: base <base> not found. Pass --into <branch>.
Land blocked: <name> is not checked out in any worktree.
Land blocked: <base>'s worktree has pending changes.
Land blocked: <branch> has uncommitted changes.
Land blocked: branch <branch> not found. Pass a local branch name.
Land blocked: <branch> has no commits.
Land blocked: <branch> is not proven merged into <base>.
Land blocked: gh pr list exited <status>. Verify GitHub CLI access.
Land blocked: Git could not list remotes. Check the repository Git config.
Land blocked: Git could not list worktrees. Check the repository.
Land blocked: Git could not read branch configuration. Check the repository Git config.
Land blocked: Git could not check for an operation in progress. Check the worktree.
Land blocked: commit ancestry could not be verified. Check the repository history.
Land blocked: merge parents could not be verified. Check the repository history.
In the way: <path>
Land blocked: merging <branch> would overwrite ignored files in <base>'s worktree.
Land blocked: Git could not preview the merge of <branch> into <base>. Git 2.38 or later is required.
Land blocked: <branch> conflicts with <base>.
Land blocked: Git could not merge <branch> into <base>. Check the base worktree.
Land blocked: verify failed (exit <status>).
Land blocked: the base worktree changed during verification. Check its state.
Land blocked: could not preserve untracked files before restoring the base. Check the worktree.
Land blocked: could not restore the base after verification. Check its state.
Land blocked: could not list untracked files after verification. Check the worktree.
Land blocked: could not commit the merge into <base>. Check Git's commit settings.
Land blocked: could not abort the merge in <base>'s worktree. Check its state.
```

If you remove the worktree you are currently in, change your shell directory to
the main checkout afterward; Quillmit cannot change its parent shell's directory.

### Sweep merged branches

```sh
quill worktree sweep [--pull | --dry-run] [--delete-remote] [--discard-ignored] [--repo path]
```

--pull first fast-forwards the branch checked out in the main worktree from its
configured upstream, then sweeps, so starting a task is one command. It acts on
the main worktree also when run from a linked worktree or with --repo. It never
merges or rebases. It runs the repository's own Git hooks, some of them even when
the branch is already up to date. A pull that fails exits 1 and sweeps nothing;
Git may already have updated tracking refs, and a failure to remove the
temporary ref is reported after the branch has advanced. --pull cannot be
combined with --dry-run.

Sweep retires local branches with a recorded base, including legacy drive-base
records. It fetches once from origin or an available sole remote when there are
candidates. It checks the local base and its matching fetched ref for ancestry or requires a
merged PR for the exact tip. With no recorded start, only the PR can prove the
merge. A branch still at its recorded start is kept.
--dry-run uses temporary fetched refs and objects to preview eligible branches
without changing the repository, worktrees or remote. --discard-ignored discards
ignored files when applying the sweep and prints one summary line per worktree. --delete-remote also
deletes a proven merged remote counterpart. With both flags, `Would delete
remote branch: <remote>/<branch>` precedes `would sweep <branch>` when the
remote branch would be deleted. A branch with no worktree is
retired through the same checks. No AI, fzf or terminal is required.
When several remotes are configured and none is origin, sweep skips the fetch.
Sweep can still use `gh` for PR proof when the selected base remote identifies
a GitHub repository, as described under removal above.
Sweep exits 0 even when it keeps branches. A Git or gh failure exits 1 and
stops further retirement. If the post-push recheck fails after a remote branch
was deleted, sweep exits 1 and preserves the local branch and worktree for retry.

Sweep reports these lines on stdout. When no branch is swept or would be swept
in a dry run, `Nothing to sweep.` follows any `kept` lines.

```text
Pulled <branch> from <upstream>.
<branch> is up to date with <upstream>.
<branch> is ahead of <upstream>.
swept <branch>
would sweep <branch>
Would delete remote branch: <remote>/<branch>
kept <branch>: <reason>
Nothing to sweep.
Note: several remotes and no origin; merge ancestry is checked against local refs only.
Note: gh not found; squash merges are not detected.
Note: no GitHub remote; squash merges are not detected.
Note: gh not authenticated; squash merges are not detected.
Discarding ignored: <count> files in <top-level entries>
Deleted remote branch: <remote>/<branch>
```

A `kept` line reports one of these reasons.

```text
no commits yet
no start recorded; merge unconfirmed
base <base> not found
not merged into <base>
ignored files (pass --discard-ignored)
staged, unstaged, or untracked changes exist
a Git operation is in progress
the main worktree cannot be removed
the worktree is locked
the worktree match is ambiguous
the worktree is unavailable or detached
the worktree branch changed
the worktree changed during verification
the branch changed during verification
the recorded base changed during verification
the base changed during verification
no unambiguous remote for branch deletion
<remote>/<branch> is not merged into <base>
```

Sweep-specific diagnostics go to stderr alongside the applicable shared
worktree and removal errors documented above. When ignored files keep a branch,
sweep lists their paths on stderr under `Ignored files in <branch>:` with two
spaces before each path.

```text
Ignored files in <branch>:
  <path>
Worktree command blocked: --dry-run applies only to sweep. Use quill worktree sweep.
Sweep blocked: creation flags cannot be used with sweep. Use quill worktree create.
Worktree command blocked: --pull applies only to sweep. Use quill worktree sweep.
Sweep blocked: --pull cannot be combined with --dry-run.
Sweep blocked: the main worktree is detached. Check out a branch before pulling.
Sweep blocked: <branch> has no single configured upstream. Configure an upstream before pulling.
Sweep blocked: Git could not read the main worktree HEAD.
Sweep blocked: Git could not reserve temporary ref <ref>. Check the repository and retry.
Sweep blocked: Git could not fetch the upstream of <branch>. Check the remote.
Sweep blocked: the upstream of <branch> is not a commit. Check the upstream.
Sweep blocked: <branch> could not fast-forward from its upstream. Check the main worktree.
Sweep blocked: Git could not remove temporary ref <ref>. Remove it before retrying.
Sweep blocked: sweep does not accept a name. Omit the name.
Sweep blocked: Git could not list worktrees. Check the repository.
Sweep blocked: the main worktree is unavailable. Check the repository.
Sweep blocked: Git could not read branch configuration. Check the repository Git config.
Sweep blocked: Git could not read branch refs. Check the repository.
Sweep blocked: Git could not list remotes. Check the repository Git config.
Sweep blocked: Git could not locate the repository objects. Check the repository.
Sweep blocked: Git could not prepare the fetch repository. Check the temporary directory.
Sweep blocked: Git could not fetch <remote>. Check the remote.
Sweep blocked: commit ancestry could not be verified. Check the repository history.
Sweep blocked: Git could not list ignored files. Check the worktree.
Sweep blocked: Git could not check for an operation in progress. Check the worktree.
Sweep blocked: Git could not read the worktree HEAD. Check the worktree.
Sweep blocked: Git could not read the worktree branch. Check the worktree.
Sweep blocked: local removal checks failed after deleting <remote>/<branch>. Check the local branch and worktree, then retry.
Sweep failed: gh pr list exited <status>.
```

## Issue trees

`quill issue` reads and edits a GitHub **issue tree**: an issue, its
sub-issues and theirs, with the blocked-by links between them. It runs no AI
and goes through `gh` only, so gh's login and repository choice apply: the
repository of the current directory, or `GH_REPO`. It knows sub-issues,
blockers and open or closed, never a caller's own words for them.

```text
quill issue tree <number> [--ready] [--bodies] [--all]
quill issue close <number> [--reason completed|not-planned] [--comment-file <path>|-] [--cascade]
quill issue move <number> (--after <sibling> | --before <sibling>)
quill issue --help
```

`quill issue -h` also shows help. Successful commands and help exit `0`.
Invalid arguments print the issue usage to stderr and exit `1`.

### Read a tree

`quill issue tree <number>` prints the issue and two levels beneath it, from
one `gh api graphql` request. Each line is `#<number> <mark> <title>`,
indented two spaces per level, in GitHub's sub-issue order:

```text
#428 [ ] Make Tenet cheaper to run
  #429 [x] Make the paths cheaper
  #430 [ ] Review the per-call floor
    #432 [ ] Review and trim what the per-call floor is made of
    #433 [ ] Re-measure the per-call floor (blocked by #432)
```

- Marks: `[ ]` open, `[x]` closed as completed, `[-]` closed as not planned.
- ` (blocked by <ref>, ...)` lists open blockers only.
- An issue or blocker in another repository is written `<owner>/<repo>#<number>`.
- A closed issue prints its own line but not its sub-issues. `--all` prints them.
- `--bodies` prints each issue's body under its line, each body line prefixed
  with the issue's indent and `  | `. An empty body prints nothing.
- Sub-issues are read 100 per issue and blockers 20 per issue. A longer list
  prints `… <n> more not shown` one indent deeper. A third level is read by
  running `tree` on the issue above it.

`--ready` prints only the **ready issues**: open, with nothing beneath them as
read, and with every blocker on them and on each ancestor in the tree closed.
GitHub doesn't carry a parent's blockers down, so quill checks each ancestor.
They print grouped under their parent; `--bodies` works with it and `--all`
has no effect:

```text
#430 Review the per-call floor
  #432 Review and trim what the per-call floor is made of
```

With none ready, it prints `No ready issues under #<root>.` and exits `0`.

An issue someone has started is **claimed**: it has a linked branch (from
`gh issue develop`, say), or an open pull request that will close it. A claimed
issue is left out of the ready list and named on a line after it, with its
first pull request, or its first branch when it has none, so an abandoned
claim stays visible:

```text
claimed: #433 (pull request #451), #434 (branch feature/floor-measure)
```

A **finished parent** is an open issue whose sub-issues are all closed, which
happens when a pull request's `Closes #n` closes the last one: GitHub doesn't
close the parent. `--ready` names those it read in full (the root and the first
level) on the last line:

```text
finished, still open: #441
```

`--ready` changes nothing. To close a finished parent and any parents it
finishes, run `quill issue close <parent> --cascade`. A pull request or branch
in another repository is written `<owner>/<repo>#<n>` or
`<owner>/<repo>:<branch>`.

### Close an issue

`quill issue close <number>` closes the issue as `completed`, or as not
planned with `--reason not-planned`. `--comment-file <path>` posts that file
as a comment first, and `-` reads it from stdin; a failed comment leaves the
issue open. With `--cascade`, quill then closes each parent left with no open
sub-issue, as not planned when every sub-issue was closed as not planned and
completed otherwise, and stops at the first parent that still has one open.
A rerun after a failure finishes the job. If the comment posted but the close
failed, a rerun with the same `--comment-file` posts the comment again; rerun
without it.
An issue in another repository is written `<owner>/<repo>#<n>` in these lines.

```text
closed #<n> (completed)
closed #<n> (not planned)
#<n> already closed
closed #<parent> (<reason>): no open sub-issues
kept #<parent> open: <k> open sub-issue(s)
```

### Reorder a sub-issue

`quill issue move <number> --after <sibling>` (or `--before`) moves a
sub-issue next to a sibling under their shared parent, by issue numbers, and
prints `moved #<n> after #<m> under #<parent>` (or `before`).

### Failures

Each prints to stderr and exits `1`. A gh failure prints gh's own stderr
first.

```text
quill issue needs the GitHub CLI (gh).
Issue #<n> not found.
Move blocked: #<m> is not a sibling of #<n>.
Close blocked: comment on #<n> failed.
Tree failed: gh exited <code> on #<n>.
Close failed: gh exited <code> on #<n>.
Move failed: gh exited <code> on #<n>.
<Command> failed: invalid gh response on #<n>.
Close failed: could not read all sub-issues on #<n>.
```

Every line printed before a failure stays true.

## Config

Quillmit loads the `quill.config` beside the executable until a personal config
exists at `${XDG_CONFIG_HOME:-$HOME/.config}/quillmit/quill.config`. It then loads
the personal config automatically. An installed release has its own bundled
copy; editing the source checkout does not change that copy.

Settings commands create the personal config from the bundled copy when needed
and update only the selected provider's settings. `--codex`, `--claude`, or
`--provider name` selects the provider; otherwise `DEFAULT_PROVIDER` applies
(`codex` by default). They do not run Git or an AI CLI:

```sh
quill --model gpt-6-sol --reasoning high
quill --model default              # gpt-6-luna, reasoning low
quill --claude --model default     # claude-haiku-5-5
quill --fast true                  # fast service tier
quill --fast false                 # standard service tier
quill --claude --fast false        # Claude fast mode off (the default)
quill --which                      # show the settings Quillmit will use
quill --help                       # commands, options, and examples
```

`--model` alone keeps the current reasoning effort. `--reasoning` can also be
used alone for Codex; it is refused for Claude and Gemini. `--model default`
restores the selected provider's model (and low reasoning for Codex), leaving
fast mode as it was. Pass `--config /path/to/quill.config` with a settings command
to update that existing file instead. Settings flags cannot be combined with an
execution command. `--which` reads the active config and prints its path, selected
provider, model, reasoning, and fast status without starting Git or an AI CLI.
Use `quill --which --config /path/to/quill.config` to inspect another file. For
Claude and Gemini, the CLI manages reasoning. Gemini shows `Provider: gemini`
and `Reasoning: n/a (managed by the agy CLI)`. Claude's fast status comes
from `CLAUDE_FAST`; Gemini has no Quillmit fast setting. Provider flags also apply
to `--which`, for example `quill --claude --which`.

`CLAUDE_FAST=false` is the default. When true, Quillmit passes
`--settings '{"fastMode":true}'` for that Claude invocation only. Haiku has no
fast mode: enabling it is refused if either the primary or fallback model name
contains `haiku` (case-insensitive), including hand-edited configs at execution.
Choose non-Haiku primary and fallback models in your config before enabling it
with `quill --claude --fast true`. [Claude fast mode](https://code.claude.com/docs/en/fast-mode)
is billed as extra usage, not from the subscription allowance.

For other personal settings, edit the personal config directly. To create it
without changing a provider setting, copy the bundled config to that path:

```sh
mkdir -p "${XDG_CONFIG_HOME:-$HOME/.config}/quillmit"
cp quill.config "${XDG_CONFIG_HOME:-$HOME/.config}/quillmit/quill.config"
```

Run the copy command from a source checkout or extracted release. Quillmit reads
that file automatically. Do not repeat the copy when updating Quillmit, since
that would overwrite your settings.
Configuration files contain shell assignments and are executed by zsh; use files
you trust.

Example configuration:

```sh
DEFAULT_PROVIDER=codex
FALLBACK_PROVIDER=codex

CODEX_MODEL=gpt-6-luna
CODEX_REASONING_EFFORT=low
CODEX_SERVICE_TIER=fast
CODEX_FALLBACK_MODEL=gpt-6-luna
CODEX_FALLBACK_REASONING_EFFORT=low
CLAUDE_MODEL=claude-haiku-5-5
CLAUDE_FALLBACK_MODEL=claude-haiku-5-5
CLAUDE_FAST=false
GEMINI_MODEL=gemini-4-hydrogen-low
GEMINI_FALLBACK_MODEL=gemini-4-hydrogen-low

CODEX_MAX_PROMPT_BYTES=160000
CLAUDE_MAX_PROMPT_BYTES=160000
GEMINI_MAX_PROMPT_BYTES=160000
```

If a primary model reports a usage limit, Quillmit retries the same request once
with that provider's fallback model. A fallback value that is empty or equal to
the primary model disables the retry. The Codex primary call uses
`CODEX_REASONING_EFFORT`, and the fallback call uses
`CODEX_FALLBACK_REASONING_EFFORT`. Codex calls also use
`CODEX_SERVICE_TIER` (`fast` by default). Fast mode uses 2.5x standard ChatGPT
credits for GPT-6 models where available. Other provider failures do not trigger
a fallback.

If the last attempt still hits a usage limit, Quillmit sends the same prompt
once to `FALLBACK_PROVIDER` using its primary model and settings. This applies
even when you select a provider explicitly. The default is `codex`. Set
`FALLBACK_PROVIDER=` to keep your Git context with the selected provider.
Selecting the same provider also disables switching. An unsupported value
exits with `Unknown fallback provider: <name>` and status 1.
If the fallback CLI is missing, Quillmit keeps the original failure and writes
`Skipping fallback to <provider> because its CLI is not installed.` to stderr.

For Gemini, Quillmit can also check `agy usage --json` after a failed attempt.
A Gemini bucket with zero remaining quota counts as a usage limit.
The check times out after 15 seconds. A timeout leaves the original failure
in place without switching providers.
Quillmit announces the switch once, for example
`Gemini usage limit reached; switching to Codex`. Progress and the final
success line name the new provider. It handles the rest of the generation,
including later batches, without further retries. A prompt that exceeds its
budget fails with `Prompt exceeds <PROVIDER>_MAX_PROMPT_BYTES (<limit>).`
in the provider log.

The byte budgets are conservative input limits that reserve context for
provider instructions and output. They can be tuned independently when using a
model with a different context window.

Use a different config file:

```sh
quill --config /path/to/quill.config
```

By default, provider output is quiet. Failures write details to:

```text
${XDG_CACHE_HOME:-$HOME/.cache}/quill/last.log
```

If that cache directory is not writable, it falls back to:

```text
${TMPDIR:-/tmp}/quill/last.log
```

See [Troubleshooting](docs/troubleshooting.md) for recovery steps. Before sharing
logs, follow the [security guidance](SECURITY.md).

## License

MIT. See [LICENSE](LICENSE).
