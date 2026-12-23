# Quillmit

AI-written commit messages and pull requests, safe linked worktrees, and
one-call GitHub issue trees, from your terminal. The command is `quill`.

Quillmit drives the AI CLIs you already pay for (Codex, Claude Code, or
Antigravity CLI for Gemini) instead of a hosted service. Git runs on your
machine; the provider CLI sends the diff it is given to its own service.

```text
$ quill
✦ quillmit · my-project
  Codex · gpt-6-luna · staged changes only

[11/10/2026 1:04:09 PM]: ✓ Git context · 0.1s
[11/10/2026 1:04:18 PM]: ✓ Generated commit message with Codex · 8.8s total

── Generated commit message: ──
Add provider-aware commit message preparation

Route the current Git context through the selected AI CLI and keep provider
output quiet by default.
──────────────────────────────
[c]ommit, [e]dit, co[p]y, [r]egenerate, [q]uit:
```

## Quick start

```sh
git clone --branch v1.0.0 --depth 1 https://github.com/khgs2411/quillmit.git
cd quillmit && ./install
export PATH="$HOME/.local/bin:$PATH"   # if ~/.local/bin is not on PATH yet

cd your-repo
quill            # generate a message, then commit, edit, copy, regenerate or quit
quill pr         # pick a base branch, review the generated PR, create it
```

You need zsh, Git, Bun 1.4.4, and at least one signed-in provider CLI. `quill pr`
and `quill issue` also need the GitHub CLI (`gh`, 2.94+ for `issue`). The
installer fetches its own pinned, checksum-verified fzf. See
[Install, update and uninstall](docs/install.md).

## Common commands

| Task | Command |
| --- | --- |
| Generate a message and choose an action | `quill` |
| Commit staged changes without a prompt | `quill -c` |
| Stage all, commit and push | `quill -f` |
| Write the message to `COMMIT_EDITMSG` and exit | `quill --prepare` |
| Create a pull request | `quill pr` |
| Create the repository setup file | `quill init` (repeat `--hook pre-pr "<command>"` to add commands) |
| Approve the repository's hooks in this clone | `quill approve` |
| Create a PR without repository hooks | `quill pr --no-hooks` |
| Draft a PR for review, then publish it as edited | `quill pr --prepare --base main`, then `quill pr --create-from <file>` |
| Use another provider for one run | `quill --claude`, `quill --gemini` |
| Show the active provider and model | `quill --which` |
| Find, adopt or create a worktree | `quill worktree start --kind issue --topic retries` |
| Create a worktree from a task description | `quill worktree create "fix parser retries"` |
| Merge a reviewed worktree and retire its branch | `quill worktree land <branch> --verify './scripts/check'` |
| Retire every merged branch | `quill worktree sweep` |
| Read an issue and its sub-issues in one call | `quill issue tree <number>` |
| Close an issue and the parents it finishes | `quill issue close <number> --cascade` |

`quill --help`, `quill worktree --help` and `quill issue --help` list every flag.

## Commits

Quillmit writes the message from staged changes, or from the whole working tree
when nothing is staged, and only ever commits what is staged. Large diffs are
summarized in batches; inline Base64 payloads are replaced before anything
reaches the provider.

| Flag | Long form | Effect |
| --- | --- | --- |
| `-a` | `--add` | Stage all changes first |
| `-c` | `--commit` | Commit without the prompt |
| `-p` | `--push` | Push after a successful commit |
| `-f` | `--full` | `quill --full` = `quill --add --commit --push` |

`quill -c -p` is the same as `quill --commit --push`.
Push failures leave the local commit in place. Retry with `git push`.
`quill -f` asks nothing, so review your changes first. In scripts and agents, use `-c`, `-f`, `--prepare`, `--copy`
or `--quit`: plain `quill` needs a terminal.

Full behaviour, PR drafting and non-interactive use: [Commits and pull requests](docs/usage.md).
For repository-owned pre-PR checks, see [Repository setup file](docs/configuration.md#repository-setup-file).

## Providers

| Provider | Flag | CLI | Default model |
| --- | --- | --- | --- |
| Codex (default) | `--codex` | `codex` | `gpt-6-luna`, low reasoning, fast tier |
| Claude | `--claude` | Claude Code (`claude`) | `claude-haiku-5-5` |
| Gemini | `--gemini` | Antigravity CLI (`agy`) | `gemini-4-hydrogen-low` |

Each runs locked down: Claude in safe mode with tools off, and `agy` with all
tools denied, from an empty directory with a minimal agent, so neither reads
your repository's agent instructions. Quillmit never installs or signs in a
provider CLI.

When a provider's usage limit is spent, Quillmit retries once with that
provider's fallback model, then switches once to `FALLBACK_PROVIDER` (`codex` by
default) and says so: `Gemini usage limit reached; switching to Codex`.

To make Gemini your default with Codex behind it, set this in your personal
config, `${XDG_CONFIG_HOME:-~/.config}/quillmit/quill.config`:

```sh
DEFAULT_PROVIDER=gemini
FALLBACK_PROVIDER=codex
GEMINI_MODEL=gemini-4-hydrogen-low
GEMINI_FALLBACK_MODEL=gemini-4-hydrogen-low
```

`quill --model <name>`, `--reasoning`, `--fast` and `--model default` change the
selected provider's settings without running Git. Every key, the fallback
rules and log locations: [Providers and configuration](docs/configuration.md).

## Worktrees

`quill worktree start` finds, adopts or creates linked worktrees on typed branches
(`feature/`, `issue/`, `change-request/`, `release/`) and records each branch's base.
Quill removes, lands or sweeps worktrees only when it can prove nothing would be lost.

```sh
quill worktree start --kind issue --topic retries
quill worktree list
quill worktree land issue/retries --verify './scripts/check' --discard-ignored
quill worktree sweep --pull --delete-remote --discard-ignored
```

Every command, safety check and output line: [Worktrees](docs/worktrees.md).

## Issue trees

`quill issue tree <n>` prints an issue, its sub-issues and their open blockers
as one outline, cheaper for an agent than a `gh` call per issue. `--ready`
lists the issues free to start, `start <n>` claims one and moves its parents to
In progress, and `close <n> --cascade` closes the parents a close finishes. See
[Issue trees](docs/issues.md).

## Agents

The installer links a short Agent Guide into Claude Code's `CLAUDE.md` and
Codex's `AGENTS.md`, and can add Claude Code permission rules for the safe
quill commands, with your consent. See [Install](docs/install.md#agent-guide).

## Platforms

| Platform | Status | Clipboard for `--copy` |
| --- | --- | --- |
| macOS | Supported | `pbcopy` |
| Linux | Untested; releases are verified on macOS | `wl-copy`, `xclip` or `xsel` |
| Windows | Not supported | WSL may work |

## More

- [Commits and pull requests](docs/usage.md)
- [Providers and configuration](docs/configuration.md)
- [Worktrees](docs/worktrees.md)
- [Issue trees](docs/issues.md)
- [Install, update and uninstall](docs/install.md)
- [Troubleshooting](docs/troubleshooting.md)
- [Development and releases](docs/development.md), [Contributing](CONTRIBUTING.md), [Release guide](docs/releasing.md)
- [Security](SECURITY.md)

## License

MIT. See [LICENSE](LICENSE).
