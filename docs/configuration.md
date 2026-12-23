# Providers and configuration

[README](../README.md) · [Usage](usage.md) · [Worktrees](worktrees.md) · [Issues](issues.md) · [Configuration](configuration.md) · [Install](install.md)

## Provider isolation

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

## Settings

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
quill --claude --model default     # claude-haiku-5-5, reasoning low
quill --claude --reasoning high    # Claude reasoning effort
quill --fast true                  # fast service tier
quill --fast false                 # standard service tier
quill --claude --fast false        # Claude fast mode off (the default)
quill --which                      # show the settings Quillmit will use
quill --help                       # commands, options, and examples
```

`--model` alone keeps the current reasoning effort. `--reasoning` can also be
used alone for Codex or Claude; it is refused for Gemini. `--model default`
restores the selected provider's model (and low reasoning for Codex and Claude), leaving
fast mode as it was. Pass `--config /path/to/quill.config` with a settings command
to update that existing file instead. Settings flags cannot be combined with an
execution command. `--which` reads the active config and prints its path, selected
provider, model, reasoning, and fast status without starting Git or an AI CLI.
Use `quill --which --config /path/to/quill.config` to inspect another file. For
Claude, reasoning comes from `CLAUDE_REASONING_EFFORT`; for Gemini the CLI
manages it, and `--which` shows `Provider: gemini` and
`Reasoning: n/a (managed by the agy CLI)`. Claude's fast status comes
from `CLAUDE_FAST`; Gemini has no Quillmit fast setting. Provider flags also apply
to `--which`, for example `quill --claude --which`.

`CLAUDE_REASONING_EFFORT=low` is the default. It accepts `low`, `medium`,
`high`, `xhigh` or `max`, and `quill --claude --reasoning <value>` sets it;
an invalid value in a hand-edited config is refused at execution. Quillmit
passes it on every Claude call as `--settings '{"effortLevel":"<value>"}'`.
Commit and PR text needs no extended thinking, and Claude Haiku spent most of
its PR output tokens on it before this default. `--settings` is used instead of
`--effort` because it measurably stopped thinking in a live check.

`CLAUDE_FAST=false` is the default. When true, Quillmit adds
`"fastMode":true` to that same `--settings` JSON for that Claude invocation only. Haiku has no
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
CLAUDE_REASONING_EFFORT=low
GEMINI_MODEL=gemini-4-hydrogen-low
GEMINI_FALLBACK_MODEL=gemini-4-hydrogen-low

CODEX_MAX_PROMPT_BYTES=160000
CLAUDE_MAX_PROMPT_BYTES=160000
GEMINI_MAX_PROMPT_BYTES=160000
PR_DIFF_MAX_BYTES=24000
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

When a confirmed usage limit gives a usable future reset time, Quillmit
records the provider and the absolute reset time in
`${XDG_CACHE_HOME:-$HOME/.cache}/quill/<provider>.reset` (for example
`gemini.reset`), a file holding Unix seconds. Until that time, a generation that
would start with the provider skips it and goes straight to `FALLBACK_PROVIDER`,
printing `<Provider> usage limit reached; switching to <Fallback> until <UTC
time>.` With no usable fallback, it fails at once with `<Provider> usage limit
reached; resets at <UTC time>.` and a non-zero status. A limit without a reset
time still triggers the configured fallback. Codex account and model limits use
the CLI's local retry time. Claude Code weekly, session, and 5-hour limits use
the time and timezone in the message. An expired record is ignored, and a successful run on the
provider deletes it. To use the provider sooner, delete its `.reset` file.
If both the selected provider and its fallback are out of quota, Quillmit
exits non-zero and prints one error that names both providers and each known
reset in UTC, such as `Gemini (resets at 2099-01-02 03:04:05 UTC) and Codex
usage limits reached.` This applies to cached limits and limits detected
during generation.

Quillmit requires Codex 0.177.4 or later for generation. Each Codex call starts
in a fresh, empty scratch directory that is removed afterward. Quillmit keeps
`--sandbox read-only` and `--ephemeral`, and passes `--skip-git-repo-check` and
`--ignore-user-config`. It sets `model_instructions_file` to a file containing
one instruction, sets `project_doc_max_bytes=0`, and disables
`include_environment_context`, `include_permissions_instructions` and
`web_search`. It passes `--disable` for `apps`, `plugins`, `browser_use`,
`computer_use`, `image_generation`, `goals`, `hooks`, `multi_agent`,
`shell_snapshot`, `view_image`, `tool_suggest`, `sleep_tool`,
`in_app_browser`, `shell_tool`, `unified_exec` and `code_mode_host`.
Codex uses its existing credentials. An approval warning on stderr can
accompany a successful call.

Claude uses the same instruction with `--system-prompt` alongside its
existing safe-mode, settings, tool, MCP and session flags. Gemini runs
from its own scratch directory with tool permissions denied.

For Gemini, Quillmit can also check `agy usage --json` after a failed attempt.
A Gemini bucket with zero remaining quota counts as a usage limit. When
`agy usage --json` confirms exhaustion, Quillmit uses the exhausted bucket's
`reset_time` if it gives a future timestamp.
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

`PR_DIFF_MAX_BYTES` limits the raw `base...HEAD` diff to 24000 bytes by
default, before filtering. Set it to `0` to always draft from commit history.
The provider's prompt budget still applies. A value other than a non-negative
integer fails PR generation with status 1 and
`Invalid PR_DIFF_MAX_BYTES: <value> (expected a non-negative integer)`.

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

See [Troubleshooting](troubleshooting.md) for recovery steps. Before sharing
logs, follow the [security guidance](../SECURITY.md).

## Repository setup file

`quill init [repo]` creates `quill.json` at the root of the selected worktree
and prints its absolute path. With no repository argument it uses the current
directory's repository. It works without a terminal.

```sh
quill init
quill init --hook pre-pr "./scripts/check" --hook pre-pr "git diff --check"
```

The setup file belongs to the repository and contains JSON:

```json
{
  "hooks": {
    "pre-pr": ["./scripts/check", "git diff --check"]
  }
}
```

The only supported hook is `pre-pr`. Each command is one non-empty line of
zsh. Quill parses the file as data. A missing hook or an empty list is valid.
`init` preserves existing command order, appends only new commands, and
leaves the file untouched when there is nothing to add. It rejects invalid
JSON, repeated keys (including equivalent escaped spellings), unknown keys
or hooks, invalid command lists, and control or invisible formatting
characters with an error on stderr and exit 1, leaving the file unchanged.
Successful runs exit 0.

The optional `branch-names` list contains JavaScript regular expressions.
For example, `"branch-names": ["(feature|issue)/[a-z0-9]+(-[a-z0-9]+)*"]`
accepts whole branch names case-sensitively. Omit the key or use an empty list
to accept every branch. Invalid lists, empty strings, invalid expressions and
patterns containing control or invisible formatting characters exit 1 and
identify the key and offending pattern. Edit the list directly. It needs no
approval, and `init` validates it while preserving it when adding hooks.
The optional `refused-lines` list has the same format. Its expressions match
individual lines case-insensitively, for example `"refused-lines": ["^generated with"]`.
A missing key or empty list refuses nothing. Neither list needs approval.
Quill 1.6.0 refuses setup files with either key. Upgrade before adding them.

`quill approve [repo]` prints and records the setup file's current commands in
the clone's local Git config, one value per command under `quill.approved-pre-pr`.
Earlier approvals stay, duplicates are not recorded, and linked worktrees share
the approval. Approvals do not travel to a new clone. Global and system Git
configuration cannot approve a hook. Adding or changing even one character of
a command requires a new approval. `init --hook` adds commands without approving
them. Approval checks the exact command text, including its whitespace, and
allows it to run with your local permissions. Review the commands and any
scripts they call before approving. Approval does not sandbox a command or
track the contents of scripts it invokes.

See [Pull request hooks](usage.md#pull-request-hooks) for when the checks run
and how to skip them.

